/** Shared framing for agent ↔ panel reverse-proxy tunnel. */

export const OP_OPEN = 1;
export const OP_OPEN_OK = 2;
export const OP_OPEN_FAIL = 3;
export const OP_DATA = 4;
export const OP_CLOSE = 5;
export const OP_PING = 6;
export const OP_PONG = 7;

export function packOpen(streamId: number, host: string, port: number): Buffer {
  const hostBuf = Buffer.from(host, "utf8");
  const buf = Buffer.alloc(1 + 4 + 2 + hostBuf.length + 2);
  let o = 0;
  buf.writeUInt8(OP_OPEN, o++);
  buf.writeUInt32BE(streamId >>> 0, o);
  o += 4;
  buf.writeUInt16BE(hostBuf.length, o);
  o += 2;
  hostBuf.copy(buf, o);
  o += hostBuf.length;
  buf.writeUInt16BE(port & 0xffff, o);
  return buf;
}

export function packOpenOk(streamId: number): Buffer {
  const buf = Buffer.alloc(5);
  buf.writeUInt8(OP_OPEN_OK, 0);
  buf.writeUInt32BE(streamId >>> 0, 1);
  return buf;
}

export function packOpenFail(streamId: number, reason: string): Buffer {
  const msg = Buffer.from(reason.slice(0, 500), "utf8");
  const buf = Buffer.alloc(1 + 4 + 2 + msg.length);
  buf.writeUInt8(OP_OPEN_FAIL, 0);
  buf.writeUInt32BE(streamId >>> 0, 1);
  buf.writeUInt16BE(msg.length, 5);
  msg.copy(buf, 7);
  return buf;
}

export function packData(streamId: number, data: Buffer): Buffer {
  const buf = Buffer.alloc(5 + data.length);
  buf.writeUInt8(OP_DATA, 0);
  buf.writeUInt32BE(streamId >>> 0, 1);
  data.copy(buf, 5);
  return buf;
}

export function packClose(streamId: number): Buffer {
  const buf = Buffer.alloc(5);
  buf.writeUInt8(OP_CLOSE, 0);
  buf.writeUInt32BE(streamId >>> 0, 1);
  return buf;
}

export function packPing(): Buffer {
  return Buffer.from([OP_PING]);
}

export function packPong(): Buffer {
  return Buffer.from([OP_PONG]);
}

export interface ParsedPacket {
  op: number;
  streamId: number;
  host?: string;
  port?: number;
  reason?: string;
  data?: Buffer;
}

export function parsePacket(buf: Buffer): ParsedPacket | null {
  if (buf.length < 1) return null;
  const op = buf.readUInt8(0);
  if (op === OP_PING || op === OP_PONG) return { op, streamId: 0 };
  if (buf.length < 5) return null;
  const streamId = buf.readUInt32BE(1);
  if (op === OP_OPEN) {
    if (buf.length < 9) return null;
    const hostLen = buf.readUInt16BE(5);
    if (buf.length < 9 + hostLen) return null;
    const host = buf.subarray(7, 7 + hostLen).toString("utf8");
    const port = buf.readUInt16BE(7 + hostLen);
    return { op, streamId, host, port };
  }
  if (op === OP_OPEN_FAIL) {
    if (buf.length < 7) return null;
    const msgLen = buf.readUInt16BE(5);
    const reason = buf.subarray(7, 7 + msgLen).toString("utf8");
    return { op, streamId, reason };
  }
  if (op === OP_DATA) {
    return { op, streamId, data: buf.subarray(5) };
  }
  if (op === OP_OPEN_OK || op === OP_CLOSE) {
    return { op, streamId };
  }
  return { op, streamId };
}
