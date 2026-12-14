import {
  PacketType, VideoCodec, ControlEventType,
  decodeVideo, decodeTiles, decodeMeta, encodeControl,
} from './protocol-browser.js';
import { H264Decoder } from './h264-decoder.js';

/**
 * One live viewer per canvas element: a new RemoteViewer on a canvas that
 * already has one disconnects the old instance. Without this, pages that
 * re-create viewers on reconnect accumulate instances — and every instance
 * keeps its own key/mouse listeners on the same canvas, multiplying input.
 */
const canvasRegistry = new WeakMap();

/**
 * Browser viewer: renders the remote screen into a <canvas> and forwards
 * mouse/keyboard as ordered control events over the same WebSocket.
 *
 * Rendering policies:
 *  - JPEG full frames and tile batches are applied through a serialized
 *    draw queue so diffs always land in wire order.
 *  - H.264 goes through WebCodecs with a short queue; on decoder failure
 *    a keyframe is requested and the stream resumes.
 *  - Mouse coordinates are normalized (0..1) against the canvas box —
 *    the agent maps them onto the capture resolution, CSS size is irrelevant.
 */
export class RemoteViewer {
  /**
   * @param {object} opts
   * @param {string} opts.url      relay http(s) URL
   * @param {string} opts.clientId
   * @param {string} [opts.token]
   * @param {HTMLCanvasElement} opts.canvas
   * @param {boolean} [opts.mouse]
   * @param {boolean} [opts.keyboard]
   * @param {number}  [opts.moveThrottleMs]
   * @param {number}  [opts.reconnectDelayMs]
   * @param {(stats:object) => void} [opts.onStats]        1 Hz: fps, kbps, queue
   * @param {(online:boolean) => void} [opts.onAgentStatus]
   * @param {(meta:object) => void} [opts.onMeta]
   */
  constructor(opts) {
    this.opts = opts;
    this.canvas = opts.canvas;
    this.ctx = this.canvas.getContext('2d');
    this.mouse = opts.mouse ?? true;
    this.keyboard = opts.keyboard ?? true;
    this.moveThrottleMs = opts.moveThrottleMs ?? 12;
    this.reconnectDelayMs = opts.reconnectDelayMs ?? 2000;

    this.ws = null;
    this.meta = null;
    this.frameSize = { width: 0, height: 0 };
    this.h264 = new H264Decoder(
      (frame) => this._drawVideoFrame(frame),
      () => this.requestKeyframe(),
    );
    this._drawQueue = Promise.resolve();
    this._pendingMove = null;
    this._moveTimer = 0;
    this._lastMoveSent = 0;
    this._listeners = [];
    this._closed = false;
    // offline input buffer: while the socket is down, events queue (moves
    // coalesced) and flush in order on reconnect
    this._outControlQueue = [];

    this._stats = { frames: 0, bytes: 0 };
    this._statsTimer = 0;
  }

