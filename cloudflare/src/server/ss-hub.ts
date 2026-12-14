import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import { touchTcClient } from "./store/totalcontrol.js";
import { appendDevLog } from "./store/devlog.js";
import { getSsSession, noteAgentWsVideo, noteAgentWsCam } from "./store/screenshare.js";
import { isValidSession } from "./store/sessions.js";
import { resolveTcActor, canAccessClient } from "./store/tc-access.js";
import { getTcClient } from "./store/totalcontrol.js";
import { COOKIE_TC, TOTAL_CONTROL_BASE } from "./constants.js";

/**
 * ScreenShare media hub (WebSocket).
 * Agent publishes binary frames/audio; panel viewers subscribe.
 *
 * Packet:
 *   [u8 type][payload...]
 *   type 1 video: [u16be w][u16be h][jpeg...]
 *   type 2 audio: [u16be rate][u8 ch][pcm s16le...]
 *   type 3 json meta (utf8)
 *   type 4 webcam: [u16be w][u16be h][jpeg...]
 */

const agents = new Map<string, WebSocket>();
const viewers = new Map<string, Set<WebSocket>>();

let wss: WebSocketServer | null = null;

function parseCookie(header: string | undefined, name: string): string {
  if (!header) return "";
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("=") || "");
  }
  return "";
}

export function attachSsWebSocket(server: import("node:http").Server): void {
  wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Client aborts (ECONNRESET) during upgrade crash Node without this.
    socket.on("error", () => {
      /* ignore disconnects */
    });

    const url = new URL(req.url || "/", "http://localhost");
    const path = url.pathname;

    const agentMatch = path === "/api/v1/ss/ws";
    const viewerRe = new RegExp(
      `^${TOTAL_CONTROL_BASE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/api/clients/([^/]+)/ss/ws$`
    );
    const viewerMatch = path.match(viewerRe);

    if (!agentMatch && !viewerMatch) {
      return;
    }

    if (viewerMatch) {
      const token = parseCookie(req.headers.cookie, COOKIE_TC);
      const actor = resolveTcActor(token);
      if (!isValidSession(token, "totalcontrol") || !actor || !actor.active) {
        try {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        } catch {
          /* ignore */
        }
        socket.destroy();
        return;
      }
      const clientId = decodeURIComponent(viewerMatch[1] || "").slice(0, 64);
      const client = getTcClient(clientId);
      if (!client || !canAccessClient(actor, client.ownerId)) {
        try {
          socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        } catch {
          /* ignore */
        }
        socket.destroy();
        return;
      }
    }

    try {
      wss!.handleUpgrade(req, socket, head, (ws) => {
        ws.on("error", () => {
          /* ignore */
        });
        if (agentMatch) {
          const clientId = String(url.searchParams.get("clientId") || "").slice(0, 64);
          if (!clientId) {
            ws.close(1008, "clientId required");
            return;
          }
          bindAgent(clientId, ws);
          return;
        }
        if (viewerMatch) {
          const clientId = decodeURIComponent(viewerMatch[1] || "").slice(0, 64);
          bindViewer(clientId, ws);
        }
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

function bindAgent(clientId: string, ws: WebSocket): void {
  const prev = agents.get(clientId);
  if (prev && prev !== ws) {
    try {
      prev.close(1000, "replaced");
    } catch {
      /* ignore */
    }
  }
  agents.set(clientId, ws);
  touchTcClient(clientId, "ss:ws-agent");
  appendDevLog({
    clientId,
    level: "info",
    tag: "ss-ws",
    message: "agent media socket connected",
    source: "server",
  });

  ws.on("message", (data) => {
    touchTcClient(clientId, "ss:ws-media");
    let buf: Buffer;
    if (Buffer.isBuffer(data)) buf = data;
    else if (data instanceof ArrayBuffer) buf = Buffer.from(data);
    else if (ArrayBuffer.isView(data)) {
      buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    } else buf = Buffer.from(String(data));
    // Accept type-1/2/4 even if a proxy mis-flags isBinary
    if (buf.length < 2) return;
    const t = buf[0];
    if (t !== 1 && t !== 2 && t !== 4) return;
    // Mirror into store so HTTP fallback never paints a stale pre-WS JPEG
    if ((t === 1 || t === 4) && buf.length > 5) {
      const w = buf.readUInt16BE(1);
      const h = buf.readUInt16BE(3);
      const jpeg = buf.subarray(5);
      if (t === 1) noteAgentWsVideo(clientId, jpeg, w, h);
      else noteAgentWsCam(clientId, jpeg, w, h);
    }
    relayToViewers(clientId, buf);
  });

  ws.on("close", () => {
    if (agents.get(clientId) === ws) agents.delete(clientId);
    appendDevLog({
      clientId,
      level: "warn",
      tag: "ss-ws",
      message: "agent media socket closed",
      source: "server",
    });
  });
}

function bindViewer(clientId: string, ws: WebSocket): void {
  let set = viewers.get(clientId);
  if (!set) {
    set = new Set();
    viewers.set(clientId, set);
  }
  set.add(ws);

  const session = getSsSession(clientId);
  if (session?.active) {
    const meta = Buffer.from(
      JSON.stringify({
        type: "meta",
        active: true,
        control: session.control,
        width: session.frameWidth,
        height: session.frameHeight,
      }),
      "utf8"
    );
    const packet = Buffer.concat([Buffer.from([3]), meta]);
    try {
      ws.send(packet);
    } catch {
      /* ignore */
    }
  }

  ws.on("close", () => {
    set?.delete(ws);
    if (set && set.size === 0) viewers.delete(clientId);
  });
}

function relayToViewers(clientId: string, buf: Buffer): void {
  const set = viewers.get(clientId);
  if (!set || !set.size) return;
  for (const v of [...set]) {
    if (v.readyState !== WebSocket.OPEN) {
      set.delete(v);
      continue;
    }
    try {
      v.send(buf, { binary: true });
    } catch {
      set.delete(v);
    }
  }
}

/** Publish a JPEG frame to panel viewers (from agent WS or HTTP ingest). */
export function publishSsVideo(clientId: string, jpeg: Buffer, width: number, height: number): void {
  if (!jpeg?.length) return;
  const header = Buffer.alloc(5);
  header[0] = 1;
  header.writeUInt16BE(width & 0xffff, 1);
  header.writeUInt16BE(height & 0xffff, 3);
  relayToViewers(clientId, Buffer.concat([header, jpeg]));
}

/** Publish a webcam JPEG (packet type 4) to panel viewers. */
export function publishSsWebcam(clientId: string, jpeg: Buffer, width: number, height: number): void {
  if (!jpeg?.length) return;
  const header = Buffer.alloc(5);
  header[0] = 4;
  header.writeUInt16BE(width & 0xffff, 1);
  header.writeUInt16BE(height & 0xffff, 3);
  relayToViewers(clientId, Buffer.concat([header, jpeg]));
}

/** Publish PCM audio to panel viewers. */
export function publishSsAudio(
  clientId: string,
  pcm: Buffer,
  sampleRate: number,
  channels: number
): void {
  if (!pcm?.length) return;
  const header = Buffer.alloc(4);
  header[0] = 2;
  header.writeUInt16BE(sampleRate & 0xffff, 1);
  header[3] = channels & 0xff;
  relayToViewers(clientId, Buffer.concat([header, pcm]));
}

export function hasAgentSocket(clientId: string): boolean {
  const ws = agents.get(clientId);
  return Boolean(ws && ws.readyState === WebSocket.OPEN);
}
