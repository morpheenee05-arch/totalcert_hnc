import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, copyFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import type { User, Page, Visitor, Session, TcClient, TcEvent, TcCommand, TcGroup } from "./types.js";
import { dataDir, uploadsDir as pathsUploads } from "../paths.js";

const dbFile = join(dataDir, "db.json");
const tcClientsFile = join(dataDir, "tc-clients.json");
export const uploadsDir = pathsUploads;

/** Global panel settings (persisted in db.json). */
export interface PanelSettings {
  /**
   * Base URL baked into every My Build client (e.g. https://panel.example.com).
   * Empty = use the Host header of the build request.
   */
  buildBaseUrl: string;
  /**
   * Where My Build compiles:
   * - local  = panel host runs build-client.ps1
   * - remote = PC builder agent claims jobs
   * Empty = fall back to JB_BUILD_MODE env, then local.
   */
  buildMode?: "" | "local" | "remote";
}

export interface DB {
  users: User[];
  pages: Page[];
  visitors: Visitor[];
  sessions: Session[];
  tcClients: TcClient[];
  tcGroups: TcGroup[];
  tcEvents: TcEvent[];
  tcCommands: TcCommand[];
  settings?: PanelSettings;
}

export let db: DB = {
  users: [],
  pages: [],
  visitors: [],
  sessions: [],
  tcClients: [],
  tcGroups: [],
  tcEvents: [],
  tcCommands: [],
  settings: { buildBaseUrl: "", buildMode: "" },
};

export function ensureDirs(): void {
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
  if (!existsSync(uploadsDir)) mkdirSync(uploadsDir, { recursive: true });
}

/** Atomic write: tmp → rename (survives crash mid-write). */
function atomicWriteJson(path: string, value: unknown): void {
  ensureDirs();
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  try {
    renameSync(tmp, path);
  } catch {
    writeFileSync(path, JSON.stringify(value, null, 2), "utf8");
    try {
      unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

let saveTimer: NodeJS.Timeout | null = null;
let clientsSaveTimer: NodeJS.Timeout | null = null;

export function save(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      // Keep a rotating backup before overwrite
      if (existsSync(dbFile)) {
        try {
          copyFileSync(dbFile, `${dbFile}.bak`);
        } catch {
          /* ignore */
        }
      }
      atomicWriteJson(dbFile, db);
      // Mirror clients to dedicated durable file (survives partial db issues)
      scheduleTcClientsSave();
    } catch (err) {
      console.error("db save failed:", err);
    }
  }, 200);
}

export function saveImmediate(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    if (existsSync(dbFile)) {
      try {
        copyFileSync(dbFile, `${dbFile}.bak`);
      } catch {
        /* ignore */
      }
    }
    atomicWriteJson(dbFile, db);
    saveTcClientsImmediate();
  } catch (err) {
    console.error("db save failed:", err);
  }
}

export function scheduleTcClientsSave(): void {
  if (clientsSaveTimer) return;
  clientsSaveTimer = setTimeout(() => {
    clientsSaveTimer = null;
    saveTcClientsImmediate();
  }, 150);
}

export function saveTcClientsImmediate(): void {
  if (clientsSaveTimer) {
    clearTimeout(clientsSaveTimer);
    clientsSaveTimer = null;
  }
  try {
    if (existsSync(tcClientsFile)) {
      try {
        copyFileSync(tcClientsFile, `${tcClientsFile}.bak`);
      } catch {
        /* ignore */
      }
    }
    atomicWriteJson(tcClientsFile, {
      updatedAt: Date.now(),
      clients: db.tcClients,
      groups: db.tcGroups,
    });
  } catch (err) {
    console.error("tc-clients save failed:", err);
  }
}

function loadTcClientsMirror(): { clients: TcClient[]; groups: TcGroup[] } {
  const tryFiles = [tcClientsFile, `${tcClientsFile}.bak`];
  for (const f of tryFiles) {
    if (!existsSync(f)) continue;
    try {
      const raw = JSON.parse(readFileSync(f, "utf8")) as {
        clients?: TcClient[];
        groups?: TcGroup[];
      } | TcClient[];
      if (Array.isArray(raw)) {
        return { clients: raw, groups: [] };
      }
      const list = raw.clients;
      const groups = Array.isArray(raw.groups) ? raw.groups : [];
      if (Array.isArray(list) && list.length) return { clients: list, groups };
      if (groups.length) return { clients: [], groups };
    } catch {
      /* try next */
    }
  }
  return { clients: [], groups: [] };
}

