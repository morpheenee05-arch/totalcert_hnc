import http from "node:http";
import type { Socket } from "node:net";
import { getProxyTunnel } from "./proxy-hub.js";
import { findProxySessionByAuth, getProxySession, type ProxySession } from "./store/proxy.js";
import { config } from "./config.js";

/**
 * Shared forward proxy (HTTP CONNECT + absolute-form HTTP).
 * Uses Node's http.Server 'connect' event — required for Python/urllib CONNECT.
 *
 * Bind: PROXY_BIND_HOST (default 0.0.0.0)
 * Port: PROXY_PUBLIC_PORT (default 18765 — avoid nginx stealing 8080)
 * Advertise IP via PROXY_ADVERTISE_HOST (not a Cloudflare domain).
 */

let sharedServer: http.Server | null = null;
let sharedPort = 0;

function parseBasicAuth(header: string | string[] | undefined): { user: string; pass: string } | null {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw || !raw.toLowerCase().startsWith("basic ")) return null;
  try {
    const decoded = Buffer.from(raw.slice(6).trim(), "base64").toString("utf8");
    const i = decoded.indexOf(":");
    if (i < 0) return null;
    return { user: decoded.slice(0, i), pass: decoded.slice(i + 1) };
  } catch {
    return null;
  }
}

function send407(socket: Socket): void {
  socket.write(
    "HTTP/1.1 407 Proxy Authentication Required\r\n" +
      "X-TC-Proxy: 1\r\n" +
      'Proxy-Authenticate: Basic realm="TotalControl"\r\n' +
      "Connection: close\r\n" +
      "Content-Length: 0\r\n\r\n"
  );
  socket.end();
}

