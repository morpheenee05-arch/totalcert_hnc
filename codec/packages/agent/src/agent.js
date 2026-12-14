import WebSocket from 'ws';
import fs from 'node:fs';
import {
  PacketType, VideoCodec, encodeVideo, encodeMeta, decodeStats, decodeControl, ControlEventType,
} from '@rdk/protocol';
import { JpegTileEncoder, FfmpegH264Encoder } from '@rdk/codec-core';
import { ScreenshotDesktopCapturer } from './capture.js';
import { NullInjector } from './input.js';

/**
 * Agent: capture -> encode -> relay, plus control downlink -> injector.
 *
 * One duplex WebSocket to the relay:
 *   uplink   : video packets + meta (latest-frame policy — the agent itself
 *              drops encoding work when the socket is congested)
 *   downlink : control batches (in order) + stats (for the adaptive loop)
 */
export class Agent {
  /**
   * @param {object} opts
   * @param {string} opts.relayUrl   http(s)://host:port of the relay
   * @param {string} opts.clientId
   * @param {string} [opts.token]
   * @param {object} [opts.capturer] defaults to ScreenshotDesktopCapturer
   * @param {object} [opts.injector] defaults to NullInjector
   * @param {'auto'|'jpeg'|'h264'|object} [opts.encoder]
   * @param {object} [opts.encoderOpts] forwarded to the encoder constructor
   * @param {number} [opts.fps]
   * @param {number} [opts.minFps]
   * @param {number} [opts.maxBufferedBytes] pause sending above this (drop encoded frames)
   * @param {boolean} [opts.adaptive] react to relay stats (fps/quality steps)
   * @param {number} [opts.reconnectDelayMs]
   * @param {any} [opts.logger]
   */
  constructor(opts) {
    this.opts = opts;
    this.log = opts.logger ?? console;
    this.clientId = opts.clientId;
    this.fps = opts.fps ?? 20;
    this.minFps = opts.minFps ?? 5;
    this.maxFps = this.fps;
    this.maxBufferedBytes = opts.maxBufferedBytes ?? 2 * 1024 * 1024;
    this.adaptive = opts.adaptive ?? true;
    this.reconnectDelayMs = opts.reconnectDelayMs ?? 3000;

    this.capturer = opts.capturer ?? new ScreenshotDesktopCapturer(opts.capture ?? {});
    this.injector = opts.injector ?? new NullInjector(this.log);
    this.encoderChoice = opts.encoder ?? 'auto';
    this.encoderOpts = opts.encoderOpts ?? {};
    this.encoder = null;

    this.ws = null;
    this.running = false;
    this.seq = 0;
    this.forceFullNext = true;
    this._lastMetaJson = '';
    this._goodWindows = 0;
    this._injectChain = Promise.resolve();

    this.stats = {
      captured: 0, encoded: 0, sent: 0, dropped: 0,
      lastEncodeMs: 0, inputEvents: 0,
      injectQueueDepth: 0, injectErrors: 0, lastInjectMs: 0,
    };
  }

  async start() {
    this.running = true;
    await this.capturer.start?.();
    await this.injector.start?.();
    this.encoder = await this._createEncoder();
    this._connect();
  }

  async stop() {
    this.running = false;
    if (this.ws) this.ws.close();
    await this.capturer.stop?.();
    this.encoder?.close?.();
  }

  async _createEncoder() {
    const choice = this.encoderChoice;
    if (typeof choice === 'object' && choice !== null) return choice; // user-supplied encoder
    if (choice === 'h264' || choice === 'auto') {
      const ok = await FfmpegH264Encoder.isAvailable(this.encoderOpts.ffmpegPath);
      if (ok) {
        this.log.info?.('[agent] using H.264 encoder (ffmpeg)');
        return new FfmpegH264Encoder({ fps: this.fps, ...this.encoderOpts });
      }
      if (choice === 'h264') throw new Error('ffmpeg not found on PATH; cannot use H.264');
      this.log.warn?.('[agent] ffmpeg not found, falling back to JPEG tiles');
    }
    return new JpegTileEncoder(this.encoderOpts);
  }

  _wsUrl() {
    const u = new URL(this.opts.relayUrl);
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
    u.pathname = '/ws/agent';
    u.searchParams.set('clientId', this.clientId);
    if (this.opts.token) u.searchParams.set('token', this.opts.token);
    return u.toString();
  }