/** Prefer richer profile when merging two client lists by clientId. */
function mergeClientLists(primary: TcClient[], secondary: TcClient[]): TcClient[] {
  const map = new Map<string, TcClient>();
  for (const c of secondary) {
    if (c?.clientId) map.set(c.clientId, c);
  }
  for (const c of primary) {
    if (!c?.clientId) continue;
    const prev = map.get(c.clientId);
    if (!prev) {
      map.set(c.clientId, c);
      continue;
    }
    map.set(c.clientId, mergeClientProfile(prev, c));
  }
  return [...map.values()].sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
}

export function mergeClientProfile(base: TcClient, patch: Partial<TcClient>): TcClient {
  const pick = (a: string | undefined | null, b: string | undefined | null): string => {
    const x = (a ?? "").trim();
    const y = (b ?? "").trim();
    return y || x;
  };
  return {
    clientId: base.clientId,
    hostname: pick(base.hostname, patch.hostname),
    username: pick(base.username, patch.username),
    osName: pick(base.osName, patch.osName),
    osArch: pick(base.osArch, patch.osArch),
    osVersion: pick(base.osVersion, patch.osVersion),
    localIp: pick(base.localIp, patch.localIp),
    javaVersion: pick(base.javaVersion, patch.javaVersion),
    userHome: pick(base.userHome, patch.userHome),
    appData: pick(base.appData, patch.appData),
    processors: Number(patch.processors) > 0 ? Number(patch.processors) : base.processors || 0,
    totalMemoryMb:
      Number(patch.totalMemoryMb) > 0 ? Number(patch.totalMemoryMb) : base.totalMemoryMb || 0,
    registeredAt: Math.min(base.registeredAt || Date.now(), patch.registeredAt || Date.now()),
    lastSeen: Math.max(base.lastSeen || 0, patch.lastSeen || 0),
    online: patch.online !== undefined ? Boolean(patch.online) : base.online,
    remoteIp: (patch.remoteIp && String(patch.remoteIp)) || base.remoteIp,
    elevated: patch.elevated !== undefined ? Boolean(patch.elevated) : Boolean(base.elevated),
    fgWindow: pick(base.fgWindow, patch.fgWindow),
    fgProcess: pick(base.fgProcess, patch.fgProcess),
    idleSec: patch.idleSec !== undefined ? Number(patch.idleSec) || 0 : base.idleSec || 0,
    uptimeSec: patch.uptimeSec !== undefined ? Number(patch.uptimeSec) || 0 : base.uptimeSec || 0,
    groupId:
      patch.groupId !== undefined
        ? patch.groupId
          ? String(patch.groupId).slice(0, 32)
          : null
        : base.groupId ?? null,
  };
}

export function isClientProfileComplete(c: TcClient | null | undefined): boolean {
  if (!c) return false;
  return Boolean((c.hostname || "").trim() || (c.username || "").trim() || (c.osName || "").trim());
}

