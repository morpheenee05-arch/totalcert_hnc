import { WebSocketServer } from 'ws';
import { encodeControl, trimControlQueue } from '@rdk/protocol';
import {
  BridgeMsg, PixelFormat, decodeFrame, decodeInjectAck, encodeBridgeControl, bgraToRgba,
} from './bridge-protocol.js';

/**
 * BridgeServer: accepts one local platform peer (Java/C++/Python process
 * that owns the desktop) over a loopback WebSocket.
 *
 *   peer pushes frames  -> 'frame' events      (video source for capturer)
 *   sendControl(events) -> ordered batches     (sink for injector)
 *
 * Only one peer is supported per server; a newer connection replaces an
 * older one (same semantics as agent/relay reattach).
 */
export class BridgeServer {
  /**
   * @param {object} opts
   * @param {number} [opts.port]      0 = pick a free port
   * @param {string} [opts.host]      loopback only by default — never expose
   * @param {number} [opts.maxFrameBytes]
   * @param {any} [opts.logger]
   */
  constructor(opts = {}) {
    this.opts = opts;
    this.log = opts.logger ?? console;
    this.host = opts.host ?? '127.0.0.1';
    /** @type {import('ws').WebSocket|null} */
    this.peer = null;
    this.hello = null;
    this._batchSeq = 0;
    this._lastAckSeq = 0;
    this._pendingControl = [];
    this._frameListeners = [];
    this._wss = null;
    this._captureSize = null;
  }

  get peerOnline() {
    return this.peer !== null && this.peer.readyState === 1;
  }

  /** Batches sent but not yet acked by the peer (inject lag indicator). */
  get ackLag() {
    return this._batchSeq - this._lastAckSeq;
  }

  listen() {
    return new Promise((resolve) => {
      this._wss = new WebSocketServer({
        host: this.host,
        port: this.opts.port ?? 0,
        maxPayload: this.opts.maxFrameBytes ?? 64 * 1024 * 1024,
        perMessageDeflate: false,
      });
      this._wss.on('listening', () => resolve(this._wss.address()));
      this._wss.on('connection', (ws) => this._onPeer(ws));
      // heartbeat: keep the loopback link warm and reap dead peers
      this._hbTimer = setInterval(() => this._heartbeat(), this.opts.heartbeatMs ?? 25000);
      this._hbTimer.unref?.();
    });
  }

  async close() {
    if (this._hbTimer) clearInterval(this._hbTimer);
    if (this.peer) this.peer.terminate();
    await new Promise((r) => (this._wss ? this._wss.close(r) : r()));
  }

  _heartbeat() {
    const ws = this.peer;
    if (!ws) return;
    if (ws.isAlive === false) {
      this.log.warn?.('[bridge] platform peer missed heartbeat — terminating');
      ws.terminate();
      return;
    }
    ws.isAlive = false;
    ws.ping();
  }

  onFrame(fn) {
    this._frameListeners.push(fn);
  }

  /** Current negotiated capture size, if the agent reported one. */
  get captureSize() {
    return this._captureSize;
  }

  /** Notify the peer about the capture resolution events map onto. */
  setCaptureSize({ width, height }) {
    this._captureSize = { width, height };
    if (this.peerOnline) {
      this.peer.send(JSON.stringify({ type: 'capture-size', width, height }));
    }
  }

  /**
   * Send an ordered control batch to the peer. Returns the batchSeq.
   * If the peer is momentarily disconnected, batches are QUEUED (bounded,
   * in order) and flushed on the next hello — never silently dropped.
   * @param {Array} events decoded protocol control events, wire order
   */
  sendControl(events) {
    const seq = ++this._batchSeq;
    if (!this.peerOnline) {
      this._pendingControl.push({ seq, events });
      // bound the backlog by event count; trim with pair-preserving policy
      let total = this._pendingControl.reduce((n, b) => n + b.events.length, 0);
      if (total > (this.opts.maxPendingEvents ?? 200)) {
        let all = this._pendingControl.flatMap((b) => b.events);
        const trimmed = trimControlQueue(all, this.opts.maxPendingEvents ?? 200);
        this._pendingControl = [{ seq: this._pendingControl[0]?.seq ?? seq, events: trimmed.events }];
      }
      return seq;
    }
    this.peer.send(encodeBridgeControl(seq, encodeControl(events)));
    return seq;
  }

  _flushPendingControl() {
    if (!this.peerOnline || this._pendingControl.length === 0) return;
    const pending = this._pendingControl.splice(0);
    for (const batch of pending) {
      if (batch.events.length) {
        this.peer.send(encodeBridgeControl(batch.seq, encodeControl(batch.events)));
      }
    }
  }

