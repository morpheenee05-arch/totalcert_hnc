/**
 * Node-orchestrated local client build.
 *
 * Replaces spawning build-client.ps1 as the panel child (pipe deadlocks / silent hangs).
 * Steps: bake markers → jar → cargo → atomic copy into THIS job's out/.
 * Subprocess stdout/stderr go to temp files; only filtered lines are logged.
 */
import {
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  renameSync,
  copyFileSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";

type LocalArtifactFormat = "exe" | "jar";

const MIN_PE_BYTES = 1_000_000;
const MIN_JAR_BYTES = 500_000;
const MARKER_OWNER = "JB_OWNER_ID_PLACEHOLDER_00000001"; // 32

export type LocalBuildLog = (line: string) => void;

export interface LocalBuildOptions {
  repoRoot: string;
  panelUrl: string;
  ownerId: string;
  proxy?: string;
  outDir: string;
  filename: string;
  artifactFormat?: LocalArtifactFormat;
  heartbeatSec?: number;
  rustTarget?: string;
  skipApiServer?: boolean;
  onLog: LocalBuildLog;
  /** Called whenever a long-lived child is spawned (so the panel can kill the tree). */
  onSpawn?: (child: ChildProcess) => void;
  shouldAbort?: () => boolean;
}

export interface LocalBuildResult {
  artifactPath: string;
  size: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function padFixed(value: string, len: number, padChar: string): string {
  if (value.length > len) {
    throw new Error(`value longer than ${len}: ${value.slice(0, 40)}…`);
  }
  return value + padChar.repeat(len - value.length);
}

function normalizeServerUrl(raw: string): string {
  let u = raw.trim().replace(/\/+$/, "");
  if (!u) throw new Error("empty server URL");
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(u)) u = `http://${u}`;
  if (!/^https?:\/\//i.test(u)) throw new Error(`need http(s) URL, got: ${raw}`);
  const uri = new URL(u);
  if (!uri.hostname) throw new Error(`invalid URL: ${raw}`);
  return u.replace(/\/+$/, "");
}

function normalizeProxy(raw: string): string {
  if (!raw || !raw.trim()) return "";
  let p = raw.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(p)) {
    if (!/^https?:\/\//i.test(p)) throw new Error(`bad proxy: ${raw}`);
    p = p.replace(/^https?:\/\//i, "");
  }
  if (!/^([^@]+@)?[^:]+:\d{1,5}$/.test(p)) {
    throw new Error(`proxy format user:pass@host:port, got: ${raw}`);
  }
  return p;
}

function isValidJar(path: string): boolean {
  let fd = -1;
  try {
    const st = statSync(path);
    if (st.size < MIN_JAR_BYTES) return false;
    fd = openSync(path, "r");
    const hdr = Buffer.alloc(2);
    const n = readSync(fd, hdr, 0, 2, 0);
    return n === 2 && hdr[0] === 0x50 && hdr[1] === 0x4b;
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

function isValidPe(path: string): boolean {
  let fd = -1;
  try {
    const st = statSync(path);
    if (st.size < MIN_PE_BYTES) return false;
    fd = openSync(path, "r");
    const hdr = Buffer.alloc(2);
    const n = readSync(fd, hdr, 0, 2, 0);
    return n === 2 && hdr[0] === 0x4d && hdr[1] === 0x5a;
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

function writeUtf8(path: string, text: string): void {
  writeFileSync(path, text, { encoding: "utf8" });
}

function bakeApiConfig(
  repoRoot: string,
  url: string,
  heartbeatSec: number,
  proxy: string,
  ownerId: string,
  buildTag: string
): void {
  const path = join(
    repoRoot,
    "payload",
    "open-roaming",
    "src",
    "dev",
    "jbootstrap",
    "payload",
    "api",
    "ApiConfig.java"
  );
  if (!existsSync(path)) throw new Error(`ApiConfig.java missing: ${path}`);
  let src = readFileSync(path, "utf8");
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const repl = (field: string, value: string) => {
    const re = new RegExp(`${field}\\s*=\\s*"[^"]*"`);
    if (!re.test(src)) throw new Error(`${field} not found in ApiConfig.java`);
    src = src.replace(re, `${field} = "${esc(value)}"`);
  };
  repl("BASE_URL", url);
  repl("HTTP_PROXY", proxy);
  repl("OWNER_ID", ownerId);
  repl("BUILD_TAG", buildTag);
  src = src.replace(
    /HEARTBEAT_INTERVAL_SEC\s*=\s*\d+/,
    `HEARTBEAT_INTERVAL_SEC = ${heartbeatSec}`
  );
  writeUtf8(path, src);
}

function bakeAgentBuildRs(
  repoRoot: string,
  url: string,
  ownerId: string,
  buildTag: string
): void {
  const path = join(repoRoot, "src", "agent_build.rs");
  if (!existsSync(path)) throw new Error(`agent_build.rs missing: ${path}`);
  let src = readFileSync(path, "utf8");
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  src = src.replace(
    /^pub static OWNER_ID: &str = "[^"]*";/m,
    `pub static OWNER_ID: &str = "${esc(ownerId)}";`
  );
  src = src.replace(
    /^pub static BASE_URL: &str =\s*"[^"]*";/ms,
    `pub static BASE_URL: &str = "${esc(url)}";`
  );
  src = src.replace(
    /^pub static BUILD_TAG: &str = "[^"]*";/m,
    `pub static BUILD_TAG: &str = "${esc(buildTag)}";`
  );
  writeUtf8(path, src);
}

function bakeTomlProxy(repoRoot: string, proxy: string): void {
  const path = join(repoRoot, "jbootstrap.toml");
  if (!existsSync(path)) throw new Error(`jbootstrap.toml missing: ${path}`);
  let src = readFileSync(path, "utf8");
  const esc = proxy.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  if (/^\[proxy\]\s*\r?\nurl\s*=\s*"[^"]*"/m.test(src)) {
    src = src.replace(
      /^(\[proxy\]\s*\r?\nurl\s*=\s*)"[^"]*"/m,
      `$1"${esc}"`
    );
  } else if (/^\[proxy\]/m.test(src)) {
    src = src.replace(/^(\[proxy\]\s*\r?\n)/m, `$1url = "${esc}"\n`);
  } else {
    src = src.replace(/\s*$/, "") + `\n\n[proxy]\nurl = "${esc}"\n`;
  }
  writeUtf8(path, src);
}

function killTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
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

const KEEP_LINE =
  /Finished|error\[|error:|FAILED|panic|Compiling jbootstrap|Linking|WARNING|FAIL|OK\s|Done:|Verified:|ARTIFACT_READY|NATIVE_EXIT|Building native|Packaging|Stripping|Embedded|Merging|javac|\.java:|symbol:|cannot find|JDK:|Download|Compiling\.\.\./i;

/** Windows panel builds often run as a service without JDK on PATH — probe standard install dirs. */
function findWindowsJdkHome(): string {
  const fromEnv = (process.env.JAVA_HOME || "").trim();
  if (fromEnv && existsSync(join(fromEnv, "bin", "javac.exe"))) return fromEnv;
  if (process.platform !== "win32") return "";
  const roots = [
    "C:\\Program Files\\Eclipse Adoptium",
    "C:\\Program Files\\Java",
    "C:\\Program Files\\Microsoft",
  ];
  for (const root of roots) {
    try {
      const candidates = readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^jdk-(17|21)/i.test(d.name))
        .map((d) => join(root, d.name))
        .sort()
        .reverse();
      for (const home of candidates) {
        if (existsSync(join(home, "bin", "javac.exe"))) return home;
      }
    } catch {
      /* ignore */
    }
  }
  return "";
}

function envWithJdk(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  let path = base.PATH || "";
  const jdk = findWindowsJdkHome();
  if (jdk) {
    const bin = join(jdk, "bin");
    if (!path.toLowerCase().includes(bin.toLowerCase())) {
      path = `${bin};${path}`;
    }
    base = { ...base, JAVA_HOME: jdk };
  }
  const home = base.USERPROFILE || base.HOME || "";
  if (home) {
    const cargoBin = join(home, ".cargo", "bin");
    if (existsSync(join(cargoBin, "cargo.exe")) && !path.toLowerCase().includes(cargoBin.toLowerCase())) {
      path = `${cargoBin};${path}`;
    }
  }
  return {
    ...base,
    PATH: path,
    CARGO_TERM_COLOR: "never",
    TERM: "dumb",
  };
}

async function runRedirected(
  cmd: string,
  args: string[],
  cwd: string,
  onLog: LocalBuildLog,
  onSpawn?: (c: ChildProcess) => void,
  shouldAbort?: () => boolean,
  label = cmd
): Promise<number> {
  const tag = randomBytes(4).toString("hex");
  const outLog = join(tmpdir(), `jb-node-${tag}.out.log`);
  const errLog = join(tmpdir(), `jb-node-${tag}.err.log`);
  writeFileSync(outLog, "");
  writeFileSync(errLog, "");

  const outFd = openSync(outLog, "a");
  const errFd = openSync(errLog, "a");
  let child: ChildProcess;
  try {
    child = spawn(cmd, args, {
      cwd,
      env: envWithJdk(process.env),
      windowsHide: true,
      stdio: ["ignore", outFd, errFd],
    });
  } catch (e) {
    try {
      closeSync(outFd);
    } catch {
      /* ignore */
    }
    try {
      closeSync(errFd);
    } catch {
      /* ignore */
    }
    throw e;
  }
  onSpawn?.(child);

  let outPos = 0;
  let errPos = 0;
  const started = Date.now();
  let lastBeat = started;

  const drain = (path: string, pos: number): { lines: string[]; pos: number } => {
    try {
      const st = statSync(path);
      if (st.size <= pos) return { lines: [], pos };
      const fd = openSync(path, "r");
      try {
        const buf = Buffer.alloc(st.size - pos);
        const n = readSync(fd, buf, 0, buf.length, pos);
        const text = buf.slice(0, n).toString("utf8");
        const lines = text.split(/\r?\n/).filter(Boolean);
        return { lines, pos: pos + n };
      } finally {
        closeSync(fd);
      }
    } catch {
      return { lines: [], pos };
    }
  };

  const emitKeep = (lines: string[]) => {
    for (const line of lines) {
      if (KEEP_LINE.test(line)) onLog(line);
    }
  };

  return await new Promise<number>((resolve, reject) => {
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      try {
        closeSync(outFd);
      } catch {
        /* ignore */
      }
      try {
        closeSync(errFd);
      } catch {
        /* ignore */
      }
      const d1 = drain(outLog, outPos);
      const d2 = drain(errLog, errPos);
      emitKeep(d1.lines);
      emitKeep(d2.lines);
      if (code !== 0) {
        const tail = (path: string) => {
          try {
            const lines = readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean);
            const slice = lines.slice(-80);
            if (slice.length) {
              onLog(`--- ${label} failed: last ${slice.length} log lines ---`);
              for (const line of slice) onLog(line);
            }
          } catch {
            /* ignore */
          }
        };
        tail(outLog);
        tail(errLog);
      }
      onLog(`NATIVE_EXIT=${code} cmd=${label}`);
      try {
        rmSync(outLog, { force: true });
      } catch {
        /* ignore */
      }
      try {
        rmSync(errLog, { force: true });
      } catch {
        /* ignore */
      }
      resolve(code);
    };

    const tick = setInterval(() => {
      if (shouldAbort?.()) {
        clearInterval(tick);
        killTree(child);
        finish(130);
        return;
      }
      const d1 = drain(outLog, outPos);
      outPos = d1.pos;
      emitKeep(d1.lines);
      const d2 = drain(errLog, errPos);
      errPos = d2.pos;
      emitKeep(d2.lines);
      const now = Date.now();
      if (now - lastBeat >= 15_000) {
        onLog(`… ${label} running (${Math.round((now - started) / 1000)}s)`);
        lastBeat = now;
      }
    }, 800);

    child.on("error", (err) => {
      clearInterval(tick);
      reject(err);
    });
    child.on("close", (code) => {
      clearInterval(tick);
      finish(code ?? 1);
    });
  });
}

