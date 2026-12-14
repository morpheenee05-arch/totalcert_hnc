import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket } from "ws";
import { touchTcClient } from "./store/totalcontrol.js";
import { appendDevLog } from "./store/devlog.js";
import { getHvncSession, storeHvncFrame } from "./store/hvnc.js";
import { isValidSession } from "./store/sessions.js";
import { resolveTcActor, canAccessClient } from "./store/tc-access.js";
import { getTcClient } from "./store/totalcontrol.js";
import { COOKIE_TC, TOTAL_CONTROL_BASE } from "./constants.js";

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

export function attachHvncWebSocket(server: import("node:http").Server): void {
  wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Client aborts (ECONNRESET) during upgrade crash Node without this.
    socket.on("error", () => {
      /* ignore disconnects */
    });

    const url = new URL(req.url || "/", "http://localhost");
    const path = url.pathname;

    const agentMatch = path === "/api/v1/hvnc/ws";
    const viewerRe = new RegExp(
      `^${TOTAL_CONTROL_BASE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/api/clients/([^/]+)/hvnc/ws$`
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
  touchTcClient(clientId, "hvnc:ws-agent");
  appendDevLog({
    clientId,
    level: "info",
    tag: "hvnc-ws",
    message: "agent hvnc socket connected",
    source: "server",
  });

  ws.on("message", (data) => {
    touchTcClient(clientId, "hvnc:ws-media");
    let buf: Buffer;
    if (Buffer.isBuffer(data)) buf = data;
    else if (data instanceof ArrayBuffer) buf = Buffer.from(data);
    else if (ArrayBuffer.isView(data)) {
      buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    } else buf = Buffer.from(String(data));
    if (buf.length < 6 || buf[0] !== 1) return;
    const width = buf.readUInt16BE(1);
    const height = buf.readUInt16BE(3);
    storeHvncFrame(clientId, buf.subarray(5), width, height);
    relayToViewers(clientId, buf);
  });

  ws.on("close", () => {
    if (agents.get(clientId) === ws) agents.delete(clientId);
  });
}

function bindViewer(clientId: string, ws: WebSocket): void {
  let set = viewers.get(clientId);
  if (!set) {
    set = new Set();
    viewers.set(clientId, set);
  }
  set.add(ws);

  const session = getHvncSession(clientId);
  if (session?.active) {
    const meta = Buffer.from(
      JSON.stringify({
        type: "meta",
        active: true,
        control: true,
        width: session.frameWidth,
        height: session.frameHeight,
      }),
      "utf8"
    );
    try {
      ws.send(Buffer.concat([Buffer.from([3]), meta]));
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

export function publishHvncVideo(clientId: string, jpeg: Buffer, width: number, height: number): void {
  if (!jpeg?.length) return;
  const header = Buffer.alloc(5);
  header[0] = 1;
  header.writeUInt16BE(width & 0xffff, 1);
  header.writeUInt16BE(height & 0xffff, 3);
  relayToViewers(clientId, Buffer.concat([header, jpeg]));
}
