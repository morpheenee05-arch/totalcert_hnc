import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Request, Response } from "express";
import { touchTcClient } from "./totalcontrol.js";
import { dataDir } from "../paths.js";

const ssDir = join(dataDir, "ss-frames");

export interface SsInputEvent {
  type: string;
  x?: number;
  y?: number;
  button?: number;
  keyCode?: number;
  key?: string;
  /** KeyboardEvent.code — Space, ControlLeft, … */
  code?: string;
  wheel?: number;
  text?: string;
  at: number;
}

export interface SsDeviceOption {
  id: string;
  name: string;
  kind?: string;
  index?: number;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
}

export interface SsDevices {
  monitors: SsDeviceOption[];
  inputs: SsDeviceOption[];
  outputs: SsDeviceOption[];
  cameras: SsDeviceOption[];
  updatedAt: number;
}

export interface SsSession {
  clientId: string;
  active: boolean;
  accepted: boolean | null;
  screen: boolean;
  mic: boolean;
  systemAudio: boolean;
  control: boolean;
  webcam: boolean;
  message: string;
  updatedAt: number;
  frameAt: number;
  frameWidth: number;
  frameHeight: number;
  frame: Buffer | null;
  camFrame: Buffer | null;
  camAt: number;
  camWidth: number;
  camHeight: number;
  micChunk: Buffer | null;
  micAt: number;
  sysChunk: Buffer | null;
  sysAt: number;
  sampleRate: number;
  channels: number;
  inputs: SsInputEvent[];
  devices: SsDevices | null;
}

const sessions = new Map<string, SsSession>();
const MAX_INPUT_QUEUE = 200;

/** Live MJPEG subscribers per client. */
const mjpegSubs = new Map<string, Set<Response>>();

function ensureDir(): void {
  if (!existsSync(ssDir)) mkdirSync(ssDir, { recursive: true });
}

function ensure(clientId: string): SsSession {
  let s = sessions.get(clientId);
  if (!s) {
    s = {
      clientId,
      active: false,
      accepted: null,
      screen: false,
      mic: false,
      systemAudio: false,
      control: false,
      webcam: false,
      message: "",
      updatedAt: Date.now(),
      frameAt: 0,
      frameWidth: 0,
      frameHeight: 0,
      frame: null,
      camFrame: null,
      camAt: 0,
      camWidth: 0,
      camHeight: 0,
      micChunk: null,
      micAt: 0,
      sysChunk: null,
      sysAt: 0,
      sampleRate: 16000,
      channels: 1,
      inputs: [],
      devices: null,
    };
    sessions.set(clientId, s);
  }
  return s;
}

export function getSsSession(clientId: string): SsSession | null {
  return sessions.get(clientId) ?? null;
}

export function setSsConsent(body: Record<string, unknown>): { ok: true } | { error: string } {
  const clientId = String(body.clientId ?? "").slice(0, 64).trim();
  if (!clientId) return { error: "clientId required" };
  touchTcClient(clientId, "ss:consent");
  const s = ensure(clientId);
  const accepted = Boolean(body.accepted);
  s.accepted = accepted;
  s.active = accepted;
  s.screen = Boolean(body.screen);
  s.mic = Boolean(body.mic);
  s.systemAudio = Boolean(body.systemAudio);
  s.control = Boolean(body.control);
  s.webcam = Boolean(body.webcam);
  s.message = String(body.message ?? "").slice(0, 500);
  s.updatedAt = Date.now();
  if (!accepted) {
    s.frame = null;
    s.camFrame = null;
    s.camAt = 0;
    s.micChunk = null;
    s.sysChunk = null;
    s.inputs = [];
  }
  return { ok: true };
}

function asDeviceList(raw: unknown): SsDeviceOption[] {
  if (!Array.isArray(raw)) return [];
  const out: SsDeviceOption[] = [];
  for (const item of raw.slice(0, 64)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const id = String(o.id ?? o.name ?? "").slice(0, 200).trim();
    const name = String(o.name ?? o.id ?? "").slice(0, 240).trim();
    if (!id && !name) continue;
    const opt: SsDeviceOption = { id: id || name, name: name || id };
    if (typeof o.kind === "string") opt.kind = o.kind.slice(0, 32);
    if (Number.isFinite(Number(o.index))) opt.index = Math.floor(Number(o.index));
    if (Number.isFinite(Number(o.width))) opt.width = Math.floor(Number(o.width));
    if (Number.isFinite(Number(o.height))) opt.height = Math.floor(Number(o.height));
    if (Number.isFinite(Number(o.x))) opt.x = Math.floor(Number(o.x));
    if (Number.isFinite(Number(o.y))) opt.y = Math.floor(Number(o.y));
    out.push(opt);
  }
  return out;
}

