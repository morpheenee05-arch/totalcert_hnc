import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  renameSync,
} from "node:fs";
import { basename, join } from "node:path";
import { dataDir, tcTransfersDir } from "../paths.js";

export { tcTransfersDir };

export interface FsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modified: number;
  extension: string;
}

export interface FsListing {
  clientId: string;
  path: string;
  parent: string | null;
  entries: FsEntry[];
  error?: string;
  updatedAt: number;
  commandId?: string;
}

export interface FsTransfer {
  id: string;
  clientId: string;
  direction: "from_client" | "to_client";
  remotePath: string;
  fileName: string;
  size: number;
  status: "pending" | "ready" | "failed" | "consumed";
  error?: string;
  createdAt: number;
  updatedAt: number;
}

const listings = new Map<string, FsListing>();
const transfers = new Map<string, FsTransfer>();

export const FS_MAX_BYTES = Number.POSITIVE_INFINITY;

function str(v: unknown, max = 500): string {
  return String(v ?? "").slice(0, max);
}

export function ensureTcFsDirs(): void {
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
  if (!existsSync(tcTransfersDir)) mkdirSync(tcTransfersDir, { recursive: true });
}

export function transferFilePath(id: string): string {
  return join(tcTransfersDir, id);
}

export function setFsListing(body: Record<string, unknown>): { ok: true } | { error: string } {
  const clientId = str(body.clientId, 64).trim();
  if (!clientId) return { error: "clientId required" };

  const path = str(body.path, 1024);
  const parent = body.parent == null || body.parent === "" ? null : str(body.parent, 1024);
  const error = body.error ? str(body.error, 2000) : undefined;
  const commandId = body.commandId ? str(body.commandId, 32) : undefined;

  const raw = Array.isArray(body.entries) ? body.entries : [];
  const entries: FsEntry[] = [];
  for (const item of raw.slice(0, 3000)) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    const name = str(e.name, 512);
    if (!name) continue;
    entries.push({
      name,
      path: str(e.path, 1024) || name,
      isDir: Boolean(e.isDir),
      size: Number(e.size) || 0,
      modified: Number(e.modified) || 0,
      extension: str(e.extension, 32),
    });
  }

  listings.set(clientId, {
    clientId,
    path,
    parent,
    entries,
    error,
    updatedAt: Date.now(),
    commandId,
  });
  return { ok: true };
}

export function getFsListing(clientId: string): FsListing | null {
  return listings.get(clientId) ?? null;
}

export function createDownloadTransfer(clientId: string, remotePath: string): FsTransfer {
  const id = randomUUID().replace(/-/g, "").slice(0, 16);
  const fileName = basename(remotePath.replace(/\//g, "\\")) || "file";
  const t: FsTransfer = {
    id,
    clientId,
    direction: "from_client",
    remotePath,
    fileName,
    size: 0,
    status: "pending",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  transfers.set(id, t);
  return t;
}

export function createUploadTransfer(
  clientId: string,
  remotePath: string,
  fileName: string,
  tmpPath: string,
  size: number
): FsTransfer | { error: string } {
  ensureTcFsDirs();
  const id = randomUUID().replace(/-/g, "").slice(0, 16);
  const dest = transferFilePath(id);
  try {
    renameSync(tmpPath, dest);
  } catch {
    try {
      writeFileSync(dest, readFileSync(tmpPath));
      unlinkSync(tmpPath);
    } catch (e) {
      return { error: `failed to store upload: ${(e as Error).message}` };
    }
  }
  const t: FsTransfer = {
    id,
    clientId,
    direction: "to_client",
    remotePath,
    fileName: fileName || basename(remotePath) || "file",
    size,
    status: "ready",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  transfers.set(id, t);
  return t;
}

export function receiveClientFile(opts: {
  clientId: string;
  transferId: string;
  fileName?: string;
  remotePath?: string;
  buffer: Buffer;
}): { ok: true; transfer: FsTransfer } | { error: string } {
  const t = transfers.get(opts.transferId);
  if (!t || t.clientId !== opts.clientId) {
    return { error: "transfer not found" };
  }
  if (t.direction !== "from_client") {
    return { error: "wrong transfer direction" };
  }
  ensureTcFsDirs();
  try {
    writeFileSync(transferFilePath(opts.transferId), opts.buffer);
  } catch (e) {
    t.status = "failed";
    t.error = (e as Error).message;
    t.updatedAt = Date.now();
    return { error: t.error };
  }
  t.size = opts.buffer.length;
  if (opts.fileName) t.fileName = str(opts.fileName, 512);
  if (opts.remotePath) t.remotePath = str(opts.remotePath, 1024);
  t.status = "ready";
  t.updatedAt = Date.now();
  return { ok: true, transfer: t };
}

/** Файл уже записан на диск (stream) — только обновить метаданные. */
export function markTransferReadyFromDisk(
  transferId: string,
  size: number,
  fileName?: string,
  remotePath?: string
): { ok: true; transfer: FsTransfer } | { error: string } {
  const t = transfers.get(transferId);
  if (!t) return { error: "transfer not found" };
  t.size = size;
  if (fileName) t.fileName = str(fileName, 512);
  if (remotePath) t.remotePath = str(remotePath, 1024);
  t.status = "ready";
  t.updatedAt = Date.now();
  return { ok: true, transfer: t };
}

export function getTransfer(id: string): FsTransfer | null {
  return transfers.get(id) ?? null;
}

export function listTransfers(clientId: string): FsTransfer[] {
  return [...transfers.values()]
    .filter((t) => t.clientId === clientId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 50);
}

export function readTransferBytes(id: string): Buffer | null {
  const path = transferFilePath(id);
  if (!existsSync(path)) return null;
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

export function markTransferConsumed(id: string): void {
  const t = transfers.get(id);
  if (!t) return;
  t.status = "consumed";
  t.updatedAt = Date.now();
}

export function failTransfer(id: string, error: string): void {
  const t = transfers.get(id);
  if (!t) return;
  t.status = "failed";
  t.error = error;
  t.updatedAt = Date.now();
}

export function deleteTransfer(id: string): boolean {
  if (!transfers.has(id)) return false;
  transfers.delete(id);
  try {
    unlinkSync(transferFilePath(id));
  } catch {
    /* ignore */
  }
  return true;
}
