import { PacketType, decodeVideo, encodeStats, encodeControl, coalesceMouseMoves, trimControlQueue, decodeControl } from '@rdk/protocol';
import fs from 'node:fs';

function traceEvent(ev) {
  return { t: ev.type, hwnd: ev.payload?.hwnd };
}

/** JSONL control trace: one line per hop per batch, for loss debugging. */
function appendTrace(file, rec) {
  if (!file) return;
  try {
    fs.appendFileSync(file, JSON.stringify({ ts: Date.now(), ...rec }) + '\n');
  } catch { /* tracing must never break the relay */ }
}

/**
 * One managed machine: one agent connection plus N viewers.
 *
 * Queue policies:
 * - video (agent -> viewers): latest-frame wins; a viewer that falls behind
 *   (bufferedAmount too high) gets frames dropped, never queued.
 * - control (viewer -> agent): must not be lost; small bounded queue,
 *   consecutive mousemoves coalesced before sending.
 */
export class ClientSession {
  /**
   * @param {string} clientId
   * @param {{maxViewerBuffer?: number, maxInputQueue?: number, logger?: any}} opts
   */
  constructor(clientId, opts = {}) {
    this.clientId = clientId;
    this.opts = opts;
    this.log = opts.logger ?? console;
    this.maxViewerBuffer = opts.maxViewerBuffer ?? 4 * 1024 * 1024;
    this.maxInputQueue = opts.maxInputQueue ?? 200;

    /** @type {import('ws').WebSocket|null} */
    this.agent = null;
    /** @type {Set<import('ws').WebSocket>} */
    this.viewers = new Set();

    /** @type {Buffer|null} last meta packet, verbatim (replay to new viewers) */
    this.lastMeta = null;
    /** @type {Buffer|null} last auxiliary meta (window list etc.), replayed alongside codec meta */
    this.lastAuxMeta = null;
    /** @type {{packet:Buffer, decoded:any}|null} last full-frame video packet (jpeg or keyframe) */
    this.lastKeyVideo = null;
    /** @type {{packet:Buffer, decoded:any}|null} most recent video packet of any kind */
    this.lastVideo = null;

    /** @type {Array} pending control events for the agent */
    this.inputQueue = [];
    this.flushTimer = null;

    this.stats = { framesIn: 0, framesOut: 0, drops: 0, bytesIn: 0, controlIn: 0, controlDropped: 0 };
    this.createdAt = Date.now();
  }

  get agentOnline() {
    return this.agent !== null && this.agent.readyState === 1;
  }

  attachAgent(ws) {
    this.agent = ws;
    this._broadcastControlJson({ type: 'agent', online: true });
    // deliver control events queued while the agent was away
    this._flushInput();
  }

  detachAgent(ws) {
    if (this.agent === ws) {
      this.agent = null;
      // keep inputQueue: it is flushed by attachAgent on reconnect
      this._broadcastControlJson({ type: 'agent', online: false });
    }
  }

