import {
  PacketType, VideoCodec, ControlEventType,
  decodeVideo, decodeTiles, decodeMeta, encodeControl,
} from './protocol-browser.js';
import { H264Decoder } from './h264-decoder.js';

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

    this._stats = { frames: 0, bytes: 0 };
    this._statsTimer = 0;
  }

  connect() {
    this._closed = false;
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
      this.meta = decodeMeta(buf);
      this.opts.onMeta?.(this.meta);
      if (this.meta.codec === 'h264' && H264Decoder.isSupported()) {
        try {
          await this.h264.configure(this.meta);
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
    if (this.ws?.readyState === WebSocket.OPEN && events.length) {
      this.ws.send(encodeControl(events));
    }
  }

  _norm(ev) {
    const r = this.canvas.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)),
    };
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