function sendText(socket: Socket, code: number, reason: string): void {
  const body = reason;
  socket.write(
    `HTTP/1.1 ${code} ${reason}\r\n` +
      "X-TC-Proxy: 1\r\n" +
      "Connection: close\r\n" +
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n` +
      body
  );
  socket.end();
}

function parseHostPort(target: string): { host: string; port: number } | null {
  const t = (target || "").trim();
  if (!t) return null;
  if (t.startsWith("[")) {
    const end = t.indexOf("]");
    if (end < 0) return null;
    const host = t.slice(1, end);
    const port = Number(t.slice(end + 2));
    if (!host || !port) return null;
    return { host, port };
  }
  const colon = t.lastIndexOf(":");
  if (colon <= 0) return null;
  const host = t.slice(0, colon);
  const port = Number(t.slice(colon + 1));
  if (!host || !port) return null;
  return { host, port };
}

function pipeTunnel(clientId: string, socket: Socket, host: string, port: number, head: Buffer): void {
  const tunnel = getProxyTunnel(clientId);
  const session = getProxySession(clientId);
  if (!tunnel?.connected || !session) {
    sendText(socket, 502, "Bad Gateway");
    return;
  }
  if (session.status !== "ready" && session.status !== "checking") {
    sendText(socket, 503, "Service Unavailable");
    return;
  }

  let streamId = 0;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (streamId) tunnel.closeStream(streamId);
    try {
      socket.end();
    } catch {
      /* ignore */
    }
  };

  const onTunnelData = (sid: number, data: Buffer) => {
    if (sid !== streamId || closed) return;
    try {
      socket.write(data);
    } catch {
      cleanup();
    }
  };
  const onTunnelClose = (sid: number) => {
    if (sid === streamId) cleanup();
  };

  tunnel.on("data", onTunnelData);
  tunnel.on("close", onTunnelClose);
  socket.on("error", cleanup);
  socket.on("end", cleanup);
  socket.on("close", () => {
    tunnel.off("data", onTunnelData);
    tunnel.off("close", onTunnelClose);
    cleanup();
  });

  void tunnel.open(host, port, 20000).then((r) => {
    if (closed) return;
    streamId = r.streamId;
    if (!r.ok) {
      sendText(socket, 502, "Bad Gateway");
      cleanup();
      return;
    }
    socket.write("HTTP/1.1 200 Connection Established\r\nX-TC-Proxy: 1\r\n\r\n");
    if (head.length) tunnel.sendData(streamId, head);
    socket.on("data", (chunk: Buffer) => {
      if (!closed) tunnel.sendData(streamId, chunk);
    });
  });
}

function onConnect(req: http.IncomingMessage, socket: Socket, head: Buffer): void {
  socket.on("error", () => {
    /* ignore */
  });

  const auth = parseBasicAuth(req.headers["proxy-authorization"]);
  if (!auth) {
    send407(socket);
    return;
  }
  const session = findProxySessionByAuth(auth.user, auth.pass);
  if (!session) {
    send407(socket);
    return;
  }

  // req.url for CONNECT is "host:port"
  const target = parseHostPort(req.url || "");
  if (!target) {
    console.warn("[proxy] bad CONNECT url:", req.url);
    sendText(socket, 400, "Bad Request");
    return;
  }

  console.log(
    `[proxy] CONNECT ${target.host}:${target.port} client=${session.clientId.slice(0, 8)}…`
  );
  pipeTunnel(session.clientId, socket, target.host, target.port, head);
}

function onRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
  const auth = parseBasicAuth(req.headers["proxy-authorization"]);
  if (!auth) {
    res.writeHead(407, {
      "X-TC-Proxy": "1",
      "Proxy-Authenticate": 'Basic realm="TotalControl"',
      Connection: "close",
    });
    res.end();
    return;
  }
  const session = findProxySessionByAuth(auth.user, auth.pass);
  if (!session) {
    res.writeHead(407, {
      "X-TC-Proxy": "1",
      "Proxy-Authenticate": 'Basic realm="TotalControl"',
      Connection: "close",
    });
    res.end();
    return;
  }

  // Absolute-form: GET http://host/path
  const urlRaw = req.url || "";
  let host = "";
  let port = 80;
  let path = "/";
  try {
    if (/^https?:\/\//i.test(urlRaw)) {
      const u = new URL(urlRaw);
      host = u.hostname;
      port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
      path = u.pathname + u.search;
    } else {
      res.writeHead(400, { "X-TC-Proxy": "1", Connection: "close" });
      res.end("Use CONNECT for HTTPS or absolute-form URL for HTTP");
      return;
    }
  } catch {
    res.writeHead(400, { "X-TC-Proxy": "1", Connection: "close" });
    res.end("Bad Request");
    return;
  }

  const tunnel = getProxyTunnel(session.clientId);
  if (!tunnel?.connected || (session.status !== "ready" && session.status !== "checking")) {
    res.writeHead(502, { "X-TC-Proxy": "1", Connection: "close" });
    res.end("Bad Gateway");
    return;
  }

  const socket = res.socket;
  if (!socket) {
    res.end();
    return;
  }

  // Hijack: we will write raw HTTP response through tunnel ourselves
  res.writeHead = () => res as http.ServerResponse;
  void tunnel.open(host, port, 20000).then((r) => {
    if (!r.ok) {
      try {
        socket.write("HTTP/1.1 502 Bad Gateway\r\nX-TC-Proxy: 1\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        socket.end();
      } catch {
        /* ignore */
      }
      return;
    }
    const streamId = r.streamId;
    const hdrs: string[] = [];
    for (const [k, v] of Object.entries(req.headers)) {
      if (!v) continue;
      if (/^proxy-/i.test(k) || k.toLowerCase() === "connection") continue;
      const val = Array.isArray(v) ? v.join(",") : v;
      hdrs.push(`${k}: ${val}`);
    }
    if (!req.headers.host) hdrs.push(`Host: ${host}${port === 80 ? "" : `:${port}`}`);
    const out =
      `${req.method || "GET"} ${path} HTTP/1.1\r\n` + hdrs.join("\r\n") + "\r\n\r\n";
    tunnel.sendData(streamId, Buffer.from(out, "utf8"));

    const onData = (sid: number, data: Buffer) => {
      if (sid !== streamId) return;
      try {
        socket.write(data);
      } catch {
        tunnel.closeStream(streamId);
      }
    };
    const onClose = (sid: number) => {
      if (sid === streamId) {
        tunnel.off("data", onData);
        tunnel.off("close", onClose);
        try {
          socket.end();
        } catch {
          /* ignore */
        }
      }
    };
    tunnel.on("data", onData);
    tunnel.on("close", onClose);
    socket.on("close", () => {
      tunnel.off("data", onData);
      tunnel.off("close", onClose);
      tunnel.closeStream(streamId);
    });
  });
}

export async function ensureSharedProxyListener(): Promise<number> {
  if (sharedServer && sharedPort > 0) return sharedPort;

  const bindHost = config.proxyBindHost;
  const wantPort = config.proxyPublicPort;

  const server = http.createServer(onRequest);
  server.on("connect", onConnect);
  server.on("clientError", (err, socket) => {
    if ((err as NodeJS.ErrnoException).code === "ECONNRESET" || !socket.writable) {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
      return;
    }
    try {
      socket.end("HTTP/1.1 400 Bad Request\r\nX-TC-Proxy: 1\r\nConnection: close\r\n\r\n");
    } catch {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
  });

  sharedPort = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(wantPort, bindHost, () => {
      const addr = server.address();
      if (addr && typeof addr === "object") resolve(addr.port);
      else reject(new Error("no port"));
    });
  });
  sharedServer = server;
  console.log(`  Proxy:  http://${bindHost}:${sharedPort}  (Node http CONNECT · X-TC-Proxy)`);
  return sharedPort;
}

export async function startProxyListener(_clientId: string): Promise<number> {
  return ensureSharedProxyListener();
}

export async function stopProxyListener(_clientId: string): Promise<void> {
  /* shared */
}

export function getSharedProxyPort(): number {
  return sharedPort || config.proxyPublicPort;
}

/** Local CONNECT must return 200 and X-TC-Proxy (proves OUR listener, not nginx). */
export function healthCheckViaLocalProxy(
  session: ProxySession
): Promise<{ ok: true } | { ok: false; error: string }> {
  const port = getSharedProxyPort();
  return new Promise((resolve) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      method: "CONNECT",
      path: "api.ipify.org:443",
      headers: {
        "Proxy-Authorization":
          "Basic " + Buffer.from(`${session.username}:${session.password}`, "utf8").toString("base64"),
        Host: "api.ipify.org:443",
      },
      timeout: 10000,
    });

    req.on("connect", (res, socket) => {
      const xc = String(res.headers["x-tc-proxy"] || "");
      socket.destroy();
      if (res.statusCode === 200 && xc === "1") {
        resolve({ ok: true });
      } else {
        resolve({
          ok: false,
          error: `local CONNECT ${res.statusCode} X-TC-Proxy=${xc || "missing"} (port ${port} may be nginx/other)`,
        });
      }
    });
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, error: "local CONNECT timeout" });
    });
    req.on("error", (e) => resolve({ ok: false, error: "local proxy: " + e.message }));
    // If server answers with normal HTTP (not connect), surface it
    req.on("response", (res) => {
      resolve({
        ok: false,
        error: `expected CONNECT, got HTTP ${res.statusCode} (wrong process on :${port}?)`,
      });
    });
    req.end();
  });
}
