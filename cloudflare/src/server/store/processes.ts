import { touchTcClient } from "./totalcontrol.js";

export interface ProcEntry {
  pid: number;
  ppid: number;
  name: string;
  path: string;
  memoryMb: number;
}

export interface ProcSnapshot {
  clientId: string;
  updatedAt: number;
  processes: ProcEntry[];
  error?: string;
  commandId?: string;
}

const snapshots = new Map<string, ProcSnapshot>();

function str(v: unknown, max = 500): string {
  return String(v ?? "").slice(0, max);
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function setProcessSnapshot(
  body: Record<string, unknown>
): { ok: true } | { error: string } {
  const clientId = str(body.clientId, 64).trim();
  if (!clientId) return { error: "clientId required" };

  const raw = Array.isArray(body.processes) ? body.processes : [];
  const processes: ProcEntry[] = [];
  for (const item of raw.slice(0, 5000)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const pid = num(o.pid);
    if (pid <= 0) continue;
    processes.push({
      pid,
      ppid: Math.max(0, num(o.ppid)),
      name: str(o.name, 256) || `pid-${pid}`,
      path: str(o.path, 1024),
      memoryMb: Math.max(0, num(o.memoryMb)),
    });
  }

  const err = str(body.error, 500).trim();
  snapshots.set(clientId, {
    clientId,
    updatedAt: num(body.updatedAt, Date.now()) || Date.now(),
    processes,
    error: err || undefined,
    commandId: str(body.commandId, 32) || undefined,
  });
  touchTcClient(clientId, "processes:list");
  return { ok: true };
}

export function getProcessSnapshot(clientId: string): ProcSnapshot | null {
  return snapshots.get(clientId) ?? null;
}

export function clearProcessSnapshot(clientId: string): void {
  snapshots.delete(clientId);
}
