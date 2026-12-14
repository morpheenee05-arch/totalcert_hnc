/**
 * Wire format for the local platform bridge (127.0.0.1 WebSocket).
 *
 * Peer -> Node:
 *   text JSON  hello: {role:'platform', version:1, desktopId?, pixelFormat?:'RGBA'|'BGRA'}
 *   binary     frame (0x01): u8 type, u32be seq, u16be width, u16be height,
 *                            u8 pixelFormat (0=RGBA, 1=BGRA), payload w*h*4
 *   binary     injectAck (0x02): u8 type, u32be batchSeq
 *
 * Node -> Peer:
 *   text JSON  helloAck: {type:'hello-ack', ok:true}
 *   text JSON  captureSize: {type:'capture-size', width, height}
 *   binary     control (0x10): u8 type, u32be batchSeq, then a standard
 *              @rdk/protocol control packet (same bytes viewers send).
 *
 * Design notes:
 * - Frames are PUSHED by the platform process (Java GDI/PrintWindow, DXGI,
 *   etc.) — no polling. The capturer on the Node side keeps the latest seq
 *   and can long-poll for a newer one (capture({minSeq})).
 * - Control events reuse the exact @rdk/protocol binary format: one parser
 *   on the peer side, no JSON translation layer.
 * - batchSeq + injectAck let the Node side measure how far the peer lags
 *   behind without blocking the (serialized) inject pipeline.
 */

export const BridgeMsg = Object.freeze({
  Frame: 0x01,
  InjectAck: 0x02,
  Control: 0x10,
});

export const PixelFormat = Object.freeze({
  RGBA: 0,
  BGRA: 1,
});

const FRAME_HEADER_LEN = 10;

/**
 * @param {{seq:number, width:number, height:number, pixelFormat?:number, payload:Buffer|Uint8Array}} frame
 */
export function encodeFrame(frame) {
  const out = Buffer.allocUnsafe(FRAME_HEADER_LEN + frame.payload.length);
  out.writeUInt8(BridgeMsg.Frame, 0);
  out.writeUInt32BE(frame.seq >>> 0, 1);
  out.writeUInt16BE(frame.width, 5);
  out.writeUInt16BE(frame.height, 7);
  out.writeUInt8(frame.pixelFormat ?? PixelFormat.RGBA, 9);
  out.set(frame.payload, FRAME_HEADER_LEN);
  return out;
}

/**
 * @param {Buffer|Uint8Array} buf
 * @returns {{seq:number,width:number,height:number,pixelFormat:number,payload:Uint8Array}}
 */
export function decodeFrame(buf) {
  if (buf.length < FRAME_HEADER_LEN || buf[0] !== BridgeMsg.Frame) {
    throw new Error('not a bridge frame');
  }
  return {
    seq: buf.readUInt32BE(1),
    width: buf.readUInt16BE(5),
    height: buf.readUInt16BE(7),
    pixelFormat: buf.readUInt8(9),
    payload: buf.subarray(FRAME_HEADER_LEN),
  };
}

/** @param {number} batchSeq */
export function encodeInjectAck(batchSeq) {
  const out = Buffer.allocUnsafe(5);
  out.writeUInt8(BridgeMsg.InjectAck, 0);
  out.writeUInt32BE(batchSeq >>> 0, 1);
  return out;
}

/** @param {Buffer|Uint8Array} buf */
export function decodeInjectAck(buf) {
  if (buf.length < 5 || buf[0] !== BridgeMsg.InjectAck) throw new Error('not an inject ack');
  return { batchSeq: buf.readUInt32BE(1) };
}

/**
 * Wrap a protocol control packet with a bridge header carrying batchSeq.
 * @param {number} batchSeq
 * @param {Buffer} controlPacket bytes of @rdk/protocol encodeControl()
 */
export function encodeBridgeControl(batchSeq, controlPacket) {
  const out = Buffer.allocUnsafe(5 + controlPacket.length);
  out.writeUInt8(BridgeMsg.Control, 0);
  out.writeUInt32BE(batchSeq >>> 0, 1);
  out.set(controlPacket, 5);
  return out;
}

/**
 * @param {Buffer|Uint8Array} buf
 * @returns {{batchSeq:number, controlPacket:Uint8Array}}
 */
export function decodeBridgeControl(buf) {
  if (buf.length < 5 || buf[0] !== BridgeMsg.Control) throw new Error('not a bridge control');
  return { batchSeq: buf.readUInt32BE(1), controlPacket: buf.subarray(5) };
}

/** In-place BGRA <-> RGBA swap (R and B channels). */
export function bgraToRgba(buf) {
  for (let i = 0; i + 3 < buf.length; i += 4) {
    const r = buf[i];
    buf[i] = buf[i + 2];
    buf[i + 2] = r;
  }
  return buf;
}
