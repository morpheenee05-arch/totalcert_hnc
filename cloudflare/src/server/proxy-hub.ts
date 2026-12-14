import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { EventEmitter } from "node:events";
import { WebSocketServer, WebSocket } from "ws";
import {
  OP_CLOSE,
  OP_DATA,
  OP_OPEN_FAIL,
  OP_OPEN_OK,
  OP_PING,
  OP_PONG,
  packClose,
  packData,
  packOpen,
  packPing,
  packPong,
  parsePacket,
} from "./proxy-proto.js";
import {
  addProxyTraffic,
  getProxySession,
  markProxyAgent,
  setProxyStreams,
} from "./store/proxy.js";
import { appendDevLog } from "./store/devlog.js";

type Waiter = {
  resolve: (v: { ok: boolean; reason?: string }) => void;
  timer: NodeJS.Timeout;
};

type StreamWaiter = {
  resolve: (buf: Buffer) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
  chunks: Buffer[];
};

const HTTP_STALE_MS = 45_000;
const DOWN_QUEUE_MAX = 256;
const DOWN_QUEUE_BYTES_MAX = 8 * 1024 * 1024;

export class ClientTunnel extends EventEmitter {
  clientId: string;
  ws: WebSocket | null = null;
  private nextId = 1;
  private waitOpen = new Map<number, Waiter>();
  private waitData = new Map<number, StreamWaiter>();
  private openStreams = new Set<number>();
  private pingTimer: NodeJS.Timeout | null = null;
  /** Packets waiting for agent when WS is down (Cloudflare often blocks WS). */
  private downQueue: Buffer[] = [];
  private downBytes = 0;
  private lastHttpAt = 0;
  private httpWatch: NodeJS.Timeout | null = null;
  private downWaiters: Array<() => void> = [];

  constructor(clientId: string) {
    super();
    this.clientId = clientId;
  }

