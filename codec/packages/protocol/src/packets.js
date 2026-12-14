/**
 * Binary packet framing for the remote-desktop protocol.
 *
 * All packets start with a 1-byte type. Multi-byte integers are big-endian.
 *
 * Video  (0x01): u8 type, u8 codec, u8 flags, u16 width, u16 height,
 *                u32 seq, u32 timestampMs, payload
 * Meta   (0x02): u8 type, JSON utf8  { codec, width, height, sps?, pps?, fps? }
 * Stats  (0x03): u8 type, JSON utf8  relay -> agent feedback
 * Control(0x10): u8 type, u16 count, then per event:
 *                u8 eventType, u32 timestampMs, u16 payloadLen, JSON utf8 payload
 */

export const PacketType = Object.freeze({
  Video: 0x01,
  Meta: 0x02,
  Stats: 0x03,
  Control: 0x10,
});

export const VideoCodec = Object.freeze({
  Jpeg: 0,
  JpegTiles: 1,
  H264: 2,
});

export const VideoFlags = Object.freeze({
  Keyframe: 1 << 0,
  FullFrame: 1 << 1,
});

const VIDEO_HEADER_LEN = 15;

/**
 * @param {{codec:number, width:number, height:number, seq:number, timestampMs:number, flags?:number, payload:Buffer|Uint8Array}} frame
 * @returns {Buffer}
 */
export function encodeVideo(frame) {
  const payload = frame.payload;
  const out = Buffer.allocUnsafe(VIDEO_HEADER_LEN + payload.length);
  out.writeUInt8(PacketType.Video, 0);
  out.writeUInt8(frame.codec, 1);
  out.writeUInt8(frame.flags ?? 0, 2);
  out.writeUInt16BE(frame.width, 3);
  out.writeUInt16BE(frame.height, 5);
  out.writeUInt32BE(frame.seq >>> 0, 7);
  out.writeUInt32BE((frame.timestampMs >>> 0) || 0, 11);
  out.set(payload, VIDEO_HEADER_LEN);
  return out;
}

/**
 * @param {Buffer|Uint8Array} buf
 */
export function decodeVideo(buf) {
  if (buf.length < VIDEO_HEADER_LEN || buf[0] !== PacketType.Video) {
    throw new Error('not a video packet');
  }
  return {
    codec: buf[1],
    flags: buf[2],
    keyframe: (buf[2] & VideoFlags.Keyframe) !== 0,
    fullFrame: (buf[2] & VideoFlags.FullFrame) !== 0,
    width: buf.readUInt16BE(3),
    height: buf.readUInt16BE(5),
    seq: buf.readUInt32BE(7),
    timestampMs: buf.readUInt32BE(11),
    payload: buf.subarray(VIDEO_HEADER_LEN),
  };
}

/**
 * Tiles payload: u16 tileSize, u16 count, per tile:
 * u16 x, u16 y, u16 w, u16 h, u32 len, jpeg bytes.
 * @param {number} tileSize
 * @param {Array<{x:number,y:number,w:number,h:number,data:Buffer|Uint8Array}>} tiles
 */
export function encodeTiles(tileSize, tiles) {
  let total = 4;
  for (const t of tiles) total += 12 + t.data.length;
  const out = Buffer.allocUnsafe(total);
  out.writeUInt16BE(tileSize, 0);
  out.writeUInt16BE(tiles.length, 2);
  let off = 4;
  for (const t of tiles) {
    out.writeUInt16BE(t.x, off);
    out.writeUInt16BE(t.y, off + 2);
    out.writeUInt16BE(t.w, off + 4);
    out.writeUInt16BE(t.h, off + 6);
    out.writeUInt32BE(t.data.length, off + 8);
    out.set(t.data, off + 12);
    off += 12 + t.data.length;
  }
  return out;
}

/**
 * @param {Buffer|Uint8Array} buf
 * @returns {{tileSize:number, tiles:Array<{x:number,y:number,w:number,h:number,data:Uint8Array}>}}
 */
export function decodeTiles(buf) {
  if (buf.length < 4) throw new Error('tiles payload too small');
  const tileSize = buf.readUInt16BE(0);
  const count = buf.readUInt16BE(2);
  const tiles = [];
  let off = 4;
  for (let i = 0; i < count; i++) {
    if (off + 12 > buf.length) throw new Error('truncated tile header');
    const x = buf.readUInt16BE(off);
    const y = buf.readUInt16BE(off + 2);
    const w = buf.readUInt16BE(off + 4);
    const h = buf.readUInt16BE(off + 6);
    const len = buf.readUInt32BE(off + 8);
    off += 12;
    if (off + len > buf.length) throw new Error('truncated tile data');
    tiles.push({ x, y, w, h, data: buf.subarray(off, off + len) });
    off += len;
  }
  return { tileSize, tiles };
}

/** @param {object} meta */
export function encodeMeta(meta) {
  return Buffer.concat([Buffer.from([PacketType.Meta]), Buffer.from(JSON.stringify(meta), 'utf8')]);
}

/** @param {Buffer|Uint8Array} buf */
export function decodeMeta(buf) {
  if (buf[0] !== PacketType.Meta) throw new Error('not a meta packet');
  return JSON.parse(buf.subarray(1).toString('utf8'));
}

/** @param {object} stats */
export function encodeStats(stats) {
  return Buffer.concat([Buffer.from([PacketType.Stats]), Buffer.from(JSON.stringify(stats), 'utf8')]);
}

/** @param {Buffer|Uint8Array} buf */
export function decodeStats(buf) {
  if (buf[0] !== PacketType.Stats) throw new Error('not a stats packet');
  return JSON.parse(buf.subarray(1).toString('utf8'));
}
