/**
 * Full client builds for TotalControl operators.
 *
 * Modes (JB_BUILD_MODE):
 *   local  — Node local-builder (markers → jar → cargo → job out/) (default)
 *   remote — panel queues jobs; a PC builder agent claims, builds, uploads
 *
 * Builds are serialised (one at a time). Download is STRICTLY per jobId —
 * never serves another job's /latest PE while a new compile runs.
 */
import {
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  readFileSync,
  rmSync,
  writeFileSync,
  renameSync,
  readdirSync,
  statSync,
  copyFileSync,
  createReadStream,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import type { Response } from "express";
import { dataDir, rootDir } from "../paths.js";
import { resolveBuildMode } from "./settings.js";
import { runLocalClientBuild } from "./local-builder.js";

export const BUILD_TIMEOUT_MS = 25 * 60 * 1000; // 25 min once a job starts (jar+cargo+AV)
const REMOTE_UPLOAD_GRACE_MS = 12 * 60 * 1000; // late upload window (status stays running)
const MAX_QUEUE = 20;
const MAX_ARTIFACT_AGE_MS = 12 * 60 * 60 * 1000; // keep finished builds 12h
const JOB_RETENTION_MS = 12 * 60 * 60 * 1000;

export type BuildJobStatus =
  | "queued"
  | "running"
  | "done"
  | "failed"
  | "timeout"
  | "cancelled";

export type BuildArtifactFormat = "exe" | "jar";

export interface BuildJob {
  id: string;
  userId: string;
  username: string;
  ownerKey: string;
  panelUrl: string;
  status: BuildJobStatus;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  queuePosition: number;
  error: string | null;
  filename: string;
  artifactFormat: BuildArtifactFormat;
  artifactPath: string | null;
  logTail: string;
  exitCode: number | null;
}

interface InternalJob extends BuildJob {
  logBuf: string[];
  child: ChildProcess | null;
  killTimer: NodeJS.Timeout | null;
  /** Claimed by remote PC builder (not local powershell). */
  remote: boolean;
  /** Log showed cargo Finished — safe to claim target/release PE. */
  cargoReady: boolean;
  /** Size-stability probe so we don't copy a half-written PE. */
  stableProbe: { path: string; size: number; hits: number } | null;
  /** Remote late-upload grace end (ms). While set, keep status=running. */
  remoteGraceUntil: number | null;
}

/** Real agent PE with embedded jar is multi‑MB; reject tiny stubs. */
const MIN_ARTIFACT_BYTES = 1_000_000;
const MIN_JAR_BYTES = 500_000;

export function parseBuildArtifactFormat(v: unknown): BuildArtifactFormat {
  const s = String(v ?? "exe")
    .trim()
    .toLowerCase();
  return s === "jar" ? "jar" : "exe";
}

function jobArtifactFormat(j: InternalJob): BuildArtifactFormat {
  if (j.artifactFormat) return j.artifactFormat;
  return j.filename.toLowerCase().endsWith(".jar") ? "jar" : "exe";
}

function isValidJarFile(path: string): boolean {
  let fd = -1;
  try {
    const st = statSync(path);
    if (st.size < MIN_JAR_BYTES) return false;
    fd = openSync(path, "r");
    const hdr = Buffer.alloc(2);
    const n = readSync(fd, hdr, 0, 2, 0);
    return n === 2 && hdr[0] === 0x50 && hdr[1] === 0x4b; // PK (ZIP/JAR)
  } catch {
    return false;
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function isValidArtifact(path: string, format: BuildArtifactFormat): boolean {
  return format === "jar" ? isValidJarFile(path) : isValidPeFile(path);
}

/** MZ + minimum size — reject truncated / non-PE garbage. */
function isValidPeFile(path: string): boolean {
  let fd = -1;
  try {
    const st = statSync(path);
    if (st.size < MIN_ARTIFACT_BYTES) return false;
    fd = openSync(path, "r");
    const hdr = Buffer.alloc(2);
    const n = readSync(fd, hdr, 0, 2, 0);
    return n === 2 && hdr[0] === 0x4d && hdr[1] === 0x5a; // MZ
  } catch {
    return false;
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function peHeaderOk(buf: Buffer): boolean {
  return buf.length >= MIN_ARTIFACT_BYTES && buf[0] === 0x4d && buf[1] === 0x5a;
}

/** Size must match across consecutive probes (AV / File.Copy still writing). */
function noteSizeStable(job: InternalJob, path: string, size: number): boolean {
  if (!job.stableProbe || job.stableProbe.path !== path || job.stableProbe.size !== size) {
    job.stableProbe = { path, size, hits: 1 };
    return false;
  }
  job.stableProbe.hits += 1;
  return job.stableProbe.hits >= 2;
}

const buildsDir = join(dataDir, "builds");
const jobsDir = join(buildsDir, "jobs");

const jobs = new Map<string, InternalJob>();
const queue: string[] = [];
let activeJobId: string | null = null;
let pumpScheduled = false;
let lastBuilderSeenAt: number | null = null;
let lastBuilderName: string | null = null;

export type BuildMode = "local" | "remote";

/** Effective mode: SuperAdmin toggle → JB_BUILD_MODE env → local. */
export function buildMode(): BuildMode {
  return resolveBuildMode();
}

export function builderToken(): string {
  return (process.env.JB_BUILDER_TOKEN || "").trim();
}

export function isBuilderAuthorized(header: string | undefined | null): boolean {
  const expected = builderToken();
  if (!expected || expected.length < 16) return false;
  const raw = (header || "").trim();
  const got = raw.toLowerCase().startsWith("bearer ")
    ? raw.slice(7).trim()
    : raw;
  if (!got || got.length !== expected.length) return false;
  // constant-time-ish compare
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ got.charCodeAt(i);
  }
  return diff === 0;
}

function touchBuilder(name?: string): void {
  lastBuilderSeenAt = Date.now();
  if (name && name.trim()) lastBuilderName = name.trim().slice(0, 64);
}

function ensureDirs(): void {
  mkdirSync(jobsDir, { recursive: true });
}

function looksLikeRepo(root: string): boolean {
  return (
    existsSync(join(root, "Cargo.toml")) &&
    existsSync(join(root, "src", "agent_build.rs")) &&
    existsSync(join(root, "payload", "open-roaming", "build.ps1"))
  );
}

export function resolveRepoRoot(): string | null {
  const env = (process.env.JB_REPO_ROOT || process.env.RUSTNATIVE_ROOT || "").trim();
  if (env && looksLikeRepo(env)) return env;
  // cloudflare/ lives inside the RustNative monorepo
  const parent = join(rootDir, "..");
  if (looksLikeRepo(parent)) return parent;
  // Legacy: build-client.ps1 still present
  if (env && existsSync(join(env, "build-client.ps1"))) return env;
  if (existsSync(join(parent, "build-client.ps1"))) return parent;
  return null;
}

export function buildSystemReady(): {
  ready: boolean;
  repoRoot: string | null;
  reason?: string;
  mode: BuildMode;
} {
  if (process.env.JB_BUILD_DISABLED === "1" || process.env.JB_BUILD_DISABLED === "true") {
    return {
      ready: false,
      repoRoot: resolveRepoRoot(),
      reason: "builds disabled (JB_BUILD_DISABLED)",
      mode: buildMode(),
    };
  }
  const mode = buildMode();
  if (mode === "remote") {
    const tok = builderToken();
    if (tok.length < 16) {
      return {
        ready: false,
        repoRoot: null,
        reason:
          "remote build mode: set JB_BUILDER_TOKEN (≥16 chars) and run tools/remote-builder on a PC",
        mode,
      };
    }
    return { ready: true, repoRoot: null, mode };
  }
  const repoRoot = resolveRepoRoot();
  if (!repoRoot) {
    return {
      ready: false,
      repoRoot: null,
      reason:
        "JB_REPO_ROOT not set / RustNative repo not found (need Cargo.toml + open-roaming)",
      mode,
    };
  }
  return { ready: true, repoRoot, mode };
}

function publicJob(j: InternalJob): BuildJob {
  const qi = queue.indexOf(j.id);
  return {
    id: j.id,
    userId: j.userId,
    username: j.username,
    ownerKey: j.ownerKey,
    panelUrl: j.panelUrl,
    status: j.status,
    createdAt: j.createdAt,
    startedAt: j.startedAt,
    finishedAt: j.finishedAt,
    queuePosition: j.status === "queued" ? (qi >= 0 ? qi + 1 : 0) : 0,
    error: j.error,
    filename: j.filename,
    artifactFormat: jobArtifactFormat(j),
    artifactPath: j.artifactPath,
    logTail: j.logTail,
    exitCode: j.exitCode,
  };
}

function appendLog(job: InternalJob, chunk: string): void {
  const lines = chunk.replace(/\r\n/g, "\n").split("\n");
  for (const line of lines) {
    if (!line) continue;
    job.logBuf.push(line);
  }
  if (job.logBuf.length > 800) {
    job.logBuf = job.logBuf.slice(-800);
  }
  job.logTail = job.logBuf.slice(-120).join("\n");
}

function jobOutDir(jobId: string): string {
  return join(jobsDir, jobId, "out");
}

/** Prefer expected filename, else newest/largest artifact in out/. */
function findArtifactFile(
  outDir: string,
  preferredName: string,
  format: BuildArtifactFormat = "exe"
): string | null {
  const fmt =
    format ||
    (preferredName.toLowerCase().endsWith(".jar") ? "jar" : "exe");
  const ext = fmt === "jar" ? ".jar" : ".exe";
  const want = preferredName.toLowerCase().endsWith(ext)
    ? preferredName
    : preferredName.replace(/\.(exe|jar)$/i, "") + ext;
  const preferred = join(outDir, want);
  try {
    if (isValidArtifact(preferred, fmt)) return preferred;
  } catch {
    /* ignore */
  }
  try {
    if (!existsSync(outDir)) return null;
    const suffix = fmt === "jar" ? ".jar" : ".exe";
    const minBytes = fmt === "jar" ? MIN_JAR_BYTES : MIN_ARTIFACT_BYTES;
    const files = readdirSync(outDir)
      .filter((f) => {
        const low = f.toLowerCase();
        return low.endsWith(suffix) && !low.endsWith(`${suffix}.part`);
      })
      .map((f) => {
        const p = join(outDir, f);
        let size = 0;
        let mtime = 0;
        let ready = false;
        try {
          const st = statSync(p);
          size = st.size;
          mtime = st.mtimeMs;
          ready = existsSync(`${p}.ready`);
        } catch {
          /* ignore */
        }
        return { p, size, mtime, ready };
      })
      .filter((x) => x.size >= minBytes && isValidArtifact(x.p, fmt))
      .sort(
        (a, b) =>
          Number(b.ready) - Number(a.ready) || b.mtime - a.mtime || b.size - a.size
      );
    return files[0]?.p ?? null;
  } catch {
    return null;
  }
}

/** Per-user shortcut so download still works after job map churn. */
function publishUserLatest(job: InternalJob, artifactPath: string): void {
  try {
    if (!job.userId) return;
    const latestDir = join(buildsDir, "latest");
    mkdirSync(latestDir, { recursive: true });
    const safe = job.userId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
    const fmt = jobArtifactFormat(job);
    const ext = fmt === "jar" ? ".jar" : ".exe";
    const dest = join(latestDir, `${safe}${ext}`);
    copyFileSync(artifactPath, dest);
    writeFileSync(
      join(latestDir, `${safe}.json`),
      JSON.stringify(
        {
          jobId: job.id,
          filename: job.filename,
          artifactFormat: fmt,
          userId: job.userId,
          username: job.username,
          finishedAt: job.finishedAt || Date.now(),
          size: statSync(dest).size,
        },
        null,
        2
      )
    );
  } catch {
    /* ignore */
  }
}

function persistJob(job: InternalJob): void {
  try {
    ensureDirs();
    mkdirSync(join(jobsDir, job.id), { recursive: true });
    writeFileSync(
      join(jobsDir, job.id, "meta.json"),
      JSON.stringify(
        {
          id: job.id,
          userId: job.userId,
          username: job.username,
          ownerKey: job.ownerKey,
          panelUrl: job.panelUrl,
          filename: job.filename,
          artifactFormat: jobArtifactFormat(job),
          status: job.status,
          artifactPath: job.artifactPath,
          createdAt: job.createdAt,
          startedAt: job.startedAt,
          finishedAt: job.finishedAt,
          error: job.error,
          exitCode: job.exitCode,
          remote: job.remote,
        },
        null,
        2
      )
    );
    writeFileSync(join(jobsDir, job.id, "build.log"), job.logBuf.join("\n"));
  } catch {
    /* ignore */
  }
}

function markJobDone(job: InternalJob, artifactPath: string, note: string): void {
  const fmt = jobArtifactFormat(job);
  if (
    job.status === "done" &&
    job.artifactPath &&
    existsSync(job.artifactPath) &&
    isValidArtifact(job.artifactPath, fmt)
  ) {
    return;
  }
  if (!isValidArtifact(artifactPath, fmt)) {
    appendLog(job, `[warn] refuse done — invalid/missing ${fmt}: ${artifactPath}`);
    return;
  }
  job.artifactPath = artifactPath;
  job.filename = artifactPath.split(/[/\\]/).pop() || job.filename;
  job.status = "done";
  job.error = null;
  job.exitCode = job.exitCode ?? 0;
  job.finishedAt = Date.now();
  job.stableProbe = null;
  job.remoteGraceUntil = null;
  if (job.killTimer) {
    clearTimeout(job.killTimer);
    job.killTimer = null;
  }
  let size = 0;
  try {
    size = statSync(artifactPath).size;
  } catch {
    /* ignore */
  }
  appendLog(job, `[done] ${note} ${job.filename} (${size} bytes)`);
  persistJob(job);
  try {
    publishUserLatest(job, artifactPath);
  } catch (e) {
    appendLog(job, `[warn] latest publish failed: ${e instanceof Error ? e.message : e}`);
  }
  // Second publish attempt — AV sometimes locks the file briefly
  setTimeout(() => {
    try {
      if (job.artifactPath && existsSync(job.artifactPath)) {
        publishUserLatest(job, job.artifactPath);
      }
    } catch {
      /* ignore */
    }
  }, 2000);
}

/** If build produced an exe but status never flipped to done — recover it. */
function trySalvageArtifact(job: InternalJob, reason: string): boolean {
  const fmt = jobArtifactFormat(job);
  if (
    job.status === "done" &&
    job.artifactPath &&
    existsSync(job.artifactPath) &&
    isValidArtifact(job.artifactPath, fmt)
  ) {
    return true;
  }
  const found = findArtifactFile(jobOutDir(job.id), job.filename, fmt);
  if (!found || !isValidArtifact(found, fmt)) return false;
  markJobDone(job, found, `salvaged (${reason})`);
  return job.status === "done";
}

/** Demote done→failed when artifact vanished (stale meta after cleanup). */
function ensureDoneHasArtifact(job: InternalJob): void {
  if (job.status !== "done") return;
  const fmt = jobArtifactFormat(job);
  if (job.artifactPath && existsSync(job.artifactPath) && isValidArtifact(job.artifactPath, fmt)) {
    return;
  }
  if (trySalvageArtifact(job, "revalidate") || tryDeliverLocalArtifact(job, { requireStable: false })) {
    return;
  }
  job.status = "failed";
  job.error = job.error || "artifact missing after build";
  job.artifactPath = null;
  persistJob(job);
}

function hydrateJobFromDisk(jobId: string): InternalJob | null {
  if (jobs.has(jobId)) return jobs.get(jobId)!;
  const metaPath = join(jobsDir, jobId, "meta.json");
  if (!existsSync(metaPath)) {
    // Bare out/*.exe without meta (crash mid-finish)
    const found =
      findArtifactFile(jobOutDir(jobId), "client.exe", "exe") ||
      findArtifactFile(jobOutDir(jobId), "client.jar", "jar");
    if (!found) return null;
    const filename = found.split(/[/\\]/).pop() || "client.exe";
    const artifactFormat: BuildArtifactFormat = filename.toLowerCase().endsWith(".jar")
      ? "jar"
      : "exe";
    const stub: InternalJob = {
      id: jobId,
      userId: "",
      username: "?",
      ownerKey: "",
      panelUrl: "",
      status: "done",
      createdAt: 0,
      startedAt: null,
      finishedAt: Date.now(),
      queuePosition: 0,
      error: null,
      filename,
      artifactFormat,
      artifactPath: found,
      logTail: "",
      exitCode: 0,
      logBuf: [],
      child: null,
      killTimer: null,
      remote: false,
      cargoReady: true,
      stableProbe: null,
      remoteGraceUntil: null,
    };
    jobs.set(jobId, stub);
    persistJob(stub);
    return stub;
  }
  try {
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as {
      id?: string;
      userId?: string;
      username?: string;
      ownerKey?: string;
      panelUrl?: string;
      filename?: string;
      artifactFormat?: BuildArtifactFormat;
      status?: BuildJobStatus;
      artifactPath?: string | null;
      createdAt?: number;
      startedAt?: number | null;
      finishedAt?: number | null;
      error?: string | null;
      exitCode?: number | null;
      remote?: boolean;
    };
    let logBuf: string[] = [];
    try {
      const logPath = join(jobsDir, jobId, "build.log");
      if (existsSync(logPath)) {
        logBuf = readFileSync(logPath, "utf8").split(/\r?\n/).filter(Boolean);
      }
    } catch {
      /* ignore */
    }
    const filename = meta.filename || "client.exe";
    const artifactFormat = parseBuildArtifactFormat(
      meta.artifactFormat ?? (filename.toLowerCase().endsWith(".jar") ? "jar" : "exe")
    );
    let artifactPath = meta.artifactPath || null;
    if (!artifactPath || !existsSync(artifactPath)) {
      artifactPath = findArtifactFile(jobOutDir(jobId), filename, artifactFormat);
    }
    let status = meta.status || (artifactPath ? "done" : "failed");
    // Panel restart kills in-flight local/remote processes — don't block the queue
    if (status === "running" || status === "queued") {
      status =
        artifactPath && isValidArtifact(artifactPath, artifactFormat) ? "done" : "failed";
    }
    if (artifactPath && isValidArtifact(artifactPath, artifactFormat)) {
      status = "done";
    } else if (
      status === "done" &&
      (!artifactPath || !isValidArtifact(artifactPath || "", artifactFormat))
    ) {
      // Stale meta said done but artifact is gone — do not lie to the UI
      artifactPath = findArtifactFile(jobOutDir(jobId), filename, artifactFormat);
      status =
        artifactPath && isValidArtifact(artifactPath, artifactFormat) ? "done" : "failed";
      if (status === "failed" && !meta.error) {
        meta.error = "artifact missing on disk";
      }
    }
    const stub: InternalJob = {
      id: jobId,
      userId: meta.userId || "",
      username: meta.username || "?",
      ownerKey: meta.ownerKey || "",
      panelUrl: meta.panelUrl || "",
      status,
      createdAt: meta.createdAt || 0,
      startedAt: meta.startedAt ?? null,
      finishedAt: meta.finishedAt ?? null,
      queuePosition: 0,
      error: meta.error ?? null,
      filename: artifactPath?.split(/[/\\]/).pop() || filename,
      artifactFormat,
      artifactPath,
      logTail: logBuf.slice(-120).join("\n"),
      exitCode: meta.exitCode ?? null,
      logBuf,
      child: null,
      killTimer: null,
      remote: Boolean(meta.remote),
      cargoReady: status === "done" || artifactFormat === "jar",
      stableProbe: null,
      remoteGraceUntil: null,
    };
    jobs.set(jobId, stub);
    return stub;
  } catch {
    return null;
  }
}

/** Reload recent finished jobs after panel restart so downloads still work. */
function hydrateRecentJobs(): void {
  try {
    if (!existsSync(jobsDir)) return;
    for (const name of readdirSync(jobsDir)) {
      hydrateJobFromDisk(name);
    }
  } catch {
    /* ignore */
  }
}

ensureDirs();
hydrateRecentJobs();

function cleanupOldJobs(): void {
  const now = Date.now();
  for (const [id, j] of jobs) {
    if (
      (j.status === "done" ||
        j.status === "failed" ||
        j.status === "timeout" ||
        j.status === "cancelled") &&
      j.finishedAt &&
      now - j.finishedAt > JOB_RETENTION_MS
    ) {
      try {
        rmSync(join(jobsDir, id), { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      jobs.delete(id);
    }
  }
  // orphan dirs
  try {
    if (!existsSync(jobsDir)) return;
    for (const name of readdirSync(jobsDir)) {
      if (jobs.has(name)) continue;
      const p = join(jobsDir, name);
      try {
        const st = statSync(p);
        if (now - st.mtimeMs > MAX_ARTIFACT_AGE_MS) {
          rmSync(p, { recursive: true, force: true });
        }
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

function findActiveForUser(userId: string): InternalJob | null {
  for (const j of jobs.values()) {
    if (j.userId === userId && (j.status === "queued" || j.status === "running")) {
      return j;
    }
  }
  return null;
}

export function enqueueAgentBuild(opts: {
  userId: string;
  username: string;
  ownerKey: string;
  panelUrl: string;
  artifactFormat?: BuildArtifactFormat;
}): { job: BuildJob } | { error: string } {
  cleanupOldJobs();
  const artifactFormat = parseBuildArtifactFormat(opts.artifactFormat);
  const sys = buildSystemReady();
  if (!sys.ready) return { error: sys.reason || "build system not ready" };

  const mode = buildMode();
  if (mode === "remote" && artifactFormat === "jar") {
    return {
      error:
        "JAR-only builds need local mode on the panel PC (JB_BUILD_MODE=local). Remote builder uploads exe only.",
    };
  }

  const existing = findActiveForUser(opts.userId);
  if (existing) {
    return { job: publicJob(existing) };
  }

  if (queue.length + (activeJobId ? 1 : 0) >= MAX_QUEUE) {
    return { error: `build queue full (max ${MAX_QUEUE}) — try again later` };
  }

  const owner = (opts.ownerKey || "").replace(/[^a-fA-F0-9]/g, "").toLowerCase().slice(0, 32);
  const unbound = !owner || /^0+$/.test(owner);

  const id = randomUUID().replace(/-/g, "").slice(0, 16);
  const safeUser = (opts.username || "user").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 24);
  const filename = `tc-${safeUser}-${unbound ? "super" : owner.slice(0, 8)}.${
    artifactFormat === "jar" ? "jar" : "exe"
  }`;

  ensureDirs();
  mkdirSync(join(jobsDir, id), { recursive: true });

  const job: InternalJob = {
    id,
    userId: opts.userId,
    username: opts.username,
    ownerKey: unbound ? "" : owner,
    panelUrl: opts.panelUrl.replace(/\/+$/, ""),
    status: "queued",
    createdAt: Date.now(),
    startedAt: null,
    finishedAt: null,
    queuePosition: queue.length + 1,
    error: null,
    filename,
    artifactFormat,
    artifactPath: null,
    logTail: "",
    exitCode: null,
    logBuf: [],
    child: null,
    killTimer: null,
    remote: mode === "remote",
    cargoReady: artifactFormat === "jar",
    stableProbe: null,
    remoteGraceUntil: null,
  };

  jobs.set(id, job);
  queue.push(id);
  appendLog(
    job,
    mode === "remote"
      ? `[queue] enqueued for remote PC builder (position ${queue.length})`
      : `[queue] enqueued ${artifactFormat.toUpperCase()} (position ${queue.length})`
  );
  persistJob(job);
  schedulePump();
  return { job: publicJob(job) };
}

export function getBuildJob(jobId: string, userId?: string | null, asSuper = false): BuildJob | null {
  let j = jobs.get(jobId) || hydrateJobFromDisk(jobId);
  if (!j) return null;
  // Opportunistic salvage — never claim stale cargo PE before cargoReady
  if (j.status === "timeout" || j.status === "failed") {
    if (!trySalvageArtifact(j, "poll") && !j.remote) {
      j.cargoReady = true;
      tryDeliverLocalArtifact(j, { requireStable: false });
    }
  } else if (j.status === "running" && !j.remote) {
    tryDeliverLocalArtifact(j);
  } else if (j.status === "done") {
    ensureDoneHasArtifact(j);
  }
  j = jobs.get(jobId) || j;
  if (!asSuper && userId && j.userId && j.userId !== userId) return null;
  return publicJob(j);
}

/** Most recent finished build for this operator (for recovery download). */
export function getLatestDoneBuild(
  userId: string
): BuildJob | null {
  let best: InternalJob | null = null;
  for (const j of jobs.values()) {
    if (j.userId !== userId || j.status !== "done" || !j.artifactPath) continue;
    if (!isValidArtifact(j.artifactPath, jobArtifactFormat(j))) continue;
    if (!best || (j.finishedAt || 0) > (best.finishedAt || 0)) best = j;
  }
  if (best) return publicJob(best);
  // Disk shortcut (survives job map loss)
  try {
    const safe = userId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
    const metaPath = join(buildsDir, "latest", `${safe}.json`);
    if (!existsSync(metaPath)) return null;
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as {
      jobId?: string;
      filename?: string;
      artifactFormat?: BuildArtifactFormat;
      finishedAt?: number;
      username?: string;
    };
    const fmt = parseBuildArtifactFormat(meta.artifactFormat ?? "exe");
    const ext = fmt === "jar" ? ".jar" : ".exe";
    const artifactPath = join(buildsDir, "latest", `${safe}${ext}`);
    if (!isValidArtifact(artifactPath, fmt)) return null;
    if (meta.jobId) {
      const hydrated = hydrateJobFromDisk(meta.jobId);
      if (
        hydrated?.status === "done" &&
        hydrated.artifactPath &&
        isValidArtifact(hydrated.artifactPath, jobArtifactFormat(hydrated))
      ) {
        return publicJob(hydrated);
      }
    }
    const id = meta.jobId || `latest-${safe}`;
    const stub: InternalJob = {
      id,
      userId,
      username: meta.username || "",
      ownerKey: "",
      panelUrl: "",
      status: "done",
      createdAt: meta.finishedAt || 0,
      startedAt: null,
      finishedAt: meta.finishedAt || Date.now(),
      queuePosition: 0,
      error: null,
      filename: meta.filename || `tc-${safe}${ext}`,
      artifactFormat: fmt,
      artifactPath,
      logTail: "",
      exitCode: 0,
      logBuf: [],
      child: null,
      killTimer: null,
      remote: false,
      cargoReady: true,
      stableProbe: null,
      remoteGraceUntil: null,
    };
    jobs.set(id, stub);
    return publicJob(stub);
  } catch {
    return null;
  }
}

export function listBuildJobs(opts?: { userId?: string; limit?: number }): BuildJob[] {
  const lim = opts?.limit ?? 50;
  let list = [...jobs.values()];
  if (opts?.userId) list = list.filter((j) => j.userId === opts.userId);
  list.sort((a, b) => b.createdAt - a.createdAt);
  return list.slice(0, lim).map(publicJob);
}

export function buildQueueSnapshot(): {
  ready: boolean;
  reason?: string;
  repoRoot: string | null;
  mode: BuildMode;
  builderOnline: boolean;
  builderName: string | null;
  builderLastSeenAt: number | null;
  active: BuildJob | null;
  queued: number;
  timeoutMs: number;
  recent: BuildJob[];
} {
  const sys = buildSystemReady();
  const builderOnline =
    lastBuilderSeenAt != null && Date.now() - lastBuilderSeenAt < 90_000;
  return {
    ready: sys.ready,
    reason: sys.reason,
    repoRoot: sys.repoRoot,
    mode: sys.mode,
    builderOnline,
    builderName: lastBuilderName,
    builderLastSeenAt: lastBuilderSeenAt,
    active: activeJobId && jobs.has(activeJobId) ? publicJob(jobs.get(activeJobId)!) : null,
    queued: queue.length,
    timeoutMs: BUILD_TIMEOUT_MS,
    recent: listBuildJobs({ limit: 15 }),
  };
}

/** Full buffered log for admin live viewer (and disk fallback). */
export function getBuildJobLog(
  jobId: string
): { job: BuildJob; log: string; lines: number } | { error: string } {
  const j = jobs.get(jobId);
  if (j) {
    return {
      job: publicJob(j),
      log: j.logBuf.join("\n"),
      lines: j.logBuf.length,
    };
  }
  // Fallback to persisted build.log after process restart
  const logPath = join(jobsDir, jobId, "build.log");
  const metaPath = join(jobsDir, jobId, "meta.json");
  if (!existsSync(logPath) && !existsSync(metaPath)) {
    return { error: "job not found" };
  }
  let log = "";
  try {
    if (existsSync(logPath)) log = readFileSync(logPath, "utf8");
  } catch {
    /* ignore */
  }
  let filename = "unknown.exe";
  let username = "?";
  let status: BuildJob["status"] = "done";
  try {
    if (existsSync(metaPath)) {
      const meta = JSON.parse(readFileSync(metaPath, "utf8")) as {
        filename?: string;
        username?: string;
      };
      filename = meta.filename || filename;
      username = meta.username || username;
    }
  } catch {
    /* ignore */
  }
  if (!log) return { error: "log empty" };
  const stub: BuildJob = {
    id: jobId,
    userId: "",
    username,
    ownerKey: "",
    panelUrl: "",
    status,
    createdAt: 0,
    startedAt: null,
    finishedAt: null,
    queuePosition: 0,
    error: null,
    filename,
    artifactFormat: parseBuildArtifactFormat(
      filename.toLowerCase().endsWith(".jar") ? "jar" : "exe"
    ),
    artifactPath: null,
    logTail: log.split("\n").slice(-120).join("\n"),
    exitCode: null,
  };
  return { job: stub, log, lines: log.split("\n").length };
}

export function readBuildArtifact(
  jobId: string,
  userId?: string | null,
  asSuper = false
): { buffer: Buffer; filename: string } | { error: string } {
  const pathInfo = resolveArtifactPath(jobId, userId, asSuper);
  if ("error" in pathInfo) return pathInfo;
  return { buffer: readFileSync(pathInfo.path), filename: pathInfo.filename };
}

/** Resolve artifact on disk (for streaming download without loading whole PE into RAM). */
export function resolveArtifactPath(
  jobId: string,
  userId?: string | null,
  asSuper = false
): { path: string; filename: string; size: number } | { error: string } {
  let j = jobs.get(jobId) || hydrateJobFromDisk(jobId);
  if (!j) return { error: "job not found" };
  if (!asSuper && userId && j.userId && j.userId !== userId) return { error: "forbidden" };

  // Strict: ONLY this job's artifact. Never serve another job's /latest PE.
  if (j.status === "done") ensureDoneHasArtifact(j);
  j = jobs.get(jobId) || j;

  const fmt = jobArtifactFormat(j);
  if (j.status !== "done" || !j.artifactPath || !isValidArtifact(j.artifactPath, fmt)) {
    // Salvage only from this job's out/ (same jobId) — not cargo, not latest
    trySalvageArtifact(j, "download");
    j = jobs.get(jobId) || j;
  }
  if (j.status !== "done" || !j.artifactPath) return { error: "build not ready" };
  const fmt2 = jobArtifactFormat(j);
  if (!isValidArtifact(j.artifactPath, fmt2)) return { error: "artifact missing or invalid" };
  // Artifact path must live under this job's directory
  const outRoot = jobOutDir(j.id);
  const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
  if (!norm(j.artifactPath).startsWith(norm(outRoot))) {
    return { error: "artifact path mismatch" };
  }
  const size = statSync(j.artifactPath).size;
  return { path: j.artifactPath, filename: j.filename, size };
}

/** Lightweight check for UI — does not stream the PE. */
export function probeBuildArtifact(
  jobId: string,
  userId?: string | null,
  asSuper = false
): { ok: true; filename: string; size: number } | { error: string } {
  const info = resolveArtifactPath(jobId, userId, asSuper);
  if ("error" in info) return info;
  return { ok: true, filename: info.filename, size: info.size };
}

export function streamBuildArtifact(
  jobId: string,
  res: Response,
  userId?: string | null,
  asSuper = false
): { error: string } | { ok: true } {
  const info = resolveArtifactPath(jobId, userId, asSuper);
  if ("error" in info) return info;
  let j = jobs.get(jobId) || hydrateJobFromDisk(jobId);
  const dlFmt = j ? jobArtifactFormat(j) : "exe";
  res.setHeader(
    "Content-Type",
    dlFmt === "jar" ? "application/java-archive" : "application/octet-stream"
  );
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${info.filename}"; filename*=UTF-8''${encodeURIComponent(info.filename)}`
  );
  res.setHeader("Content-Length", String(info.size));
  res.setHeader("X-Artifact-Size", String(info.size));
  res.setHeader("X-Artifact-Name", info.filename);
  res.setHeader("Cache-Control", "no-store");
  const stream = createReadStream(info.path);
  stream.on("error", () => {
    try {
      if (!res.headersSent) {
        res.status(500).json({ error: "read failed" });
      } else {
        res.destroy();
      }
    } catch {
      /* ignore */
    }
  });
  stream.pipe(res);
  return { ok: true };
}

function findCargoReleaseExe(repoRoot: string, rustTarget?: string): string | null {
  const candidates = [
    rustTarget ? join(repoRoot, "target", rustTarget, "release", "jbootstrap.exe") : "",
    join(repoRoot, "target", "release", "jbootstrap.exe"),
    join(repoRoot, "target", "x86_64-pc-windows-msvc", "release", "jbootstrap.exe"),
    join(repoRoot, "target", "x86_64-pc-windows-gnu", "release", "jbootstrap.exe"),
  ].filter(Boolean);
  let best: { path: string; mtime: number; size: number } | null = null;
  for (const p of candidates) {
    try {
      if (!existsSync(p)) continue;
      const st = statSync(p);
      if (st.size < 1024) continue;
      if (!best || st.mtimeMs > best.mtime) {
        best = { path: p, mtime: st.mtimeMs, size: st.size };
      }
    } catch {
      /* ignore */
    }
  }
  return best?.path ?? null;
}

/**
 * Deliver local build artifact safely:
 * 1) Prefer job out/ (written by build-client.ps1) — size-stable + MZ
 * 2) Only after cargoReady, claim target/release PE if mtime >= job.startedAt
 *    and size has been stable across probes (avoid half-written / stale PE).
 *
 * @param requireStable false after process exit / kill — file is no longer growing.
 */
function tryDeliverLocalArtifact(
  job: InternalJob,
  opts?: { requireStable?: boolean }
): boolean {
  const requireStable = opts?.requireStable !== false;
  const fmt = jobArtifactFormat(job);
  if (
    job.status === "done" &&
    job.artifactPath &&
    isValidArtifact(job.artifactPath, fmt)
  ) {
    return true;
  }
  const outDir = jobOutDir(job.id);
  const already = findArtifactFile(outDir, job.filename, fmt);
  if (already && isValidArtifact(already, fmt)) {
    try {
      const size = statSync(already).size;
      // build-client.ps1 writes <exe>.ready after MZ+size verify — skip grow wait
      const readyMarker = `${already}.ready`;
      const hasReady = existsSync(readyMarker);
      if (requireStable && !hasReady && !noteSizeStable(job, already, size)) {
        return false;
      }
    } catch {
      return false;
    }
    markJobDone(job, already, "out-dir");
    return job.status === "done";
  }

  // Do NOT grab target/release until cargo finished for THIS job — otherwise a
  // previous build's PE is delivered and the real compile is killed mid-jar.
  if (fmt === "jar" || !job.cargoReady) return false;

  const sys = buildSystemReady();
  if (!sys.repoRoot) return false;
  const rustTarget = (process.env.JB_BUILD_TARGET || "").trim() || undefined;
  const built = findCargoReleaseExe(sys.repoRoot, rustTarget);
  if (!built || !isValidPeFile(built)) return false;
  try {
    const st = statSync(built);
    const started = job.startedAt || job.createdAt || 0;
    // Strict: PE must be rewritten after this job started (no stale claim).
    if (started && st.mtimeMs < started) return false;

    if (requireStable && !noteSizeStable(job, built, st.size)) {
      return false;
    }

    mkdirSync(outDir, { recursive: true });
    const dest = join(
      outDir,
      job.filename.endsWith(".exe") ? job.filename : `${job.filename}.exe`
    );
    try {
      copyFileSync(built, dest);
    } catch {
      return false;
    }
    if (isValidPeFile(dest)) {
      markJobDone(job, dest, "claimed cargo PE");
      return job.status === "done";
    }
  } catch {
    /* ignore */
  }
  return false;
}

function schedulePump(): void {
  if (pumpScheduled) return;
  pumpScheduled = true;
  setImmediate(() => {
    pumpScheduled = false;
    void pumpQueue();
  });
}

async function pumpQueue(): Promise<void> {
  if (activeJobId) return;
  // Remote mode: jobs stay queued until a PC builder claims them.
  if (buildMode() === "remote") {
    return;
  }
  const nextId = queue.shift();
  if (!nextId) return;
  const job = jobs.get(nextId);
  if (!job || job.status !== "queued") {
    schedulePump();
    return;
  }
  activeJobId = nextId;
  job.status = "running";
  job.startedAt = Date.now();
  job.remote = false;
  appendLog(job, `[run] starting node local-builder (timeout ${BUILD_TIMEOUT_MS / 1000}s)`);
  persistJob(job);

  try {
    await runBuildJob(job);
  } catch (e) {
    if (job.status === "running") {
      job.status = "failed";
      job.error = (e as Error).message || "build failed";
      job.finishedAt = Date.now();
      appendLog(job, `[error] ${job.error}`);
    }
  } finally {
    if (job.killTimer) {
      clearTimeout(job.killTimer);
      job.killTimer = null;
    }
    job.child = null;
    activeJobId = null;
    schedulePump();
  }
}

function armRemoteTimeout(job: InternalJob): void {
  // Do not reset the clock while late-upload grace is already open
  if (job.remoteGraceUntil && Date.now() < job.remoteGraceUntil) return;
  if (job.killTimer) clearTimeout(job.killTimer);
  job.killTimer = setTimeout(() => {
    if (job.status !== "running") return;
    // Last chance: builder may have finished locally but upload not yet arrived
    if (trySalvageArtifact(job, "remote-timeout")) {
      job.remoteGraceUntil = null;
      if (activeJobId === job.id) activeJobId = null;
      schedulePump();
      return;
    }
    // Keep status=running during grace so UI keeps polling and builder can still POST artifact
    job.remoteGraceUntil = Date.now() + REMOTE_UPLOAD_GRACE_MS;
    appendLog(
      job,
      `[timeout] remote builder exceeded ${BUILD_TIMEOUT_MS / 1000}s — grace ${REMOTE_UPLOAD_GRACE_MS / 1000}s for late upload (still running)`
    );
    persistJob(job);
    job.killTimer = setTimeout(() => {
      job.remoteGraceUntil = null;
      if (job.status === "done") return;
      if (trySalvageArtifact(job, "remote-grace")) {
        if (activeJobId === job.id) activeJobId = null;
        schedulePump();
        return;
      }
      job.status = "timeout";
      job.error = `build timed out after ${(BUILD_TIMEOUT_MS + REMOTE_UPLOAD_GRACE_MS) / 1000}s (remote builder)`;
      job.finishedAt = Date.now();
      appendLog(job, `[timeout] grace ended — no artifact`);
      persistJob(job);
      if (activeJobId === job.id) activeJobId = null;
      schedulePump();
    }, REMOTE_UPLOAD_GRACE_MS);
  }, BUILD_TIMEOUT_MS);
}

/** Remote builder heartbeat — keeps "builder online" green in admin. */
export function builderHeartbeat(opts?: { name?: string }): {
  ok: true;
  mode: BuildMode;
  queued: number;
  active: BuildJob | null;
} {
  touchBuilder(opts?.name);
  return {
    ok: true,
    mode: buildMode(),
    queued: queue.length,
    active: activeJobId && jobs.has(activeJobId) ? publicJob(jobs.get(activeJobId)!) : null,
  };
}

/** Claim next queued job for a remote PC builder. */
export function claimBuildJob(opts?: { name?: string }):
  | { job: null; reason?: string }
  | {
      job: {
        id: string;
        panelUrl: string;
        ownerKey: string;
        filename: string;
        username: string;
        timeoutMs: number;
      };
    } {
  if (buildMode() !== "remote") {
    return { job: null, reason: "panel is in local build mode" };
  }
  if (!builderToken()) {
    return { job: null, reason: "JB_BUILDER_TOKEN not configured" };
  }
  touchBuilder(opts?.name);
  if (activeJobId) {
    return { job: null, reason: "busy" };
  }
  const nextId = queue.shift();
  if (!nextId) {
    return { job: null };
  }
  const job = jobs.get(nextId);
  if (!job || job.status !== "queued") {
    schedulePump();
    return { job: null };
  }
  activeJobId = nextId;
  job.status = "running";
  job.startedAt = Date.now();
  job.remote = true;
  appendLog(
    job,
    `[run] claimed by remote builder${opts?.name ? ` (${opts.name})` : ""} (timeout ${BUILD_TIMEOUT_MS / 1000}s)`
  );
  armRemoteTimeout(job);
  return {
    job: {
      id: job.id,
      panelUrl: job.panelUrl,
      ownerKey: job.ownerKey,
      filename: job.filename,
      username: job.username,
      timeoutMs: BUILD_TIMEOUT_MS,
    },
  };
}

export function appendBuilderLog(
  jobId: string,
  chunk: string
): { ok: true } | { error: string } {
  const job = jobs.get(jobId);
  if (!job) return { error: "job not found" };
  if ((job.status !== "running" && job.status !== "timeout") || !job.remote) {
    return { error: "job not running remotely" };
  }
  touchBuilder();
  appendLog(job, chunk);
  // Progress keeps the remote job alive (long cargo/AV shouldn't kill the claim)
  // Do not extend once late-upload grace has started.
  if (job.status === "running" && !job.remoteGraceUntil) {
    armRemoteTimeout(job);
  }
  return { ok: true };
}

export function failBuildJob(
  jobId: string,
  error: string,
  exitCode?: number | null
): { ok: true } | { error: string } {
  const job = jobs.get(jobId);
  if (!job) return { error: "job not found" };
  if (job.status !== "running" && job.status !== "timeout") return { error: "job not running" };
  touchBuilder();
  // Don't overwrite a successful salvage if PE already landed
  if (trySalvageArtifact(job, "fail-report")) {
    if (activeJobId === job.id) activeJobId = null;
    schedulePump();
    return { ok: true };
  }
  if (job.killTimer) {
    clearTimeout(job.killTimer);
    job.killTimer = null;
  }
  job.status = "failed";
  job.error = (error || "build failed").slice(0, 500);
  job.exitCode = exitCode ?? null;
  job.finishedAt = Date.now();
  appendLog(job, `[fail] ${job.error}`);
  persistJob(job);
  if (activeJobId === job.id) activeJobId = null;
  schedulePump();
  return { ok: true };
}

export function completeBuildJob(
  jobId: string,
  buffer: Buffer,
  filenameHint?: string
): { ok: true; filename: string; size: number } | { error: string } {
  const job = jobs.get(jobId);
  if (!job) return { error: "job not found" };
  // Accept late uploads after timeout (cargo finished, upload raced the clock)
  const accept =
    job.remote &&
    (job.status === "running" ||
      job.status === "timeout" ||
      (job.status === "failed" && !job.artifactPath));
  if (!accept) {
    if (job.status === "done" && job.artifactPath && isValidPeFile(job.artifactPath)) {
      return {
        ok: true,
        filename: job.filename,
        size: statSync(job.artifactPath).size,
      };
    }
    return { error: "job not running remotely" };
  }
  if (!buffer || !peHeaderOk(buffer)) {
    return {
      error: `invalid PE upload (${buffer?.length || 0} bytes, need MZ + >= ${MIN_ARTIFACT_BYTES})`,
    };
  }
  touchBuilder();

  const outDir = jobOutDir(job.id);
  mkdirSync(outDir, { recursive: true });
  let filename = (filenameHint || job.filename || "client.exe").replace(/[^\w.\-]/g, "_");
  if (!filename.toLowerCase().endsWith(".exe")) filename += ".exe";
  const artifactPath = join(outDir, filename);
  const partPath = `${artifactPath}.part`;
  try {
    writeFileSync(partPath, buffer);
    if (!isValidPeFile(partPath)) {
      try {
        rmSync(partPath, { force: true });
      } catch {
        /* ignore */
      }
      return { error: "upload failed PE validation on disk" };
    }
    try {
      renameSync(partPath, artifactPath);
    } catch {
      // Windows: target may be locked — overwrite via copy
      copyFileSync(partPath, artifactPath);
      try {
        rmSync(partPath, { force: true });
      } catch {
        /* ignore */
      }
    }
    writeFileSync(`${artifactPath}.ready`, `ok ${buffer.length}\n`, "utf8");
  } catch (e) {
    return { error: `failed to store artifact: ${e instanceof Error ? e.message : e}` };
  }

  job.remoteGraceUntil = null;
  markJobDone(job, artifactPath, "remote upload");
  if (job.status !== "done") {
    return { error: "artifact stored but job not marked done" };
  }
  if (activeJobId === job.id) activeJobId = null;
  schedulePump();
  return { ok: true, filename, size: buffer.length };
}

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      child.kill("SIGKILL");
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* ignore */
      }
    }
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  }
}

/**
 * Local My Build — Node orchestrator (local-builder.ts).
 * No panel↔PowerShell pipe. Artifact only lands in this job's out/.
 */
async function runBuildJob(job: InternalJob): Promise<void> {
  const sys = buildSystemReady();
  if (!sys.ready || !sys.repoRoot) {
    job.status = "failed";
    job.error = sys.reason || "repo missing";
    job.finishedAt = Date.now();
    persistJob(job);
    return;
  }

  const outDir = jobOutDir(job.id);
  mkdirSync(outDir, { recursive: true });
  const proxy = (process.env.JB_BUILD_PROXY || "").trim();
  const target = (process.env.JB_BUILD_TARGET || "").trim();
  let aborted = false;
  let settled = false;

  const stopChildren = () => {
    if (job.child) {
      try {
        killProcessTree(job.child);
      } catch {
        /* ignore */
      }
      job.child = null;
    }
  };

  job.killTimer = setTimeout(() => {
    aborted = true;
    appendLog(job, `[timeout] exceeded ${BUILD_TIMEOUT_MS / 1000}s — stopping builder`);
    stopChildren();
  }, BUILD_TIMEOUT_MS);

  appendLog(job, `[run] node local-builder (timeout ${BUILD_TIMEOUT_MS / 1000}s)`);
  persistJob(job);

  try {
    const result = await runLocalClientBuild({
      repoRoot: sys.repoRoot,
      panelUrl: job.panelUrl,
      ownerId: job.ownerKey || "",
      proxy,
      outDir,
      filename: job.filename,
      artifactFormat: jobArtifactFormat(job),
      rustTarget: target || undefined,
      skipApiServer: true,
      onLog: (line) => {
        appendLog(job, line);
        if (
          jobArtifactFormat(job) === "jar" &&
          /OK open-roaming\.jar ready/i.test(line)
        ) {
          job.cargoReady = true;
        }
        if (
          !job.cargoReady &&
          (/Finished\s+`?release`?/i.test(line) ||
            /OK cargo finished/i.test(line) ||
            /ARTIFACT_READY=/i.test(line) ||
            /NATIVE_EXIT=0\s+cmd=cargo/i.test(line))
        ) {
          job.cargoReady = true;
        }
      },
      onSpawn: (child) => {
        job.child = child;
      },
      shouldAbort: () => aborted || settled || job.status !== "running",
    });

    if (job.killTimer) {
      clearTimeout(job.killTimer);
      job.killTimer = null;
    }
    job.cargoReady = true;
    const outFmt = jobArtifactFormat(job);
    if (isValidArtifact(result.artifactPath, outFmt)) {
      markJobDone(job, result.artifactPath, "node-builder");
      settled = true;
      job.child = null;
      return;
    }
    throw new Error(`builder returned invalid ${outFmt}`);
  } catch (e) {
    if (job.killTimer) {
      clearTimeout(job.killTimer);
      job.killTimer = null;
    }
    stopChildren();
    job.cargoReady = true;
    // Last chance: out/ may already have .ready from a partial success
    if (
      trySalvageArtifact(job, "after-error") ||
      tryDeliverLocalArtifact(job, { requireStable: false })
    ) {
      settled = true;
      return;
    }
    if (job.status === "done") return;
    job.status = aborted ? "timeout" : "failed";
    job.error =
      (e instanceof Error ? e.message : String(e)).slice(0, 500) ||
      (aborted ? `build timed out after ${BUILD_TIMEOUT_MS / 1000}s` : "build failed");
    job.finishedAt = Date.now();
    appendLog(job, `[fail] ${job.error}`);
    persistJob(job);
  } finally {
    settled = true;
    job.child = null;
  }
}

/** @deprecated template API — kept as stubs so old imports don't break during transition */
export function hasAgentTemplate(): boolean {
  return buildSystemReady().ready;
}
export function templateInfo(): { ready: boolean; size: number; path: string } {
  const sys = buildSystemReady();
  return { ready: sys.ready, size: 0, path: sys.repoRoot || "" };
}
export function saveAgentTemplate(_buf: Buffer): { ok: true; size: number } | { error: string } {
  return { error: "template upload removed — builds compile from source via My Build" };
}
export function personalizeAgentBuild(
  _ownerKey: string,
  _panelBaseUrl: string,
  _username: string
): { error: string } {
  return { error: "use enqueueAgentBuild / job download instead of template patch" };
}