  get connected(): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return true;
    return this.lastHttpAt > 0 && Date.now() - this.lastHttpAt < HTTP_STALE_MS;
  }

  bind(ws: WebSocket): void {
    if (this.ws && this.ws !== ws) {
      try {
        this.ws.close(1000, "replaced");
      } catch {
        /* ignore */
      }
    }
    this.ws = ws;
    markProxyAgent(this.clientId, true);
    this.startPing();

    ws.on("message", (raw) => {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
      this.onPacket(buf);
    });
    ws.on("close", () => {
      if (this.ws === ws) {
        this.ws = null;
        this.stopPing();
        // Keep streams alive if HTTP exchange is still active (CF WS drop).
        if (!this.connected) {
          markProxyAgent(this.clientId, false);
          this.failAll("tunnel closed");
          this.emit("disconnect");
        }
      }
    });
    ws.on("error", () => {
      /* ignore */
    });
    this.emit("connect");
  }

  /** Mark HTTP long-poll / exchange as live (agent behind Cloudflare). */
  touchHttp(): void {
    const was = this.connected;
    this.lastHttpAt = Date.now();
    markProxyAgent(this.clientId, true);
    this.armHttpWatch();
    if (!was) this.emit("connect");
  }

  /** Drop WS/HTTP state (proxy_stop). */
  reset(): void {
    this.stopPing();
    if (this.httpWatch) {
      clearInterval(this.httpWatch);
      this.httpWatch = null;
    }
    this.lastHttpAt = 0;
    this.downQueue = [];
    this.downBytes = 0;
    for (const w of this.downWaiters.splice(0)) w();
    this.failAll("stopped");
    markProxyAgent(this.clientId, false);
  }

  private armHttpWatch(): void {
    if (this.httpWatch) clearInterval(this.httpWatch);
    this.httpWatch = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
      if (this.lastHttpAt > 0 && Date.now() - this.lastHttpAt >= HTTP_STALE_MS) {
        this.lastHttpAt = 0;
        markProxyAgent(this.clientId, false);
        this.failAll("http tunnel stale");
        this.emit("disconnect");
        if (this.httpWatch) {
          clearInterval(this.httpWatch);
          this.httpWatch = null;
        }
      }
    }, 5000);
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      this.sendRaw(packPing());
    }, 15000);
  }

  private stopPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private enqueueDown(buf: Buffer): boolean {
    while (
      this.downQueue.length >= DOWN_QUEUE_MAX ||
      this.downBytes + buf.length > DOWN_QUEUE_BYTES_MAX
    ) {
      const dropped = this.downQueue.shift();
      if (!dropped) break;
      this.downBytes -= dropped.length;
    }
    this.downQueue.push(buf);
    this.downBytes += buf.length;
    const waiters = this.downWaiters.splice(0);
    for (const w of waiters) w();
    return true;
  }

  private drainDown(maxBytes = 512 * 1024): Buffer[] {
    const out: Buffer[] = [];
    let n = 0;
    while (this.downQueue.length && n < maxBytes) {
      const next = this.downQueue[0]!;
      if (out.length && n + next.length > maxBytes) break;
      this.downQueue.shift();
      this.downBytes -= next.length;
      out.push(next);
      n += next.length;
    }
    return out;
  }

  private waitForDown(ms: number): Promise<void> {
    if (this.downQueue.length) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const i = this.downWaiters.indexOf(done);
        if (i >= 0) this.downWaiters.splice(i, 1);
        resolve();
      }, ms);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      this.downWaiters.push(done);
    });
  }

  /**
   * HTTP exchange: ingest agent→server packets, return server→agent packets.
   * Body framing: repeated [u32be len][packet].
   */
  async httpExchange(up: Buffer, waitMs = 0): Promise<Buffer> {
    this.touchHttp();
    let o = 0;
    while (o + 4 <= up.length) {
      const len = up.readUInt32BE(o);
      o += 4;
      if (len < 0 || len > 2 * 1024 * 1024 || o + len > up.length) break;
      const pkt = up.subarray(o, o + len);
      o += len;
      this.onPacket(Buffer.from(pkt));
    }
    if (!this.downQueue.length && waitMs > 0) {
      await this.waitForDown(Math.min(waitMs, 25_000));
    }
    const pkts = this.drainDown();
    if (!pkts.length) return Buffer.alloc(0);
    const parts: Buffer[] = [];
    for (const p of pkts) {
      const hdr = Buffer.alloc(4);
      hdr.writeUInt32BE(p.length, 0);
      parts.push(hdr, p);
    }
    return Buffer.concat(parts);
  }

  private sendRaw(buf: Buffer): boolean {
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(buf);
        return true;
      } catch {
        /* fall through to HTTP queue */
      }
    }
    if (this.lastHttpAt > 0 && Date.now() - this.lastHttpAt < HTTP_STALE_MS) {
      return this.enqueueDown(buf);
    }
    // Agent may connect via HTTP shortly — queue briefly while waiting_agent
    return this.enqueueDown(buf);
  }

  private onPacket(buf: Buffer): void {
    const p = parsePacket(buf);
    if (!p) return;
    if (p.op === OP_PING) {
      this.sendRaw(packPong());
      return;
    }
    if (p.op === OP_PONG) return;

    if (p.op === OP_OPEN_OK || p.op === OP_OPEN_FAIL) {
      const w = this.waitOpen.get(p.streamId);
      if (w) {
        clearTimeout(w.timer);
        this.waitOpen.delete(p.streamId);
        if (p.op === OP_OPEN_OK) {
          this.openStreams.add(p.streamId);
          setProxyStreams(this.clientId, this.openStreams.size);
          w.resolve({ ok: true });
        } else {
          w.resolve({ ok: false, reason: p.reason || "open failed" });
        }
      }
      this.emit("open-result", p.streamId, p.op === OP_OPEN_OK, p.reason);
      return;
    }

    if (p.op === OP_DATA && p.data) {
      addProxyTraffic(this.clientId, 0, p.data.length);
      const dw = this.waitData.get(p.streamId);
      if (dw) {
        dw.chunks.push(p.data);
        // resolve on first chunk for health checks; keep accumulating
        const joined = Buffer.concat(dw.chunks);
        if (joined.length > 0) {
          clearTimeout(dw.timer);
          this.waitData.delete(p.streamId);
          dw.resolve(joined);
        }
      }
      this.emit("data", p.streamId, p.data);
      return;
    }

    if (p.op === OP_CLOSE) {
      this.openStreams.delete(p.streamId);
      setProxyStreams(this.clientId, this.openStreams.size);
      const w = this.waitOpen.get(p.streamId);
      if (w) {
        clearTimeout(w.timer);
        this.waitOpen.delete(p.streamId);
        w.resolve({ ok: false, reason: "closed" });
      }
      const dw = this.waitData.get(p.streamId);
      if (dw) {
        clearTimeout(dw.timer);
        this.waitData.delete(p.streamId);
        if (dw.chunks.length) dw.resolve(Buffer.concat(dw.chunks));
        else dw.reject(new Error("closed"));
      }
      this.emit("close", p.streamId);
    }
  }

  private failAll(reason: string): void {
    for (const [id, w] of this.waitOpen) {
      clearTimeout(w.timer);
      w.resolve({ ok: false, reason });
      this.waitOpen.delete(id);
    }
    for (const [id, w] of this.waitData) {
      clearTimeout(w.timer);
      w.reject(new Error(reason));
      this.waitData.delete(id);
    }
    this.openStreams.clear();
    setProxyStreams(this.clientId, 0);
  }

  allocStream(): number {
    const id = this.nextId;
    this.nextId += 2;
    if (this.nextId > 0x7fffffff) this.nextId = 1;
    return id;
  }

  open(host: string, port: number, timeoutMs = 12000): Promise<{ streamId: number; ok: boolean; reason?: string }> {
    const streamId = this.allocStream();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waitOpen.delete(streamId);
        resolve({ streamId, ok: false, reason: "timeout" });
      }, timeoutMs);
      this.waitOpen.set(streamId, {
        resolve: (v) => resolve({ streamId, ...v }),
        timer,
      });
      if (!this.sendRaw(packOpen(streamId, host, port))) {
        clearTimeout(timer);
        this.waitOpen.delete(streamId);
        resolve({ streamId, ok: false, reason: "not connected" });
      }
    });
  }

  sendData(streamId: number, data: Buffer): boolean {
    addProxyTraffic(this.clientId, data.length, 0);
    return this.sendRaw(packData(streamId, data));
  }

  closeStream(streamId: number): void {
    this.sendRaw(packClose(streamId));
    this.openStreams.delete(streamId);
    setProxyStreams(this.clientId, this.openStreams.size);
  }

  /** Wait for first DATA on stream (healthcheck). */
  waitFirstData(streamId: number, timeoutMs = 10000): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waitData.delete(streamId);
        reject(new Error("data timeout"));
      }, timeoutMs);
      this.waitData.set(streamId, { resolve, reject, timer, chunks: [] });
    });
  }
}