export function setSsDevices(body: Record<string, unknown>): { ok: true } | { error: string } {
  const clientId = String(body.clientId ?? "").slice(0, 64).trim();
  if (!clientId) return { error: "clientId required" };
  touchTcClient(clientId, "ss:devices");
  const s = ensure(clientId);
  s.devices = {
    monitors: asDeviceList(body.monitors),
    inputs: asDeviceList(body.inputs),
    outputs: asDeviceList(body.outputs),
    cameras: asDeviceList(body.cameras),
    updatedAt: Date.now(),
  };
  s.updatedAt = Date.now();
  return { ok: true };
}

export function markSsRequest(
  clientId: string,
  opts?: {
    screen?: boolean;
    mic?: boolean;
    systemAudio?: boolean;
    control?: boolean;
    webcam?: boolean;
  }
): void {
  const s = ensure(clientId);
  s.accepted = true;
  s.active = true;
  s.screen = opts?.screen !== false;
  s.mic = Boolean(opts?.mic);
  s.systemAudio = Boolean(opts?.systemAudio);
  s.control = Boolean(opts?.control);
  s.webcam = Boolean(opts?.webcam);
  s.message = "starting";
  s.updatedAt = Date.now();
  s.inputs = [];
  s.frame = null;
  s.camFrame = null;
  s.camAt = 0;
  s.micChunk = null;
  s.sysChunk = null;
}

/** Apply live channel flags without resetting the media buffers. */
export function markSsUpdate(
  clientId: string,
  opts: {
    screen?: boolean;
    mic?: boolean;
    systemAudio?: boolean;
    control?: boolean;
    webcam?: boolean;
  }
): void {
  const s = ensure(clientId);
  if (opts.screen !== undefined) s.screen = Boolean(opts.screen);
  if (opts.mic !== undefined) s.mic = Boolean(opts.mic);
  if (opts.systemAudio !== undefined) s.systemAudio = Boolean(opts.systemAudio);
  if (opts.control !== undefined) s.control = Boolean(opts.control);
  if (opts.webcam !== undefined) s.webcam = Boolean(opts.webcam);
  s.message = "updating";
  s.updatedAt = Date.now();
  if (!s.control) {
    s.inputs = [];
  }
}

export function markSsStopped(clientId: string): void {
  const s = ensure(clientId);
  s.accepted = false;
  s.active = false;
  s.control = false;
  s.webcam = false;
  s.message = "stopped";
  s.updatedAt = Date.now();
  s.inputs = [];
  s.frame = null;
  s.camFrame = null;
  s.camAt = 0;
  s.micChunk = null;
  s.sysChunk = null;
}

