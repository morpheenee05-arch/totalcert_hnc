import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeVideo, decodeVideo,
  encodeTiles, decodeTiles,
  encodeMeta, decodeMeta,
  encodeControl, decodeControl,
  coalesceMouseMoves, trimControlQueue,
  normalizeEvent,
  PacketType, VideoCodec, VideoFlags, ControlEventType,
} from '../src/index.js';

test('video packet round-trip', () => {
  const payload = Buffer.from([1, 2, 3, 4, 5]);
  const buf = encodeVideo({
    codec: VideoCodec.H264, width: 1280, height: 720,
    seq: 42, timestampMs: 123456, flags: VideoFlags.Keyframe, payload,
  });
  assert.equal(buf[0], PacketType.Video);
  assert.equal(buf.length, 15 + 5);
  const dec = decodeVideo(buf);
  assert.equal(dec.codec, VideoCodec.H264);
  assert.equal(dec.width, 1280);
  assert.equal(dec.height, 720);
  assert.equal(dec.seq, 42);
  assert.equal(dec.timestampMs, 123456);
  assert.equal(dec.keyframe, true);
  assert.deepEqual(Buffer.from(dec.payload), payload);
});

test('decodeVideo rejects non-video', () => {
  assert.throws(() => decodeVideo(Buffer.from([0x99, 1, 2, 3])));
});

test('tiles round-trip', () => {
  const tiles = [
    { x: 0, y: 0, w: 128, h: 128, data: Buffer.alloc(10, 7) },
    { x: 128, y: 256, w: 64, h: 32, data: Buffer.from('hello') },
  ];
  const buf = encodeTiles(128, tiles);
  const dec = decodeTiles(buf);
  assert.equal(dec.tileSize, 128);
  assert.equal(dec.tiles.length, 2);
  assert.deepEqual(dec.tiles[1].x, 128);
  assert.deepEqual(dec.tiles[1].y, 256);
  assert.equal(Buffer.from(dec.tiles[1].data).toString(), 'hello');
});

test('decodeTiles rejects truncated data', () => {
  const buf = encodeTiles(128, [{ x: 0, y: 0, w: 1, h: 1, data: Buffer.alloc(100) }]);
  assert.throws(() => decodeTiles(buf.subarray(0, buf.length - 10)));
});

test('meta round-trip', () => {
  const buf = encodeMeta({ codec: 'h264', width: 1920, height: 1080, sps: 'ZmQ=', pps: 'aGk=' });
  const meta = decodeMeta(buf);
  assert.equal(meta.codec, 'h264');
  assert.equal(meta.sps, 'ZmQ=');
});

test('control round-trip preserves order and payloads', () => {
  const events = [
    { type: ControlEventType.MouseMove, timestampMs: 1, payload: { x: 0.5, y: 0.25 } },
    { type: ControlEventType.MouseDown, timestampMs: 2, payload: { x: 0.5, y: 0.25, button: 0 } },
    { type: ControlEventType.MouseUp, timestampMs: 3, payload: { x: 0.5, y: 0.25, button: 0 } },
    { type: ControlEventType.KeyDown, timestampMs: 4, payload: { key: 'a', code: 'KeyA' } },
    { type: ControlEventType.Text, timestampMs: 5, payload: { text: 'привет' } },
    { type: ControlEventType.Wheel, timestampMs: 6, payload: { x: 0.1, y: 0.2, dx: 0, dy: -120 } },
  ];
  const buf = encodeControl(events);
  assert.equal(buf[0], PacketType.Control);
  const dec = decodeControl(buf);
  assert.deepEqual(dec.map((e) => e.type), events.map((e) => e.type));
  assert.deepEqual(dec.map((e) => e.timestampMs), [1, 2, 3, 4, 5, 6]);
  assert.equal(dec[4].payload.text, 'привет');
  assert.equal(dec[5].payload.dy, -120);
});

test('normalizeEvent clamps coordinates and wheel', () => {
  const ev = normalizeEvent(ControlEventType.MouseMove, { x: 1.7, y: -2 });
  assert.deepEqual(ev, { x: 1, y: 0 });
  const wheel = normalizeEvent(ControlEventType.Wheel, { x: 0, y: 0, dx: 99999, dy: -99999 });
  assert.deepEqual([wheel.dx, wheel.dy], [4096, -4096]);
});

test('normalizeEvent rejects unknown type', () => {
  assert.throws(() => normalizeEvent(77, {}));
});

test('coalesceMouseMoves collapses runs, keeps order of the rest', () => {
  const mm = (x) => ({ type: ControlEventType.MouseMove, timestampMs: x, payload: { x: 0, y: 0 } });
  const down = { type: ControlEventType.MouseDown, timestampMs: 100, payload: { x: 0, y: 0, button: 0 } };
  const out = coalesceMouseMoves([mm(1), mm(2), mm(3), down, mm(4), mm(5)]);
  assert.equal(out.length, 3);
  assert.equal(out[0].timestampMs, 3);
  assert.equal(out[1], down);
  assert.equal(out[2].timestampMs, 5);
});

test('trimControlQueue: no trim needed', () => {
  const evs = [{ type: ControlEventType.MouseDown, payload: {} }, { type: ControlEventType.MouseUp, payload: {} }];
  const { events, dropped } = trimControlQueue(evs, 5);
  assert.equal(dropped, 0);
  assert.equal(events.length, 2);
});

test('trimControlQueue: cancels a half-dropped click instead of keeping an orphan Up', () => {
  const down = { type: ControlEventType.MouseDown, payload: { x: 0, y: 0, button: 0 } };
  const up = { type: ControlEventType.MouseUp, payload: { x: 0, y: 0, button: 0 } };
  const k1 = { type: ControlEventType.KeyDown, payload: { key: 'a', code: 'KeyA' } };
  const k2 = { type: ControlEventType.KeyDown, payload: { key: 'b', code: 'KeyB' } };
  // head trim drops `down`, leaving `up` oldest kept -> orphan, must be dropped too
  const { events, dropped } = trimControlQueue([down, up, k1, k2], 3);
  assert.equal(dropped, 2);
  assert.deepEqual(events, [k1, k2]);
});

test('trimControlQueue: keeps a complete pair intact', () => {
  const down = { type: ControlEventType.MouseDown, payload: {} };
  const up = { type: ControlEventType.MouseUp, payload: {} };
  const mm = { type: ControlEventType.MouseMove, payload: {} };
  const { events, dropped } = trimControlQueue([mm, mm, down, up], 2);
  assert.equal(dropped, 2);
  assert.deepEqual(events, [down, up]);
});