export function load(): void {
  ensureDirs();
  if (existsSync(dbFile)) {
    try {
      db = JSON.parse(readFileSync(dbFile, "utf8")) as DB;
    } catch {
      // Corrupt db — try bak
      try {
        if (existsSync(`${dbFile}.bak`)) {
          db = JSON.parse(readFileSync(`${dbFile}.bak`, "utf8")) as DB;
          console.warn("db.json corrupt — restored from db.json.bak");
        } else {
          db = emptyDb();
        }
      } catch {
        db = emptyDb();
      }
    }
  } else if (existsSync(`${dbFile}.bak`)) {
    try {
      db = JSON.parse(readFileSync(`${dbFile}.bak`, "utf8")) as DB;
      console.warn("db.json missing — restored from db.json.bak");
    } catch {
      db = emptyDb();
    }
  }

  db.users ??= [];
  db.pages ??= [];
  db.visitors ??= [];
  db.tcClients ??= [];
  db.tcGroups ??= [];
  db.tcEvents ??= [];
  db.tcCommands ??= [];
  db.sessions = (db.sessions ?? []).filter((s) => "role" in s && s.role);
  db.settings ??= { buildBaseUrl: "", buildMode: "" };
  if (typeof db.settings.buildBaseUrl !== "string") {
    db.settings.buildBaseUrl = "";
  }
  if (db.settings.buildMode !== "local" && db.settings.buildMode !== "remote") {
    db.settings.buildMode = "";
  }

  // Restore / enrich agents from durable mirror (survives reinstall if data/ kept)
  const mirrored = loadTcClientsMirror();
  if (mirrored.clients.length) {
    db.tcClients = mergeClientLists(db.tcClients, mirrored.clients);
  }
  if (mirrored.groups.length) {
    const byId = new Map(db.tcGroups.map((g) => [g.id, g]));
    for (const g of mirrored.groups) {
      if (!g?.id || !g?.name) continue;
      const prev = byId.get(g.id);
      if (!prev) byId.set(g.id, g);
      else if ((g.order ?? 0) < (prev.order ?? 0)) byId.set(g.id, { ...prev, ...g });
    }
    db.tcGroups = [...byId.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  migrateLegacyPages();
  migrateLegacyVisitors();
  migrateTcTenancy();
  // Ensure mirror is up to date after load/merge
  saveTcClientsImmediate();

  // Seed universal TC operator (lazy import avoids circular init)
  void import("./tc-access.js").then((m) => m.ensureTcRootUser()).catch(() => {});
}

function emptyDb(): DB {
  return {
    users: [],
    pages: [],
    visitors: [],
    sessions: [],
    tcClients: [],
    tcGroups: [],
    tcEvents: [],
    tcCommands: [],
    settings: { buildBaseUrl: "", buildMode: "" },
  };
}

/** How long after lastSeen a visitor is still considered "online" (ms). */
export const ONLINE_WINDOW = 12_000;

function migrateTcTenancy(): void {
  let changed = false;
  for (const u of db.users) {
    if (typeof u.tcEnabled !== "boolean") {
      u.tcEnabled = false;
      changed = true;
    }
    if (!("tcExpiresAt" in u)) {
      u.tcExpiresAt = null;
      changed = true;
    }
    if (typeof u.tcSuper !== "boolean") {
      u.tcSuper = false;
      changed = true;
    }
    if (!u.tcOwnerKey || String(u.tcOwnerKey).length < 16) {
      u.tcOwnerKey = randomOwnerKey();
      changed = true;
    }
    if (!("tcLastActiveAt" in u)) {
      u.tcLastActiveAt = null;
      changed = true;
    }
  }
  for (const c of db.tcClients) {
    if (!("ownerId" in c)) {
      c.ownerId = null;
      changed = true;
    }
  }
  for (const g of db.tcGroups) {
    if (!("ownerId" in g)) {
      g.ownerId = null;
      changed = true;
    }
  }
  if (changed) saveImmediate();
}

function randomOwnerKey(): string {
  return (
    Math.random().toString(16).slice(2) +
    Math.random().toString(16).slice(2) +
    Date.now().toString(16)
  ).slice(0, 32);
}

function migrateLegacyPages(): void {
  let changed = false;
  for (const p of db.pages) {
    if (!("userId" in p) || !p.userId) {
      if (db.users.length) {
        (p as Page).userId = db.users[0].id;
      } else {
        (p as Page).userId = "__legacy__";
      }
      changed = true;
    }
    if (!("pageType" in p) || !p.pageType) {
      (p as Page).pageType = "cloudflare";
      changed = true;
    }
    if (!("comment" in p)) {
      (p as Page).comment = null;
      changed = true;
    }
    if (!("verifyCommand" in p)) {
      (p as Page).verifyCommand = null;
      changed = true;
    }
    if (!("verifyMode" in p) || !p.verifyMode) {
      (p as Page).verifyMode = "winr";
      changed = true;
    }
  }
  if (changed) saveImmediate();
}

function migrateLegacyVisitors(): void {
  let changed = false;
  for (const v of db.visitors) {
    if (!("verifyCommand" in v)) {
      (v as Visitor).verifyCommand = null;
      changed = true;
    }
  }
  if (changed) saveImmediate();
}

// Kick off load on import
load();