  connect() {
    this._closed = false;
    const prev = canvasRegistry.get(this.canvas);
    if (prev && prev !== this) prev.disconnect();
    canvasRegistry.set(this.canvas, this);
    const u = new URL(this.opts.url);
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
    u.pathname = '/ws/viewer';
    u.searchParams.set('clientId', this.opts.clientId);
    if (this.opts.token) u.searchParams.set('token', this.opts.token);

    const ws = new WebSocket(u.toString());
    this.ws = ws;
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      this._bindInput();
      this.requestKeyframe();
      this._statsTimer = setInterval(() => this._emitStats(), 1000);
      this._flushOutControl();
    };
    ws.onmessage = (ev) => this._onMessage(ev);
    ws.onclose = () => {
      clearInterval(this._statsTimer);
      this._unbindInput();
      if (!this._closed) setTimeout(() => !this._closed && this.connect(), this.reconnectDelayMs);
    };
    ws.onerror = () => {};
  }

  disconnect() {
    this._closed = true;
    clearInterval(this._statsTimer);
    this._unbindInput();
    this.h264.close();
    this.ws?.close();
  }

  /** Ask the agent for a fresh full frame / keyframe. */
  requestKeyframe() {
    this._send([{ type: ControlEventType.KeyframeRequest, payload: {} }]);
  }

  /** Ask the agent to change fps / jpeg quality / max width. */
  setQuality({ fps, quality, maxWidth }) {
    this._send([{ type: ControlEventType.SetQuality, payload: { fps, quality, maxWidth } }]);
  }

  /** Ask the platform for the visible window list (arrives via onMeta type 'windows'). */
  listWindows() {
    this._send([{ type: ControlEventType.ListWindows, payload: {} }]);
  }

  /** Ask the platform to close a window by hwnd (from the 'windows' meta list). */
  closeWindow(hwnd) {
    console.log('[rdk] closeWindow', hwnd, 'wsState=', this.ws?.readyState);
    this._send([{ type: ControlEventType.CloseWindow, payload: { hwnd } }]);
  }

  // ---------------- incoming ----------------

  async _onMessage(ev) {
    if (typeof ev.data === 'string') {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'agent') this.opts.onAgentStatus?.(msg.online);
      } catch { /* ignore */ }
      return;
    }
    const buf = ev.data;
    this._stats.bytes += buf.byteLength;
    const type = new DataView(buf).getUint8(0);

    if (type === PacketType.Meta) {
      const meta = decodeMeta(buf);
      // auxiliary meta (window list etc.) is forwarded but must not clobber
      // the codec meta this.meta depends on
      if (meta.codec) this.meta = meta;
      this.opts.onMeta?.(meta);
      if (meta.codec === 'h264' && H264Decoder.isSupported()) {
        try {
          await this.h264.configure(meta);
        } catch (err) {
          console.warn('[viewer] H.264 unavailable, waiting for jpeg fallback:', err.message);
        }
      }
      return;
    }

    if (type !== PacketType.Video) return;
    const pkt = decodeVideo(buf);
    this._resizeCanvas(pkt.width, pkt.height);
    this._stats.frames++;

    if (pkt.codec === VideoCodec.H264 && this.h264.decoder && !this.h264.broken) {
      this.h264.decode(pkt.payload, pkt.keyframe, pkt.timestampMs);
    } else if (pkt.codec === VideoCodec.Jpeg) {
      this._enqueueDraw(async () => {
        const bmp = await createImageBitmap(new Blob([pkt.payload]));
        this.ctx.drawImage(bmp, 0, 0);
        bmp.close();
      });
    } else if (pkt.codec === VideoCodec.JpegTiles) {
      const { tiles } = decodeTiles(pkt.payload);
      this._enqueueDraw(async () => {
        const bitmaps = await Promise.all(
          tiles.map((t) => createImageBitmap(new Blob([t.data]))),
        );
        bitmaps.forEach((bmp, i) => {
          this.ctx.drawImage(bmp, tiles[i].x, tiles[i].y);
          bmp.close();
        });
      });
    }
  }

  _enqueueDraw(job) {
    // serialize: tile diffs must be applied strictly in wire order
    this._drawQueue = this._drawQueue.then(job).catch(() => {});
  }

  _drawVideoFrame(frame) {
    this._resizeCanvas(frame.displayWidth, frame.displayHeight);
    this.ctx.drawImage(frame, 0, 0);
    frame.close();
  }

  _resizeCanvas(w, h) {
    if (w && h && (this.canvas.width !== w || this.canvas.height !== h)) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.frameSize = { width: w, height: h };
    }
  }

  // ---------------- outgoing (input) ----------------

  _send(events) {
    // never emit untyped events: an undefined type becomes a 0 byte on the
    // wire and used to crash the relay's normalizeEvent on re-encode
    const valid = events.filter((e) => Number.isInteger(e?.type) && e.type > 0);
    if (!valid.length) return;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(encodeControl(valid));
      return;
    }
    this._enqueueOutControl(valid);
  }

  _enqueueOutControl(events) {
    for (const ev of events) {
      const t = ev?.type;
      if (t === 1 /* MouseMove */) {
        const i = this._outControlQueue.findIndex((e) => e?.type === 1);
        if (i >= 0) this._outControlQueue[i] = ev;
        else this._outControlQueue.push(ev);
      } else {
        this._outControlQueue.push(ev);
      }
    }
    const max = 240;
    while (this._outControlQueue.length > max) {
      const i = this._outControlQueue.findIndex((e) => e?.type === 1);
      if (i >= 0) this._outControlQueue.splice(i, 1);
      else this._outControlQueue.shift();
    }
  }

  _flushOutControl() {
    if (!this._outControlQueue?.length) return;
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const batch = this._outControlQueue.splice(0, 64);
    if (batch.length) this.ws.send(encodeControl(batch));
    if (this._outControlQueue.length) this._flushOutControl();
  }

  _norm(ev) {
    const r = this.canvas.getBoundingClientRect();
    const cw = this.canvas.width || 1;
    const ch = this.canvas.height || 1;
    // aspect-fit aware: if the canvas element is letterboxed by CSS, map the
    // click onto the centered content rect, not the whole element box
    const scale = Math.min(r.width / cw, r.height / ch);
    const dispW = cw * scale;
    const dispH = ch * scale;
    const offX = r.left + (r.width - dispW) * 0.5;
    const offY = r.top + (r.height - dispH) * 0.5;
    const x = (ev.clientX - offX) / Math.max(1, dispW);
    const y = (ev.clientY - offY) / Math.max(1, dispH);
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  }

  _bindInput() {
    if (!this._listeners.length) {
      const c = this.canvas;
      const on = (target, name, fn, opts) => {
        target.addEventListener(name, fn, opts);
        this._listeners.push([target, name, fn, opts]);
      };

      if (this.mouse) {
        on(c, 'mousemove', (ev) => this._onMove(ev));
        on(c, 'mousedown', (ev) => {
          ev.preventDefault();
          c.focus();
          this._flushMove();
          this._send([{ type: ControlEventType.MouseDown, payload: { ...this._norm(ev), button: ev.button } }]);
        });
        on(window, 'mouseup', (ev) => {
          this._flushMove();
          this._send([{ type: ControlEventType.MouseUp, payload: { ...this._norm(ev), button: ev.button } }]);
        });
        on(c, 'wheel', (ev) => {
          ev.preventDefault();
          this._send([{ type: ControlEventType.Wheel, payload: { ...this._norm(ev), dx: ev.deltaX | 0, dy: ev.deltaY | 0 } }]);
        }, { passive: false });
        on(c, 'contextmenu', (ev) => ev.preventDefault());
      }

      if (this.keyboard) {
        c.tabIndex = c.tabIndex || 0;
        c.style.outline = 'none';
        const key = (type) => (ev) => {
          // skip browser auto-repeat: a held key fires keydown every ~30ms
          // and each repeat would type another char on the remote side
          if (ev.repeat && type === ControlEventType.KeyDown) return;
          ev.preventDefault();
          this._send([{ type, payload: { key: ev.key, code: ev.code } }]);
        };
        on(c, 'keydown', key(ControlEventType.KeyDown));
        on(c, 'keyup', key(ControlEventType.KeyUp));
      }
    }
  }

  _unbindInput() {
    for (const [target, name, fn, opts] of this._listeners) {
      target.removeEventListener(name, fn, opts);
    }
    this._listeners = [];
    clearTimeout(this._moveTimer);
  }

  _onMove(ev) {
    // coalesce: at most one mousemove per throttle window, always the latest
    this._pendingMove = { type: ControlEventType.MouseMove, payload: this._norm(ev) };
    const now = performance.now();
    if (now - this._lastMoveSent >= this.moveThrottleMs) {
      this._flushMove();
    } else if (!this._moveTimer) {
      this._moveTimer = setTimeout(() => {
        this._moveTimer = 0;
        this._flushMove();
      }, this.moveThrottleMs - (now - this._lastMoveSent));
    }
  }

  _flushMove() {
    if (this._pendingMove) {
      this._send([this._pendingMove]);
      this._pendingMove = null;
      this._lastMoveSent = performance.now();
    }
  }

  _emitStats() {
    this.opts.onStats?.({
      fps: this._stats.frames,
      kbps: Math.round((this._stats.bytes * 8) / 1000),
      codec: this.meta?.codec,
      width: this.frameSize.width,
      height: this.frameSize.height,
    });
    this._stats.frames = 0;
    this._stats.bytes = 0;
  }
}