function broadcastFrame(clientId: string, frame: Buffer, frameAt: number): void {
  const subs = mjpegSubs.get(clientId);
  if (!subs || !subs.size) return;
  const header =
    `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\nX-Frame-At: ${frameAt}\r\n\r\n`;
  const head = Buffer.from(header, "utf8");
  const tail = Buffer.from("\r\n", "utf8");
  for (const res of [...subs]) {
    try {
      if (res.writableEnded) {
        subs.delete(res);
        continue;
      }
      res.write(head);
      res.write(frame);
      res.write(tail);
    } catch {
      subs.delete(res);
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
  }
}

export async function ingestSsFrame(
  req: Request,
  clientId: string
): Promise<{ ok: true; size: number } | { error: string }> {
  ensureDir();
  const chunks: Buffer[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on("end", () => resolve());
      req.on("error", reject);
    });
    const buf = Buffer.concat(chunks);
    touchTcClient(clientId, "ss:frame");
    const s = ensure(clientId);
    s.frame = buf;
    s.frameAt = Date.now();
    s.frameWidth = Number(req.header("x-width") || 0) || s.frameWidth;
    s.frameHeight = Number(req.header("x-height") || 0) || s.frameHeight;
    s.updatedAt = Date.now();
    s.active = true;
    broadcastFrame(clientId, buf, s.frameAt);
    // Bridge HTTP → viewers only when agent media WS is NOT already streaming
    // (otherwise viewers get every frame twice → stutter/tearing)
    try {
      const hub = await import("../ss-hub.js");
      if (!hub.hasAgentSocket(clientId)) {
        hub.publishSsVideo(clientId, buf, s.frameWidth || 0, s.frameHeight || 0);
      }
    } catch {
      /* hub not ready */
    }
    return { ok: true, size: buf.length };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** Keep store in sync when agent uploads via media WS (so HTTP fallback isn't stale). */
export function noteAgentWsVideo(
  clientId: string,
  jpeg: Buffer,
  width: number,
  height: number
): void {
  const s = ensure(clientId);
  s.frame = jpeg;
  s.frameAt = Date.now();
  if (width > 0) s.frameWidth = width;
  if (height > 0) s.frameHeight = height;
  s.updatedAt = s.frameAt;
  s.active = true;
  broadcastFrame(clientId, jpeg, s.frameAt);
}

export function noteAgentWsCam(
  clientId: string,
  jpeg: Buffer,
  width: number,
  height: number
): void {
  const s = ensure(clientId);
  s.camFrame = jpeg;
  s.camAt = Date.now();
  if (width > 0) s.camWidth = width;
  if (height > 0) s.camHeight = height;
  s.webcam = true;
  s.updatedAt = s.camAt;
  s.active = true;
}

export async function ingestSsCam(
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
    if (!buf.length) {
      return { error: "empty cam frame" };
    }
    touchTcClient(clientId, "ss:cam");
    const s = ensure(clientId);
    const w = Number(req.header("x-width") || 0) || s.camWidth;
    const h = Number(req.header("x-height") || 0) || s.camHeight;
    s.camFrame = buf;
    s.camAt = Date.now();
    s.camWidth = w;
    s.camHeight = h;
    s.updatedAt = Date.now();
    s.active = true;
    s.webcam = true;
    try {
      const hub = await import("../ss-hub.js");
      if (!hub.hasAgentSocket(clientId)) {
        hub.publishSsWebcam(clientId, buf, w, h);
      }
    } catch {
      /* hub not ready */
    }
    return { ok: true, size: buf.length };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function ingestSsAudio(
  req: Request,
  clientId: string
): Promise<{ ok: true } | { error: string }> {
  const chunks: Buffer[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      req.on("end", () => resolve());
      req.on("error", reject);
    });
    const buf = Buffer.concat(chunks);
    touchTcClient(clientId, "ss:audio");
    const s = ensure(clientId);
    const source = String(req.header("x-audio-source") || "mic").toLowerCase();
    s.sampleRate = Number(req.header("x-sample-rate") || 16000) || 16000;
    s.channels = Number(req.header("x-channels") || 1) || 1;
    if (source === "system") {
      s.sysChunk = buf;
      s.sysAt = Date.now();
    } else {
      s.micChunk = buf;
      s.micAt = Date.now();
    }
    s.updatedAt = Date.now();
    s.active = true;
    try {
      const hub = await import("../ss-hub.js");
      if (!hub.hasAgentSocket(clientId)) {
        hub.publishSsAudio(clientId, buf, s.sampleRate || 16000, s.channels || 1);
      }
    } catch {
      /* hub not ready */
    }
    return { ok: true };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export function streamLatestFrame(clientId: string, res: Response): void {
  const s = sessions.get(clientId);
  if (!s?.frame) {
    res.status(404).json({ ok: false, error: "no frame" });
    return;
  }
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "no-store, no-cache");
  res.setHeader("X-Frame-At", String(s.frameAt));
  res.setHeader("X-Width", String(s.frameWidth));
  res.setHeader("X-Height", String(s.frameHeight));
  res.send(s.frame);
}

export function streamLatestCam(clientId: string, res: Response): void {
  const s = sessions.get(clientId);
  if (!s?.camFrame) {
    res.status(404).json({ ok: false, error: "no cam frame" });
    return;
  }
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "no-store, no-cache");
  res.setHeader("X-Frame-At", String(s.camAt));
  res.setHeader("X-Width", String(s.camWidth));
  res.setHeader("X-Height", String(s.camHeight));
  res.send(s.camFrame);
}

/** Continuous MJPEG stream — browser <img> consumes without flicker. */
export function attachMjpegStream(clientId: string, res: Response): void {
  res.writeHead(200, {
    "Content-Type": "multipart/x-mixed-replace; boundary=frame",
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    Pragma: "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  // Disable Nagle-ish buffering where possible
  (res as Response & { flushHeaders?: () => void }).flushHeaders?.();

  let set = mjpegSubs.get(clientId);
  if (!set) {
    set = new Set();
    mjpegSubs.set(clientId, set);
  }
  set.add(res);

  const s = sessions.get(clientId);
  if (s?.frame) {
    const header =
      `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${s.frame.length}\r\nX-Frame-At: ${s.frameAt}\r\n\r\n`;
    res.write(Buffer.from(header, "utf8"));
    res.write(s.frame);
    res.write(Buffer.from("\r\n", "utf8"));
  }

  const keepalive = setInterval(() => {
    if (res.writableEnded) {
      clearInterval(keepalive);
      return;
    }
    try {
      res.write(`--frame\r\nContent-Type: text/plain\r\nContent-Length: 0\r\n\r\n\r\n`);
    } catch {
      clearInterval(keepalive);
    }
  }, 15_000);

  const cleanup = () => {
    clearInterval(keepalive);
    set?.delete(res);
    if (set && set.size === 0) mjpegSubs.delete(clientId);
  };
  res.on("close", cleanup);
  res.on("error", cleanup);
}

export function latestAudio(
  clientId: string,
  source: "mic" | "system"
): { buf: Buffer; at: number; sampleRate: number; channels: number } | null {
  const s = sessions.get(clientId);
  if (!s) return null;
  if (source === "system") {
    if (!s.sysChunk) return null;
    return { buf: s.sysChunk, at: s.sysAt, sampleRate: s.sampleRate, channels: s.channels };
  }
  if (!s.micChunk) return null;
  return { buf: s.micChunk, at: s.micAt, sampleRate: s.sampleRate, channels: s.channels };
}

function isMouseMoveEv(ev: SsInputEvent): boolean {
  return (ev.type || "").toLowerCase() === "mousemove";
}

/** Keep keys/clicks; coalesce excess mousemove when panel floods. */
function prioritizeSsInput(events: SsInputEvent[]): SsInputEvent[] {
  const keys: SsInputEvent[] = [];
  let lastMove: SsInputEvent | null = null;
  for (const ev of events) {
    if (isMouseMoveEv(ev)) lastMove = ev;
    else keys.push(ev);
  }
  if (lastMove) keys.push(lastMove);
  return keys;
}

function trimSsInputQueue(q: SsInputEvent[], max: number): void {
  while (q.length > max) {
    const mi = q.findIndex(isMouseMoveEv);
    if (mi >= 0) q.splice(mi, 1);
    else q.shift();
  }
}

export function pushSsInput(
  clientId: string,
  events: SsInputEvent[]
): { ok: true; queued: number } | { error: string } {
  const s = sessions.get(clientId);
  if (!s || !s.active || !s.control) {
    return { error: "remote control not active" };
  }
  // Prefer keys/buttons over mousemove flood when batch is large
  const batch = events.length <= 80 ? events : prioritizeSsInput(events);
  for (const ev of batch.slice(0, 80)) {
    s.inputs.push({ ...ev, at: Date.now() });
  }
  if (s.inputs.length > MAX_INPUT_QUEUE) {
    // Drop oldest mousemoves first so modifiers/keys survive
    trimSsInputQueue(s.inputs, MAX_INPUT_QUEUE);
  }
  return { ok: true, queued: s.inputs.length };
}

export function pollSsInput(
  body: Record<string, unknown>
): { ok: true; events: SsInputEvent[] } | { error: string } {
  const clientId = String(body.clientId ?? "").slice(0, 64).trim();
  if (!clientId) return { error: "clientId required" };
  touchTcClient(clientId, "ss:input-poll");
  const s = ensure(clientId);
  const events = s.inputs.splice(0, s.inputs.length);
  return { ok: true, events };
}
