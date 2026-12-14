/**
 * Control events: viewer -> relay -> agent.
 *
 * Coordinates are normalized to the captured frame (0..1), not CSS pixels.
 * Event order MUST be preserved, especially mousedown/mouseup and
 * keydown/keyup pairs.
 */

import { PacketType } from './packets.js';

export const ControlEventType = Object.freeze({
  MouseMove: 1,
  MouseDown: 2,
  MouseUp: 3,
  Wheel: 4,
  KeyDown: 5,
  KeyUp: 6,
  Text: 7,
  /** viewer asks the agent/encoder for a keyframe or a full frame */
  KeyframeRequest: 8,
  /** viewer asks to change fps / quality / max width */
  SetQuality: 9,
  /** viewer asks the platform for the list of visible windows */
  ListWindows: 10,
  /** viewer asks to close a window: payload {hwnd} */
  CloseWindow: 11,
});

export const MouseButton = Object.freeze({
  Left: 0,
  Middle: 1,
  Right: 2,
});

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Validate and normalize a control event payload. Returns a plain object
 * safe to serialize. Throws on unknown type.
 * @param {number} type
 * @param {object} p
 */
export function normalizeEvent(type, p = {}) {
  switch (type) {
    case ControlEventType.MouseMove:
      return { x: clamp01(+p.x || 0), y: clamp01(+p.y || 0) };
    case ControlEventType.MouseDown:
    case ControlEventType.MouseUp:
      return { x: clamp01(+p.x || 0), y: clamp01(+p.y || 0), button: p.button | 0 };
    case ControlEventType.Wheel:
      return {
        x: clamp01(+p.x || 0),
        y: clamp01(+p.y || 0),
        dx: Math.max(-4096, Math.min(4096, p.dx | 0)),
        dy: Math.max(-4096, Math.min(4096, p.dy | 0)),
      };
    case ControlEventType.KeyDown:
    case ControlEventType.KeyUp:
      return { key: String(p.key ?? ''), code: String(p.code ?? '') };
    case ControlEventType.Text:
      return { text: String(p.text ?? '').slice(0, 1024) };
    case ControlEventType.KeyframeRequest:
      return {};
    case ControlEventType.ListWindows:
      return {};
    case ControlEventType.CloseWindow:
      // HWNDs are 32-bit values; keep the signed passthrough so high-bit
      // pointers survive the roundtrip (Java posts WM_CLOSE by value)
      return { hwnd: p.hwnd | 0 };
    case ControlEventType.SetQuality:
      return {
        fps: p.fps == null ? undefined : Math.max(1, Math.min(60, p.fps | 0)),
        quality: p.quality == null ? undefined : Math.max(1, Math.min(100, p.quality | 0)),
        maxWidth: p.maxWidth == null ? undefined : Math.max(320, Math.min(7680, p.maxWidth | 0)),
      };
    default:
      throw new Error(`unknown control event type: ${type}`);
  }
}

/**
 * Control packet: u8 type, u16 count, per event:
 * u8 eventType, u32 timestampMs, u16 payloadLen, JSON utf8 payload.
 *
 * Coalescing policy (relay/agent side): consecutive MouseMove events may be
 * collapsed to the latest one; every other event must be delivered in order.
 *
 * @param {Array<{type:number, timestampMs?:number, payload:object}>} events
 */
export function encodeControl(events) {
  const parts = [];
  let total = 3;
  for (const ev of events) {
    const body = Buffer.from(JSON.stringify(normalizeEvent(ev.type, ev.payload)), 'utf8');
    if (body.length > 0xffff) throw new Error('control event payload too large');
    parts.push(body);
    total += 7 + body.length;
  }
  const out = Buffer.allocUnsafe(total);
  out.writeUInt8(PacketType.Control, 0);
  out.writeUInt16BE(events.length, 1);
  let off = 3;
  for (let i = 0; i < events.length; i++) {
    out.writeUInt8(events[i].type, off);
    out.writeUInt32BE((events[i].timestampMs >>> 0) || 0, off + 1);
    out.writeUInt16BE(parts[i].length, off + 5);
    out.set(parts[i], off + 7);
    off += 7 + parts[i].length;
  }
  return out;
}

/**
 * @param {Buffer|Uint8Array} buf
 * @returns {Array<{type:number, timestampMs:number, payload:object}>}
 */
export function decodeControl(buf) {
  if (buf.length < 3 || buf[0] !== PacketType.Control) throw new Error('not a control packet');
  const count = buf.readUInt16BE(1);
  const events = [];
  let off = 3;
  for (let i = 0; i < count; i++) {
    if (off + 7 > buf.length) throw new Error('truncated control event');
    const type = buf.readUInt8(off);
    const timestampMs = buf.readUInt32BE(off + 1);
    const len = buf.readUInt16BE(off + 5);
    off += 7;
    if (off + len > buf.length) throw new Error('truncated control payload');
    const payload = JSON.parse(buf.subarray(off, off + len).toString('utf8'));
    off += len;
    events.push({ type, timestampMs, payload });
  }
  return events;
}

/**
 * Coalesce a pending control queue: collapse runs of MouseMove into the
 * latest event, keep everything else in order.
 * @param {Array<{type:number, timestampMs:number, payload:object}>} events
 */
export function coalesceMouseMoves(events) {
  const out = [];
  for (const ev of events) {
    const last = out[out.length - 1];
    if (ev.type === ControlEventType.MouseMove && last && last.type === ControlEventType.MouseMove) {
      out[out.length - 1] = ev;
    } else {
      out.push(ev);
    }
  }
  return out;
}

/**
 * Trim an overflowing control queue from the head without orphaning
 * down/up pairs: if the oldest kept event is an Up whose Down was dropped,
 * the Up is dropped too — the gesture is cancelled cleanly instead of
 * releasing a button that was never pressed (or worse, leaving it pressed).
 *
 * @param {Array} events queue oldest-first
 * @param {number} maxSize
 * @returns {{events:Array, dropped:number}}
 */
export function trimControlQueue(events, maxSize) {
  if (events.length <= maxSize) return { events, dropped: 0 };
  let dropped = events.length - maxSize;
  let kept = events.slice(dropped);
  let guard = 8;
  while (guard-- > 0 && kept.length > 0 && isOrphanUp(kept[0])) {
    kept = kept.slice(1);
    dropped++;
  }
  return { events: kept, dropped };
}

function isOrphanUp(ev) {
  // an Up is only an orphan when it is the OLDEST kept event: its Down
  // necessarily preceded it in wire order and was therefore trimmed away
  return ev.type === ControlEventType.MouseUp || ev.type === ControlEventType.KeyUp;
}