  _connect() {
    const ws = new WebSocket(this._wsUrl(), { perMessageDeflate: false });
    this.ws = ws;

    ws.on('open', () => {
      this.log.info?.(`[agent] connected to relay as ${this.clientId}`);
      this.forceFullNext = true;
      this.seq = 0;
      this.encoder.reset?.();
      this._loop().catch((err) => this.log.error?.('[agent] capture loop error:', err));
    });

    ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const type = data[0];
      try {
        if (type === PacketType.Control) {
          this._onControl(decodeControl(Buffer.from(data)));
        } else if (type === PacketType.Stats) {
          this._onStats(decodeStats(Buffer.from(data)));
        }
      } catch (err) {
        this.log.warn?.('[agent] bad downlink packet:', err.message);
      }
    });

    ws.on('close', () => {
      this.log.warn?.('[agent] disconnected');
      if (this.running) {
        setTimeout(() => this.running && this._connect(), this.reconnectDelayMs);
      }
    });
    ws.on('error', () => {});
  }

  async _loop() {
    const ws = this.ws;
    while (this.running && this.ws === ws && ws.readyState === WebSocket.OPEN) {
      const t0 = Date.now();
      try {
        const frame = await this.capturer.capture();
        this.stats.captured++;

        // latest-frame policy: if the socket is congested, skip encoding
        // entirely instead of piling up stale frames
        if (ws.bufferedAmount > this.maxBufferedBytes) {
          this.stats.dropped++;
        } else {
          const hints = this.encoder instanceof FfmpegH264Encoder
            ? { forceKeyframe: this.forceFullNext }
            : { forceFull: this.forceFullNext };
          this.forceFullNext = false;

          const t1 = Date.now();
          const result = await this.encoder.encode(frame, hints);
          this.stats.lastEncodeMs = Date.now() - t1;
          this.stats.encoded++;

          const metaJson = JSON.stringify(result.meta);
          if (metaJson !== this._lastMetaJson) {
            this._lastMetaJson = metaJson;
            ws.send(encodeMeta(result.meta));
            this.injector.setCaptureSize?.({
              width: result.meta.width, height: result.meta.height,
            });
          }

          for (const pkt of result.packets) {
            ws.send(encodeVideo({
              codec: pkt.codec,
              flags: pkt.flags,
              width: result.meta.width,
              height: result.meta.height,
              seq: this.seq++,
              timestampMs: Date.now() & 0xffffffff,
              payload: pkt.payload,
            }));
            this.stats.sent++;
          }
        }
      } catch (err) {
        this.log.error?.('[agent] frame error:', err.message);
        await sleep(200);
      }

      const budget = 1000 / this.fps;
      const elapsed = Date.now() - t0;
      if (elapsed < budget) await sleep(budget - elapsed);
    }
  }

  _onControl(events) {
    this.stats.inputEvents += events.length;
    this._trace({
      hop: 'agent-control',
      events: events.map((e) => ({ t: e.type, hwnd: e.payload?.hwnd })),
    });
    const rest = [];
    for (const ev of events) {
      if (ev.type === ControlEventType.KeyframeRequest) {
        this.forceFullNext = true;
        this.encoder?.reset?.();
      } else if (ev.type === ControlEventType.SetQuality) {
        this._applyQuality(ev.payload);
      } else {
        rest.push(ev);
      }
    }
    if (rest.length) {
      // Strict ordering guarantee: batches are applied one at a time, in
      // arrival order. An async injector (HTTP/JNI/pipe bridge) must never
      // run two inject() calls concurrently — a mousedown could otherwise
      // land after its mouseup. injectConcurrency is fixed at 1 by contract.
      this.stats.injectQueueDepth++;
      this._injectChain = this._injectChain.then(async () => {
        this.stats.injectQueueDepth--;
        const t0 = Date.now();
        try {
          await this.injector.inject(rest);
          this.stats.lastInjectMs = Date.now() - t0;
          this._trace({ hop: 'agent-injected', events: rest.map((e) => ({ t: e.type, hwnd: e.payload?.hwnd })) });
        } catch (err) {
          this.stats.injectErrors++;
          this.log.error?.('[agent] inject error:', err.message);
        }
      });
    }
  }

  /** Resolves when every queued input batch has been applied (tests/debug). */
  drainInput() {
    return this._injectChain;
  }

  _trace(rec) {
    const file = this.opts.controlTraceFile;
    if (!file) return;
    try {
      fs.appendFileSync(file, JSON.stringify({ ts: Date.now(), clientId: this.clientId, ...rec }) + '\n');
    } catch { /* tracing must never break the agent */ }
  }

  /** Send an auxiliary meta packet (e.g. window list from the platform peer). */
  sendMeta(meta) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(encodeMeta(meta));
    }
  }

  _applyQuality(p) {
    if (p.fps) this.fps = Math.max(this.minFps, Math.min(this.maxFps, p.fps));
    if (p.quality && this.encoder?.setQuality) this.encoder.setQuality(p.quality);
  }

  /**
   * Adaptive loop driven by relay stats: congested viewers (large relay-side
   * buffer, drops) -> step fps/quality down; sustained health -> step back up.
   */
  _onStats(s) {
    if (!this.adaptive) return;
    const congested = s.drops > 0 || s.maxBuffered > this.maxBufferedBytes;
    if (congested) {
      this._goodWindows = 0;
      if (this.fps > this.minFps) {
        this.fps = Math.max(this.minFps, this.fps - 2);
      } else if (this.encoder?.setQuality) {
        this.encoder.setQuality(Math.max(30, (this.encoder.quality ?? 70) - 10));
      }
      this.log.debug?.(`[agent] congestion: drops=${s.drops} buffered=${s.maxBuffered} -> fps=${this.fps}`);
    } else if (++this._goodWindows >= 5 && this.fps < this.maxFps) {
      this.fps = Math.min(this.maxFps, this.fps + 1);
      this._goodWindows = 0;
    }
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
