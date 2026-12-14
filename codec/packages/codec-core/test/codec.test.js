import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffTiles, frameHash, JpegTileEncoder, AnnexBChunker, FfmpegH264Encoder } from '../src/index.js';
import { VideoCodec, VideoFlags, decodeTiles } from '@rdk/protocol';

function makeFrame(width, height, fill = (x, y) => [x % 256, y % 256, 128, 255]) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = fill(x, y);
      const o = (y * width + x) * 4;
      data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = a;
    }
  }
  return { data, width, height };
}

test('diffTiles: identical frames -> no tiles', () => {
  const f = makeFrame(64, 64);
  const { tiles, changedRatio } = diffTiles(f, f, 32);
  assert.equal(tiles.length, 0);
  assert.equal(changedRatio, 0);
});

test('diffTiles: change inside one tile only', () => {
  const a = makeFrame(64, 64);
  const b = makeFrame(64, 64);
  b.data[(10 * 64 + 40) * 4] = 255; // pixel (40,10) -> tile (32,0)
  const { tiles } = diffTiles(a, b, 32);
  assert.equal(tiles.length, 1);
  assert.deepEqual(tiles[0], { x: 32, y: 0, w: 32, h: 32 });
});

test('diffTiles: size mismatch -> all tiles', () => {
  const a = makeFrame(64, 64);
  const b = makeFrame(96, 64);
  const { changedRatio } = diffTiles(a, b, 32);
  assert.equal(changedRatio, 1);
});

test('frameHash changes with content', () => {
  const a = makeFrame(64, 64);
  const b = makeFrame(64, 64);
  assert.equal(frameHash(a), frameHash(b));
  b.data[123] ^= 0xff;
  assert.notEqual(frameHash(a), frameHash(b));
});

test('JpegTileEncoder: first frame is a full jpeg, identical second is skipped', async () => {
  const enc = new JpegTileEncoder({ tileSize: 32, quality: 70, maxWidth: 1024 });
  const f = makeFrame(64, 64);
  const r1 = await enc.encode(f);
  assert.equal(r1.packets.length, 1);
  assert.equal(r1.packets[0].codec, VideoCodec.Jpeg);
  assert.ok(r1.packets[0].flags & VideoFlags.FullFrame);
  assert.ok(r1.packets[0].payload.length > 100);

  const r2 = await enc.encode(f);
  assert.equal(r2.skipped, true);
  assert.equal(r2.packets.length, 0);
});

test('JpegTileEncoder: small change produces a tiles packet', async () => {
  const enc = new JpegTileEncoder({ tileSize: 32, quality: 70, maxWidth: 1024, skipIdentical: false });
  const a = makeFrame(64, 64);
  await enc.encode(a);
  const b = makeFrame(64, 64);
  b.data[(5 * 64 + 5) * 4] = 200;
  const r = await enc.encode(b);
  assert.equal(r.packets.length, 1);
  assert.equal(r.packets[0].codec, VideoCodec.JpegTiles);
  const { tiles } = decodeTiles(r.packets[0].payload);
  assert.deepEqual(tiles.map((t) => [t.x, t.y]), [[0, 0]]);
  assert.ok(tiles[0].data.length > 50); // real jpeg bytes
});

test('JpegTileEncoder: forceFull emits a full frame', async () => {
  const enc = new JpegTileEncoder({ tileSize: 32, maxWidth: 1024 });
  const f = makeFrame(64, 64);
  await enc.encode(f);
  const r = await enc.encode(f, { forceFull: true });
  assert.equal(r.packets[0].codec, VideoCodec.Jpeg);
  assert.ok(r.packets[0].flags & VideoFlags.Keyframe);
});

test('AnnexBChunker groups NALs into access units with keyframe flag', () => {
  const sc = Buffer.from([0, 0, 0, 1]);
  const nal = (type, body) => Buffer.concat([Buffer.from([type]), body]);
  // frame 1: AUD + SPS + PPS + IDR(first_mb=0); frame 2: AUD + slice(first_mb=0)
  const stream = Buffer.concat([
    sc, nal(9, Buffer.from([0x10])),
    sc, nal(7, Buffer.from([0x42, 0x00, 0x1f])),
    sc, nal(8, Buffer.from([0xce])),
    sc, nal(5, Buffer.from([0x80, 1, 2, 3])), // first_mb_in_slice = 0 (ue(0) = '1')
    sc, nal(9, Buffer.from([0x10])),
    sc, nal(1, Buffer.from([0x80, 9, 9])),
  ]);
  const c = new AnnexBChunker();
  const aus = c.feed(stream);
  const rest = c.flush();
  const all = [...aus, ...rest].filter((a) => a.hasVcl);
  assert.equal(all.length, 2);
  assert.equal(all[0].keyframe, true);
  assert.equal(all[1].keyframe, false);
  assert.ok(all[0].sps);
  assert.ok(all[0].pps);
});

test('AnnexBChunker survives stream split across chunks', () => {
  const sc = Buffer.from([0, 0, 0, 1]);
  const nal = (type, body) => Buffer.concat([Buffer.from([type]), body]);
  const stream = Buffer.concat([
    sc, nal(9, Buffer.from([0x10])), sc, nal(5, Buffer.from([0x80, 1])),
    sc, nal(9, Buffer.from([0x10])), sc, nal(1, Buffer.from([0x80, 2])),
  ]);
  const c = new AnnexBChunker();
  const out = [];
  for (let i = 0; i < stream.length; i += 3) {
    out.push(...c.feed(stream.subarray(i, i + 3)));
  }
  out.push(...c.flush());
  assert.equal(out.filter((a) => a.hasVcl).length, 2);
});

test('FfmpegH264Encoder.isAvailable returns a boolean', async () => {
  const ok = await FfmpegH264Encoder.isAvailable();
  assert.equal(typeof ok, 'boolean');
});