  addViewer(ws) {
    this.viewers.add(ws);
    // catch the viewer up: agent status, codec meta, last full frame / keyframe
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'agent', online: this.agentOnline }));
    }
    if (this.lastMeta) this._sendToViewer(ws, this.lastMeta);
    if (this.lastAuxMeta) this._sendToViewer(ws, this.lastAuxMeta);
    if (this.lastKeyVideo) this._sendToViewer(ws, this.lastKeyVideo.packet);
  }

  removeViewer(ws) {
    this.viewers.delete(ws);
  }

  /**
   * Video or meta packet from the agent. Fan out with drop policy.
   * @param {Buffer} packet
   */
  onAgentPacket(packet) {
    const type = packet[0];
    if (type === PacketType.Meta) {
      // auxiliary meta (window list, agent extras) gets its own replay slot
      // so it never clobbers the codec meta late joiners depend on
      let isAux = false;
      try {
        const m = JSON.parse(packet.subarray(1).toString('utf8'));
        isAux = m && typeof m === 'object' && typeof m.type === 'string';
      } catch { /* keep as codec meta */ }
      if (isAux) this.lastAuxMeta = packet;
      else this.lastMeta = packet;
      for (const v of this.viewers) this._sendToViewer(v, packet);
      return;
    }
    if (type !== PacketType.Video) return;

    this.stats.framesIn++;
    this.stats.bytesIn += packet.length;
    let decoded = null;
    try {
      decoded = decodeVideo(packet);
    } catch {
      return;
    }
    this.lastVideo = { packet, decoded };
    if (decoded.keyframe || decoded.fullFrame || decoded.codec === 0) {
      this.lastKeyVideo = { packet, decoded };
    }
    for (const v of this.viewers) this._sendToViewer(v, packet);
  }

  _sendToViewer(ws, packet) {
    if (ws.readyState !== 1) return;
    if (ws.bufferedAmount > this.maxViewerBuffer) {
      this.stats.drops++;
      ws._rdkDrops = (ws._rdkDrops || 0) + 1;
      return; // latest-frame policy: skip, do not queue
    }
    ws.send(packet);
    this.stats.framesOut++;
  }

  /**
   * Control packet from a viewer (or the HTTP fallback).
   * @param {Array} events decoded control events
   */
  onControlEvents(events) {
    this.stats.controlIn += events.length;
    appendTrace(this.opts.controlTraceFile, {
      clientId: this.clientId, hop: 'relay-in',
      agentOnline: this.agentOnline,
      events: events.map(traceEvent),
    });
    // Never silently drop input while the agent is momentarily away:
    // queue (bounded) and flush on reconnect. Previously events vanished
    // whenever the agent socket was between reconnects.
    for (const ev of events) this.inputQueue.push(ev);
    if (this.inputQueue.length > this.maxInputQueue) {
      // drop oldest overflow; coalesce moves first, then trim the head —
      // trimControlQueue cancels half-dropped gestures instead of keeping
      // an Up whose Down is gone
      this.inputQueue = coalesceMouseMoves(this.inputQueue);
      if (this.inputQueue.length > this.maxInputQueue) {
        const trimmed = trimControlQueue(this.inputQueue, this.maxInputQueue);
        this.inputQueue = trimmed.events;
        this.stats.controlDropped += trimmed.dropped;
      }
    }
    this._flushInput();
  }

  _flushInput() {
    if (!this.agentOnline || this.inputQueue.length === 0) return;
    if (this.agent.bufferedAmount > 256 * 1024) {
      // agent is momentarily slow; retry shortly instead of growing its buffer
      if (!this.flushTimer) {
        this.flushTimer = setTimeout(() => {
          this.flushTimer = null;
          this._flushInput();
        }, 5);
      }
      return;
    }
    const batch = coalesceMouseMoves(this.inputQueue.splice(0));
    if (batch.length === 0) return;
    appendTrace(this.opts.controlTraceFile, {
      clientId: this.clientId, hop: 'relay-out', events: batch.map(traceEvent),
    });
    try {
      this.agent.send(encodeControl(batch));
    } catch (err) {
      // one malformed event must never crash the relay process
      this.stats.controlDropped += batch.length;
      this.log.warn?.(`[relay] dropped invalid control batch for ${this.clientId}: ${err.message} ` +
        `types=[${batch.map((e) => e?.type).join(',')}]`);
    }
  }

  _broadcastControlJson(obj) {
    const msg = JSON.stringify(obj);
    for (const v of this.viewers) {
      if (v.readyState === 1) v.send(msg);
    }
  }

  /** Periodic stats snapshot for the agent (adaptive encoding). */
  buildStatsPacket() {
    const maxBuffered = [...this.viewers].reduce((m, v) => Math.max(m, v.bufferedAmount), 0);
    const pkt = encodeStats({
      viewers: this.viewers.size,
      maxBuffered,
      drops: this.stats.drops,
      controlDropped: this.stats.controlDropped,
      framesIn: this.stats.framesIn,
      uptimeMs: Date.now() - this.createdAt,
    });
    this.stats.drops = 0;
    return pkt;
  }

  info() {
    return {
      clientId: this.clientId,
      agentOnline: this.agentOnline,
      viewers: this.viewers.size,
      codec: this.lastVideo?.decoded?.codec,
      width: this.lastVideo?.decoded?.width,
      height: this.lastVideo?.decoded?.height,
      framesIn: this.stats.framesIn,
      drops: this.stats.drops,
      controlDropped: this.stats.controlDropped,
    };
  }

  dispose() {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.viewers.clear();
    this.agent = null;
  }
}

/** Parse a control packet buffer into events (used by the WS path). */
export function parseControlPacket(buf) {
  return decodeControl(buf);
}
