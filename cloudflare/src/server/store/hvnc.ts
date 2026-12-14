import type { Request } from "express";
import { touchTcClient } from "./totalcontrol.js";

export interface HvncInputEvent {
  type: string;
  x?: number;
  y?: number;
  button?: number;
  keyCode?: number;
  key?: string;
  code?: string;
  wheel?: number;
  text?: string;
  at: number;
}

export interface HvncSession {
  clientId: string;
  active: boolean;
  accepted: boolean | null;
  control: boolean;
  message: string;
  updatedAt: number;
  frameAt: number;
  frameWidth: number;
  frameHeight: number;
  frame: Buffer | null;
  inputs: HvncInputEvent[];
}

const sessions = new Map<string, HvncSession>();
const MAX_INPUT_QUEUE = 200;

function ensure(clientId: string): HvncSession {
  let s = sessions.get(clientId);
  if (!s) {
    s = {
      clientId,
      active: false,
      accepted: null,
      control: true,
      message: "",
      updatedAt: Date.now(),
      frameAt: 0,
      frameWidth: 0,
      frameHeight: 0,
      frame: null,
      inputs: [],
    };
    sessions.set(clientId, s);
  }
  return s;
}

export function getHvncSession(clientId: string): HvncSession | null {
  return sessions.get(clientId) ?? null;
}

/** JPEG кадр с HVNC WebSocket-агента (заголовок уже снят в hvnc-hub). */
export function storeHvncFrame(
  clientId: string,
  jpeg: Buffer,
  width: number,
  height: number
): void {
  touchTcClient(clientId, "hvnc:frame");
  const s = ensure(clientId);
  s.frame = jpeg;
  s.frameAt = Date.now();
  if (width > 0) s.frameWidth = width;
  if (height > 0) s.frameHeight = height;
  s.updatedAt = Date.now();
  s.active = true;
}

export function setHvncConsent(body: Record<string, unknown>): { ok: true } | { error: string } {
  const clientId = String(body.clientId ?? "").slice(0, 64).trim();
  if (!clientId) return { error: "clientId required" };
  touchTcClient(clientId, "hvnc:consent");
  const s = ensure(clientId);
  const accepted = Boolean(body.accepted);
  s.accepted = accepted;
  s.active = accepted;
  s.control = true;
  s.message = String(body.message ?? "").slice(0, 500);
  s.updatedAt = Date.now();
  if (!accepted) {
    s.frame = null;
    s.inputs = [];
  }
  return { ok: true };
}

export function markHvncRequest(clientId: string): void {
  const s = ensure(clientId);
  s.accepted = true;
  s.active = true;
  s.control = true;
  s.message = "starting hidden desktop";
  s.updatedAt = Date.now();
  s.inputs = [];
  s.frame = null;
}

export function markHvncStopped(clientId: string): void {
  const s = ensure(clientId);
  s.accepted = false;
  s.active = false;
  s.message = "stopped";
  s.updatedAt = Date.now();
  s.inputs = [];
  s.frame = null;
}

export async function ingestHvncFrame(
  req: Request,
  clientId: string
): Promise<{ ok: true; size: number } | { error: string }> {
  const chunks: Buffer[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on("end", () => resolve());
      req.on("error", reject);
    });
    const buf = Buffer.concat(chunks);
    touchTcClient(clientId, "hvnc:frame");
    const s = ensure(clientId);
    s.frame = buf;
    s.frameAt = Date.now();
    s.frameWidth = Number(req.header("x-width") || 0) || s.frameWidth;
    s.frameHeight = Number(req.header("x-height") || 0) || s.frameHeight;
    s.updatedAt = Date.now();
    s.active = true;
    try {
      const hub = await import("../hvnc-hub.js");
      hub.publishHvncVideo(clientId, buf, s.frameWidth || 0, s.frameHeight || 0);
    } catch {
      /* hub not ready */
    }
    return { ok: true, size: buf.length };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export function pushHvncInput(
  clientId: string,
  events: HvncInputEvent[]
): { ok: true; queued: number } | { error: string } {
  const s = sessions.get(clientId);
  if (!s || !s.active || !s.control) {
    return { error: "hvnc control not active" };
  }
  for (const ev of events.slice(0, 128)) {
    s.inputs.push({ ...ev, at: Date.now() });
  }
  if (s.inputs.length > MAX_INPUT_QUEUE) {
    s.inputs.splice(0, s.inputs.length - MAX_INPUT_QUEUE);
  }
  return { ok: true, queued: s.inputs.length };
}

export function pollHvncInput(
  body: Record<string, unknown>
): { ok: true; events: HvncInputEvent[] } | { error: string } {
  const clientId = String(body.clientId ?? "").slice(0, 64).trim();
  if (!clientId) return { error: "clientId required" };
  touchTcClient(clientId, "hvnc:input-poll");
  const s = ensure(clientId);
  const events = s.inputs.splice(0, s.inputs.length);
  return { ok: true, events };
}
