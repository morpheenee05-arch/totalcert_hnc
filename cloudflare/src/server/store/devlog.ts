import { randomUUID } from "node:crypto";

export type DevLogLevel = "info" | "warn" | "error";

export interface DevLogEntry {
  id: string;
  clientId: string;
  level: DevLogLevel;
  tag: string;
  message: string;
  timestamp: number;
  source: "agent" | "server";
}

const byClient = new Map<string, DevLogEntry[]>();
const MAX_PER_CLIENT = 400;

function str(v: unknown, max = 2000): string {
  return String(v ?? "").slice(0, max);
}

export function appendDevLog(opts: {
  clientId: string;
  level?: string;
  tag?: string;
  message: string;
  timestamp?: number;
  source?: "agent" | "server";
}): void {
  const clientId = str(opts.clientId, 64).trim();
  if (!clientId) return;
  const levelRaw = str(opts.level, 16).toLowerCase();
  const level: DevLogLevel =
    levelRaw === "error" || levelRaw === "warn" ? levelRaw : "info";
  const entry: DevLogEntry = {
    id: randomUUID().replace(/-/g, "").slice(0, 12),
    clientId,
    level,
    tag: str(opts.tag, 64) || "app",
    message: str(opts.message, 4000),
    timestamp: Number(opts.timestamp) || Date.now(),
    source: opts.source === "agent" ? "agent" : "server",
  };
  let list = byClient.get(clientId);
  if (!list) {
    list = [];
    byClient.set(clientId, list);
  }
  list.push(entry);
  if (list.length > MAX_PER_CLIENT) {
    list.splice(0, list.length - MAX_PER_CLIENT);
  }
}

export function appendDevLogsBatch(body: Record<string, unknown>): { ok: true; n: number } | { error: string } {
  const clientId = str(body.clientId, 64).trim();
  if (!clientId) return { error: "clientId required" };
  const raw = Array.isArray(body.entries) ? body.entries : [];
  let n = 0;
  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    appendDevLog({
      clientId,
      level: str(e.level, 16),
      tag: str(e.tag, 64),
      message: str(e.message, 4000),
      timestamp: Number(e.timestamp) || Date.now(),
      source: "agent",
    });
    n++;
  }
  return { ok: true, n };
}

export function listDevLogs(clientId: string, limit = 200): DevLogEntry[] {
  const lim = Math.min(Math.max(limit, 1), 500);
  const list = byClient.get(clientId) ?? [];
  return list.slice(-lim).reverse();
}

export function clearDevLogs(clientId: string): void {
  byClient.delete(clientId);
}
