/**
 * Browser-side mirror of @rdk/protocol (no Buffer — DataView/TextEncoder only).
 * Keep the wire format in sync with packages/protocol/src/packets.js.
 */

export const PacketType = Object.freeze({ Video: 0x01, Meta: 0x02, Stats: 0x03, Control: 0x10 });
export const VideoCodec = Object.freeze({ Jpeg: 0, JpegTiles: 1, H264: 2 });
export const VideoFlags = Object.freeze({ Keyframe: 1, FullFrame: 2 });
export const ControlEventType = Object.freeze({
  MouseMove: 1, MouseDown: 2, MouseUp: 3, Wheel: 4,
  KeyDown: 5, KeyUp: 6, Text: 7, KeyframeRequest: 8, SetQuality: 9,
  ListWindows: 10, CloseWindow: 11,
});

/** @param {ArrayBuffer} buf */
export function decodeVideo(buf) {
  const dv = new DataView(buf);
  if (dv.byteLength < 15 || dv.getUint8(0) !== PacketType.Video) throw new Error('not a video packet');
  const flags = dv.getUint8(2);
  return {
    codec: dv.getUint8(1),
    flags,
    keyframe: (flags & VideoFlags.Keyframe) !== 0,
    fullFrame: (flags & VideoFlags.FullFrame) !== 0,
    width: dv.getUint16(3),
    height: dv.getUint16(5),
    seq: dv.getUint32(7),
    timestampMs: dv.getUint32(11),
    payload: new Uint8Array(buf, 15),
  };
}

/** @param {Uint8Array} buf */
export function decodeTiles(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tileSize = dv.getUint16(0);
  const count = dv.getUint16(2);
  const tiles = [];
  let off = 4;
  for (let i = 0; i < count; i++) {
    const x = dv.getUint16(off);
    const y = dv.getUint16(off + 2);
    const w = dv.getUint16(off + 4);
    const h = dv.getUint16(off + 6);
    const len = dv.getUint32(off + 8);
    off += 12;
    tiles.push({ x, y, w, h, data: buf.subarray(off, off + len) });
    off += len;
  }
  return { tileSize, tiles };
}

/** @param {ArrayBuffer} buf */
export function decodeMeta(buf) {
  return JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 1)));
}

const textEncoder = new TextEncoder();

/**
 * @param {Array<{type:number, timestampMs?:number, payload:object}>} events
 * @returns {ArrayBuffer}
 */
export function encodeControl(events) {
  const bodies = events.map((e) => textEncoder.encode(JSON.stringify(e.payload ?? {})));
  let total = 3;
  for (const b of bodies) total += 7 + b.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, PacketType.Control);
  dv.setUint16(1, events.length);
  let off = 3;
  for (let i = 0; i < events.length; i++) {
    dv.setUint8(off, events[i].type);
    dv.setUint32(off + 1, (events[i].timestampMs ?? Date.now()) >>> 0);
    dv.setUint16(off + 5, bodies[i].length);
    out.set(bodies[i], off + 7);
    off += 7 + bodies[i].length;
  }
  return out.buffer;
}