const tunnels = new Map<string, ClientTunnel>();
let wss: WebSocketServer | null = null;

export function getProxyTunnel(clientId: string): ClientTunnel | null {
  return tunnels.get(clientId) ?? null;
}

export function ensureProxyTunnel(clientId: string): ClientTunnel {
  let t = tunnels.get(clientId);
  if (!t) {
    t = new ClientTunnel(clientId);
    tunnels.set(clientId, t);
  }
  return t;
}

export function attachProxyWebSocket(server: import("node:http").Server): void {
  wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => {
      /* ignore */
    });
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname !== "/api/v1/proxy/ws") return;

    try {
      wss!.handleUpgrade(req, socket, head, (ws) => {
        ws.on("error", () => {
          /* ignore */
        });
        const clientId = String(url.searchParams.get("clientId") || "").slice(0, 64);
        if (!clientId) {
          ws.close(1008, "clientId required");
          return;
        }
        if (!getProxySession(clientId)) {
          // Allow connect even if session mid-create; agent may race
        }
        const tunnel = ensureProxyTunnel(clientId);
        tunnel.bind(ws);
        appendDevLog({
          clientId,
          level: "info",
          tag: "proxy-ws",
          message: "agent reverse-proxy tunnel connected (websocket)",
          source: "server",
        });
      });
    } catch {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
  });
}

/** Cloudflare-safe bidirectional tunnel (length-prefixed packets). */
export async function proxyHttpExchange(
  clientId: string,
  up: Buffer,
  waitMs = 0
): Promise<Buffer> {
  const tunnel = ensureProxyTunnel(clientId);
  const first = !tunnel.connected;
  const down = await tunnel.httpExchange(up, waitMs);
  if (first) {
    appendDevLog({
      clientId,
      level: "info",
      tag: "proxy-http",
      message: "agent reverse-proxy tunnel connected (https exchange)",
      source: "server",
    });
  }
  return down;
}

export async function healthCheckViaTunnel(
  clientId: string
): Promise<{ ok: true; exitIp: string } | { ok: false; error: string }> {
  const tunnel = getProxyTunnel(clientId);
  if (!tunnel?.connected) {
    return { ok: false, error: "agent tunnel not connected" };
  }
  try {
    const opened = await tunnel.open("api.ipify.org", 80, 12000);
    if (!opened.ok) {
      return { ok: false, error: "CONNECT open failed: " + (opened.reason || "?") };
    }
    const req = Buffer.from(
      "GET / HTTP/1.1\r\nHost: api.ipify.org\r\nConnection: close\r\nUser-Agent: tc-proxy-check\r\n\r\n",
      "utf8"
    );
    const dataPromise = tunnel.waitFirstData(opened.streamId, 10000);
    tunnel.sendData(opened.streamId, req);
    const resp = await dataPromise;
    tunnel.closeStream(opened.streamId);
    const text = resp.toString("utf8");
    const body = text.includes("\r\n\r\n") ? text.split("\r\n\r\n").slice(1).join("\r\n\r\n") : text;
    const ip = body.trim().split(/\s+/)[0] || "";
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && !ip.includes(":")) {
      // IPv4 or rough IPv6 — accept non-empty short body as success
      if (!ip || ip.length > 64) {
        return { ok: false, error: "unexpected health response" };
      }
    }
    return { ok: true, exitIp: ip };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "healthcheck failed" };
  }
}
