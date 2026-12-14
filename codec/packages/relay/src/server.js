import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { ClientSession } from './session.js';
import { decodeControl, encodeControl, normalizeEvent, PacketType } from '@rdk/protocol';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

/**
 * Relay: routes video (agent -> viewers) and control (viewers -> agent)
 * over one WebSocket per side, plus a degraded HTTP fallback.
 *
 * Endpoints
 *   WS  /ws/agent?clientId=&token=     agent uplink (video/meta down, control/stats up)
 *   WS  /ws/viewer?clientId=&token=    viewer (video/meta down, control up)
 *   GET /health
 *   GET /api/clients                   session list (auth)
 *   GET /api/frame/:clientId           latest full JPEG frame (HTTP fallback)
 *   POST /api/input/:clientId          JSON {events:[...]} (HTTP fallback, debug)
 */
export class RelayServer {
  /**
   * @param {object} opts
   * @param {number} [opts.port]
   * @param {string} [opts.host]
   * @param {string[]} [opts.tokens] accepted tokens; empty/omitted = dev mode (allow all)
   * @param {(ctx:{token:string, role:string, clientId:string}) => boolean|Promise<boolean>} [opts.verifyToken]
   * @param {string} [opts.staticDir] optional directory to serve (demo viewer page)
   * @param {number} [opts.maxPacketBytes]
   * @param {number} [opts.maxViewerBuffer]
   * @param {number} [opts.maxInputQueue]
   * @param {number} [opts.statsIntervalMs]
   * @param {any} [opts.logger]
   */
  constructor(opts = {}) {
    this.opts = opts;
    this.log = opts.logger ?? console;
    /** @type {Map<string, ClientSession>} */
    this.sessions = new Map();
    if (!opts.tokens && !opts.verifyToken) {
      this.log.warn?.('[relay] no tokens configured: dev mode, all connections allowed');
    }

    this.http = http.createServer((req, res) => this._onHttp(req, res));
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: opts.maxPacketBytes ?? 16 * 1024 * 1024,
      perMessageDeflate: false, // already-compressed payloads; deflate only adds latency
    });
    this.http.on('upgrade', (req, socket, head) => this._onUpgrade(req, socket, head));

    this._statsTimer = setInterval(() => this._tickStats(), opts.statsIntervalMs ?? 2000);
    this._statsTimer.unref?.();
  }

  listen(port = this.opts.port ?? 8080, host = this.opts.host ?? '0.0.0.0') {
    return new Promise((resolve) => {
      this.http.listen(port, host, () => resolve(this.http.address()));
    });
  }

  async close() {
    clearInterval(this._statsTimer);
    for (const ws of this.wss.clients) ws.terminate();
    for (const s of this.sessions.values()) s.dispose();
    this.http.closeAllConnections?.();
    await new Promise((r) => this.wss.close(r));
    await new Promise((r) => this.http.close(r));
  }

  _getSession(clientId) {
    let s = this.sessions.get(clientId);
    if (!s) {
      s = new ClientSession(clientId, this.opts);
      this.sessions.set(clientId, s);
    }
    return s;
  }

  async _authorized(role, clientId, token) {
    if (this.opts.verifyToken) return !!(await this.opts.verifyToken({ role, clientId, token }));
    if (this.opts.tokens && this.opts.tokens.length > 0) return this.opts.tokens.includes(token);
    return true;
  }

  // ---------------- WebSocket ----------------

  async _onUpgrade(req, socket, head) {
    const url = new URL(req.url, 'http://localhost');
    const role = url.pathname === '/ws/agent' ? 'agent'
      : url.pathname === '/ws/viewer' ? 'viewer'
      : null;
    const clientId = url.searchParams.get('clientId') || '';
    const token = url.searchParams.get('token') || '';

    if (!role || !clientId || clientId.length > 128) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!(await this._authorized(role, clientId, token))) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      role === 'agent' ? this._bindAgent(ws, clientId) : this._bindViewer(ws, clientId);
    });
  }

  _bindAgent(ws, clientId) {
    const session = this._getSession(clientId);
    if (session.agentOnline) {
      session.agent.close(4000, 'replaced by new agent connection');
    }
    session.attachAgent(ws);
    this.log.info?.(`[relay] agent attached: ${clientId}`);

    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      session.onAgentPacket(Buffer.from(data));
    });
    ws.on('close', () => {
      session.detachAgent(ws);
      this.log.info?.(`[relay] agent detached: ${clientId}`);
      if (!session.agentOnline && session.viewers.size === 0) {
        session.dispose();
        this.sessions.delete(clientId);
      }
    });
    ws.on('error', () => {});
  }

  _bindViewer(ws, clientId) {
    const session = this._getSession(clientId);
    // hard cap: runaway pages (viewer re-created on every reconnect without
    // disconnecting the old one) used to stack hundreds of viewer sockets
    // per session — each receives the full fan-out and can send input
    const maxViewers = this.opts.maxViewersPerSession ?? 8;
    while (session.viewers.size >= maxViewers) {
      const oldest = session.viewers.values().next().value;
      if (!oldest) break;
      this.log.warn?.(`[relay] viewer cap (${maxViewers}) for ${clientId} — closing oldest`);
      oldest.close(4001, 'viewer cap');
      session.removeViewer(oldest);
    }
    session.addViewer(ws);
    this.log.info?.(`[relay] viewer attached: ${clientId} (${session.viewers.size} total)`);

    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      if (data[0] !== PacketType.Control) return;
      try {
        session.onControlEvents(decodeControl(Buffer.from(data)));
      } catch (err) {
        this.log.warn?.(`[relay] bad control packet from viewer of ${clientId}: ${err.message}`);
      }
    });
    ws.on('close', () => {
      session.removeViewer(ws);
      if (!session.agentOnline && session.viewers.size === 0) {
        session.dispose();
        this.sessions.delete(clientId);
      }
    });
    ws.on('error', () => {});
  }

  _tickStats() {
    // heartbeat + adaptive feedback to agents
    for (const [id, s] of this.sessions) {
      if (s.agentOnline) {
        if (s.agent.isAlive === false) {
          s.agent.terminate();
          continue;
        }
        s.agent.isAlive = false;
        s.agent.ping();
        s.agent.send(s.buildStatsPacket());
      }
      for (const v of s.viewers) {
        if (v.isAlive === false) {
          v.terminate();
          continue;
        }
        v.isAlive = false;
        v.ping();
      }
    }
  }

  // ---------------- HTTP ----------------

  async _onHttp(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const send = (code, body, headers = {}) => {
      const isObj = typeof body === 'object' && body !== null && !Buffer.isBuffer(body);
      const data = isObj ? JSON.stringify(body) : body;
      res.writeHead(code, {
        'content-type': isObj ? 'application/json' : headers['content-type'] ?? 'text/plain',
        'access-control-allow-origin': this.opts.corsOrigin ?? '*',
        ...headers,
      });
      res.end(data);
    };

    if (url.pathname === '/health') return send(200, { ok: true, sessions: this.sessions.size });

    if (url.pathname === '/api/clients') {
      if (!(await this._authorized('http', '-', url.searchParams.get('token') || ''))) {
        return send(401, { error: 'unauthorized' });
      }
      return send(200, [...this.sessions.values()].map((s) => s.info()));
    }

    const frameMatch = url.pathname.match(/^\/api\/frame\/([^/]+)$/);
    if (frameMatch) {
      const session = this.sessions.get(decodeURIComponent(frameMatch[1]));
      const last = session?.lastKeyVideo;
      if (!last) return send(404, { error: 'no frame' });
      // HTTP fallback only makes sense for a self-contained JPEG frame
      if (last.decoded.codec !== 0 || !last.decoded.fullFrame) {
        return send(503, { error: 'frame not available as jpeg (codec is tiles/h264); use websocket' });
      }
      return send(200, Buffer.from(last.decoded.payload), {
        'content-type': 'image/jpeg',
        'cache-control': 'no-store',
        'x-width': String(last.decoded.width),
        'x-height': String(last.decoded.height),
        'x-frame-at': String(last.decoded.timestampMs),
      });
    }

    const inputMatch = url.pathname.match(/^\/api\/input\/([^/]+)$/);
    if (inputMatch && req.method === 'POST') {
      if (!(await this._authorized('http', inputMatch[1], url.searchParams.get('token') || ''))) {
        return send(401, { error: 'unauthorized' });
      }
      const session = this.sessions.get(decodeURIComponent(inputMatch[1]));
      if (!session) return send(404, { error: 'unknown clientId' });
      const body = await readBody(req, 64 * 1024);
      try {
        const { events } = JSON.parse(body.toString('utf8'));
        if (!Array.isArray(events) || events.length > 100) throw new Error('events must be an array of <= 100');
        const decoded = events.map((e) => ({
          type: e.type,
          timestampMs: e.timestampMs ?? Date.now(),
          payload: normalizeEvent(e.type, e.payload ?? e),
        }));
        session.onControlEvents(decoded);
        return send(200, { ok: true, accepted: decoded.length });
      } catch (err) {
        return send(400, { error: err.message });
      }
    }

    if (this.opts.staticDir && req.method === 'GET') {
      return this._serveStatic(url.pathname, res);
    }

    send(404, { error: 'not found' });
  }

  _serveStatic(urlPath, res) {
    const root = path.resolve(this.opts.staticDir);
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404).end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
      res.end(data);
    });
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
      } else {
        chunks.push(c);
      }
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