  _onPeer(ws) {
    if (this.peer && this.peer !== ws && this.peer.readyState === 1) {
      this.peer.close(4000, 'replaced by new platform peer');
    }
    this.peer = ws;
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('message', (data, isBinary) => {
      try {
        if (isBinary) {
          const type = data[0];
          if (type === BridgeMsg.Frame) this._onFrame(Buffer.from(data));
          else if (type === BridgeMsg.InjectAck) this._onAck(Buffer.from(data));
        } else {
          const msg = JSON.parse(data.toString());
          if (msg.role === 'platform') this._onHello(msg, ws);
          else if (msg.type === 'windows' && Array.isArray(msg.windows)) {
            // platform peer pushes the visible window list (hidden desktop
            // window manager info) — cache + surface to the agent
            this.lastWindows = msg.windows.slice(0, 64);
            this.onWindows?.(this.lastWindows);
          }
        }
      } catch (err) {
        this.log.warn?.('[bridge] bad peer message:', err.message);
      }
    });
    ws.on('close', () => {
      if (this.peer === ws) {
        this.peer = null;
        this.hello = null;
      }
    });
    ws.on('error', () => {});
  }

  _onHello(msg, ws) {
    this.hello = msg;
    ws.send(JSON.stringify({
      type: 'hello-ack',
      ok: true,
      captureSize: this._captureSize ?? undefined,
    }));
    this.log.info?.(`[bridge] platform peer hello: desktop=${msg.desktopId ?? 'default'}, ` +
      `format=${msg.pixelFormat ?? 'RGBA'}`);
    this._flushPendingControl();
  }

  _onAck(buf) {
    const { batchSeq } = decodeInjectAck(buf);
    if (batchSeq > this._lastAckSeq) this._lastAckSeq = batchSeq;
  }

  _onFrame(buf) {
    const frame = decodeFrame(buf);
    const expected = frame.width * frame.height * 4;
    if (frame.payload.length !== expected) {
      this.log.warn?.(`[bridge] frame payload mismatch: got ${frame.payload.length}, want ${expected}`);
      return;
    }
    let data = frame.payload;
    if (frame.pixelFormat === PixelFormat.BGRA) {
      data = bgraToRgba(Buffer.from(frame.payload));
    }
    const out = { seq: frame.seq, data, width: frame.width, height: frame.height };
    for (const fn of this._frameListeners) fn(out);
  }
}

/**
 * Capturer implementation fed by pushed frames from the platform peer.
 * Supports the pull model the agent loop uses (capture() returns the latest
 * frame) and long-poll semantics: capture({minSeq}) waits until a strictly
 * newer frame arrives (bounded by timeout, then returns the latest anyway).
 */
export class BridgeCapturer {
  /**
   * @param {BridgeServer} bridge
   * @param {{waitTimeoutMs?: number}} [opts]
   */
  constructor(bridge, opts = {}) {
    this.bridge = bridge;
    this.waitTimeoutMs = opts.waitTimeoutMs ?? 250;
    this.latest = null;
    this._waiters = [];
  }

  async start() {
    this.bridge.onFrame((frame) => {
      this.latest = frame;
      const waiters = this._waiters.splice(0);
      for (const w of waiters) w(frame);
    });
  }

  /**
   * @param {{minSeq?: number}} [opts] resolve only with seq > minSeq
   * @returns {Promise<{data:Buffer|Uint8Array,width:number,height:number,seq?:number}>}
   */
  capture({ minSeq } = {}) {
    if (this.latest && (minSeq == null || this.latest.seq > minSeq)) {
      return Promise.resolve(this.latest);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this._waiters.indexOf(onFrame);
        if (i >= 0) this._waiters.splice(i, 1);
        if (this.latest) resolve(this.latest);
        else reject(new Error('no frame from platform peer yet'));
      }, this.waitTimeoutMs);
      const onFrame = (f) => {
        clearTimeout(timer);
        resolve(f);
      };
      this._waiters.push(onFrame);
    });
  }

  async stop() {}
}

/**
 * Injector implementation: forwards ordered control batches to the platform
 * peer. Async by nature (network send) — correctness comes from the agent's
 * serialized inject queue; acks arrive out of band for lag metrics.
 */
export class BridgeInjector {
  /** @param {BridgeServer} bridge */
  constructor(bridge) {
    this.bridge = bridge;
    this.sentBatches = 0;
  }

  async start() {}

  setCaptureSize(size) {
    this.bridge.setCaptureSize(size);
  }

  /** @param {Array} events ordered control events */
  async inject(events) {
    this.bridge.sendControl(events);
    this.sentBatches++;
  }
}