function findCargoExe(repoRoot: string, rustTarget?: string): string | null {
  const candidates = [
    rustTarget ? join(repoRoot, "target", rustTarget, "release", "jbootstrap.exe") : "",
    join(repoRoot, "target", "release", "jbootstrap.exe"),
    join(repoRoot, "target", "x86_64-pc-windows-msvc", "release", "jbootstrap.exe"),
    join(repoRoot, "target", "x86_64-pc-windows-gnu", "release", "jbootstrap.exe"),
  ].filter(Boolean);
  let best: { path: string; mtime: number } | null = null;
  for (const p of candidates) {
    try {
      if (!existsSync(p)) continue;
      const st = statSync(p);
      if (st.size < 1024) continue;
      if (!best || st.mtimeMs > best.mtime) best = { path: p, mtime: st.mtimeMs };
    } catch {
      /* ignore */
    }
  }
  return best?.path ?? null;
}

async function atomicCopyArtifact(
  src: string,
  dest: string,
  format: LocalArtifactFormat,
  onLog: LocalBuildLog
): Promise<number> {
  const validate = format === "jar" ? isValidJar : isValidPe;
  const kind = format === "jar" ? "jar" : "PE";
  mkdirSync(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  const ready = `${dest}.ready`;
  for (let i = 1; i <= 16; i++) {
    try {
      try {
        rmSync(part, { force: true });
      } catch {
        /* ignore */
      }
      try {
        rmSync(ready, { force: true });
      } catch {
        /* ignore */
      }
      copyFileSync(src, part);
      if (!validate(part)) throw new Error(`copied file is not a valid ${kind}`);
      const len = statSync(part).size;
      await sleep(900);
      if (statSync(part).size !== len) throw new Error("size still changing");
      try {
        rmSync(dest, { force: true });
      } catch {
        /* ignore */
      }
      try {
        renameSync(part, dest);
      } catch {
        copyFileSync(part, dest);
        rmSync(part, { force: true });
      }
      writeFileSync(ready, `ok ${len}\n`, "utf8");
      if (!validate(dest)) throw new Error("dest invalid after rename");
      onLog(`ARTIFACT_READY=${dest}`);
      onLog(`OK ${kind} copied (${Math.round(len / 1024)} KB)`);
      return len;
    } catch (e) {
      onLog(`! copy attempt ${i}/16: ${e instanceof Error ? e.message : e}`);
      await sleep(2000);
    }
  }
  throw new Error(`failed to copy ${kind} to ${dest}`);
}

function findWindowsCargoExe(): string {
  const explicit = (process.env.JB_CARGO || process.env.CARGO_BIN || "").trim();
  if (explicit && existsSync(explicit)) return explicit;
  const home = process.env.USERPROFILE || process.env.HOME || "";
  if (home) {
    const userCargo = join(home, ".cargo", "bin", "cargo.exe");
    if (existsSync(userCargo)) return userCargo;
  }
  return process.platform === "win32" ? "cargo.exe" : "cargo";
}

function powershellCmd(): string {
  return process.env.JB_POWERSHELL || (process.platform === "win32" ? "powershell.exe" : "pwsh");
}

/**
 * Full personal client build for one job. Writes ONLY into opts.outDir.
 */
export async function runLocalClientBuild(
  opts: LocalBuildOptions
): Promise<LocalBuildResult> {
  const log = opts.onLog;
  const repo = opts.repoRoot;
  const abort = () => !!opts.shouldAbort?.();

  if (abort()) throw new Error("aborted");

  const apiUrlRaw = normalizeServerUrl(opts.panelUrl);
  const proxyUrl = normalizeProxy(opts.proxy || "");
  const apiUrl = padFixed(apiUrlRaw, 128, " ");
  const ownerBake = opts.ownerId
    ? padFixed(opts.ownerId.replace(/[^a-fA-F0-9]/g, "").toLowerCase().slice(0, 32), 32, "0")
    : MARKER_OWNER;
  const tagBake = randomBytes(8).toString("hex"); // 16 hex chars
  const proxyBake = padFixed(proxyUrl, 128, " ");
  const heartbeat = opts.heartbeatSec ?? 2;

  const format: LocalArtifactFormat =
    opts.artifactFormat === "jar" ? "jar" : "exe";
  let filename = opts.filename || (format === "jar" ? "client.jar" : "client.exe");
  if (format === "jar") {
    if (!filename.toLowerCase().endsWith(".jar")) {
      filename = filename.replace(/\.exe$/i, "") + ".jar";
    }
  } else if (!filename.toLowerCase().endsWith(".exe")) {
    filename += ".exe";
  }
  const outPath = join(opts.outDir, filename);
  mkdirSync(opts.outDir, { recursive: true });

  log("==========================================");
  log(`jbootstrap — node local builder (${format})`);
  log("==========================================");
  log(`Server       ${apiUrlRaw}`);
  log(`OwnerId      ${opts.ownerId || "(none)"}`);
  log(`Proxy        ${proxyUrl ? "(set)" : "(none)"}`);
  log(`Output       ${outPath}`);

  log("[1/4] Baking markers (ApiConfig.java + agent_build.rs + toml)");
  bakeApiConfig(repo, apiUrl, heartbeat, proxyBake, ownerBake, tagBake);
  bakeAgentBuildRs(repo, apiUrl, ownerBake, tagBake);
  bakeTomlProxy(repo, proxyUrl);
  log("OK markers baked");

  if (abort()) throw new Error("aborted");

  log("[2/4] Building Java payload (open-roaming.jar)");
  const jarScript = join(repo, "payload", "open-roaming", "build.ps1");
  if (!existsSync(jarScript)) throw new Error(`missing ${jarScript}`);
  const ps = powershellCmd();
  const jarCode = await runRedirected(
    ps,
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", jarScript],
    join(repo, "payload", "open-roaming"),
    log,
    opts.onSpawn,
    abort,
    "open-roaming.jar"
  );
  if (jarCode !== 0) throw new Error(`open-roaming build failed (exit ${jarCode})`);
  const jarPath = join(repo, "payload", "open-roaming", "open-roaming.jar");
  if (!existsSync(jarPath)) throw new Error("open-roaming.jar missing after build");
  log(`OK open-roaming.jar ready (${Math.round(statSync(jarPath).size / 1024)} KB)`);

  if (format === "jar") {
    if (abort()) throw new Error("aborted");
    log("[3/4] Skip cargo (JAR-only build)");
    log("[4/4] Atomic copy → job out/");
    const size = await atomicCopyArtifact(jarPath, outPath, "jar", log);
    log(`DONE personalized jar @ ${statSync(jarPath).mtimeMs}`);
    return { artifactPath: outPath, size };
  }

  // CRITICAL: bust cargo include_bytes! cache — otherwise My Build ships stale jar (old BUILD tag)
  forceJarEmbedStamp(repo, jarPath, log);

  if (abort()) throw new Error("aborted");

  if (!opts.skipApiServer) {
    log("[2b] Building api-server.jar");
    const apiScript = join(repo, "payload", "api-server", "build.ps1");
    if (existsSync(apiScript)) {
      const apiCode = await runRedirected(
        ps,
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", apiScript],
        join(repo, "payload", "api-server"),
        log,
        opts.onSpawn,
        abort,
        "api-server.jar"
      );
      if (apiCode !== 0) throw new Error(`api-server build failed (exit ${apiCode})`);
    }
  } else {
    log("[2b] Skip api-server.jar");
  }

  if (abort()) throw new Error("aborted");

  log("[3/4] cargo build --release");
  const cargoArgs = ["build", "--release"];
  const target =
    (opts.rustTarget || "").trim() ||
    (process.platform === "win32" ? "" : "x86_64-pc-windows-gnu");
  if (target) cargoArgs.push("--target", target);

  const buildStarted = Date.now();
  const cargoExe = findWindowsCargoExe();
  if (!existsSync(cargoExe)) {
    throw new Error(
      "cargo not found. Install Rust (https://rustup.rs), default host tools, then restart the panel. " +
        "Or set JB_CARGO=C:\\Users\\YOU\\.cargo\\bin\\cargo.exe in the panel service env."
    );
  }
  let cargoCode = await runRedirected(
    cargoExe,
    cargoArgs,
    repo,
    log,
    opts.onSpawn,
    abort,
    "cargo"
  );
  if (cargoCode !== 0) throw new Error(`cargo build failed (exit ${cargoCode})`);
  log("OK cargo finished");

  if (abort()) throw new Error("aborted");

  let built = findCargoExe(repo, target || undefined);
  if (!built || !isValidPe(built)) {
    throw new Error("release jbootstrap.exe missing or invalid after cargo");
  }
  let st = statSync(built);
  if (st.mtimeMs < buildStarted - 1000) {
    // Incremental skipped re-link — delete PE and rebuild once so jar is actually embedded
    log("WARN cargo did not rewrite PE — forcing clean re-link");
    try {
      rmSync(built, { force: true });
    } catch {
      /* ignore */
    }
    forceJarEmbedStamp(repo, jarPath, log);
    const retryStarted = Date.now();
    cargoCode = await runRedirected(
      cargoExe,
      cargoArgs,
      repo,
      log,
      opts.onSpawn,
      abort,
      "cargo-relink"
    );
    if (cargoCode !== 0) throw new Error(`cargo re-link failed (exit ${cargoCode})`);
    built = findCargoExe(repo, target || undefined);
    if (!built || !isValidPe(built)) {
      throw new Error("release exe missing after forced re-link");
    }
    st = statSync(built);
    if (st.mtimeMs < retryStarted - 1000) {
      throw new Error(
        "cargo still did not rewrite PE — delete target/release and retry My Build"
      );
    }
    log("OK PE re-linked with fresh jar");
  }

  log("[4/4] Atomic copy → job out/");
  const size = await atomicCopyArtifact(built, outPath, "exe", log);
  log(`DONE build embeds jar @ ${statSync(jarPath).mtimeMs}`);
  return { artifactPath: outPath, size };
}

/** Invalidate cargo include_bytes!(open-roaming.jar) incremental cache. */
function forceJarEmbedStamp(repo: string, jarPath: string, log: LocalBuildLog): void {
  const hash = createHash("sha256").update(readFileSync(jarPath)).digest("hex");
  const rev = join(repo, "src", "embedded_jar_rev.txt");
  writeFileSync(rev, `${hash}\n${statSync(jarPath).size}\n${Date.now()}\n`, "utf8");
  const payloadRs = join(repo, "src", "payload.rs");
  if (existsSync(payloadRs)) {
    try {
      const now = new Date();
      utimesSync(payloadRs, now, now);
    } catch {
      /* ignore */
    }
  }
  log(`OK jar embed stamp ${hash.slice(0, 12)} (sha256)`);
}
