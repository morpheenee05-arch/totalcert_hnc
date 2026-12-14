import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { RelayServer } from '../src/index.js';
import { encodeVideo, encodeMeta, encodeControl, decodeControl, VideoCodec, VideoFlags, ControlEventType, PacketType } from '@rdk/protocol';

let relay;
let port;

before(async () => {
  relay = new RelayServer({ port: 0, tokens: ['t1'], logger: { info() {}, warn() {}, error() {}, debug() {} } });
  const addr = await relay.listen(0, '127.0.0.1');
  port = addr.port;
});

after(async () => {
  await relay.close();
});

const wsUrl = (role, clientId, token = 't1') =>
  `ws://127.0.0.1:${port}/ws/${role}?clientId=${clientId}&token=${token}`;

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

test('rejects wrong token', async () => {
  await assert.rejects(connect(wsUrl('agent', 'x', 'bad')));
});

test('video flows agent -> viewer; control flows viewer -> agent in order', async () => {
  const agent = await connect(wsUrl('agent', 'm1'));
  const viewer = await connect(wsUrl('viewer', 'm1'));

  const viewerGot = [];
  viewer.on('message', (data, isBinary) => isBinary && viewerGot.push(Buffer.from(data)));
  const agentGot = [];
  agent.on('message', (data, isBinary) => isBinary && agentGot.push(Buffer.from(data)));

  agent.send(encodeMeta({ codec: 'jpeg-tiles', width: 100, height: 100 }));
  agent.send(encodeVideo({
    codec: VideoCodec.Jpeg, flags: VideoFlags.FullFrame | VideoFlags.Keyframe,
    width: 100, height: 100, seq: 1, timestampMs: 1, payload: Buffer.from('jpeg-bytes'),
  }));

  viewer.send(encodeControl([
    { type: ControlEventType.MouseMove, payload: { x: 0.5, y: 0.5 } },
    { type: ControlEventType.MouseDown, payload: { x: 0.5, y: 0.5, button: 0 } },
    { type: ControlEventType.MouseUp, payload: { x: 0.5, y: 0.5, button: 0 } },
  ]));

  await new Promise((r) => setTimeout(r, 300));

  const videos = viewerGot.filter((b) => b[0] === PacketType.Video);
  const metas = viewerGot.filter((b) => b[0] === PacketType.Meta);
  assert.equal(videos.length, 1);
  assert.equal(metas.length, 1);
  assert.equal(videos[0].subarray(15).toString(), 'jpeg-bytes');

  const controls = agentGot.filter((b) => b[0] === PacketType.Control);
  assert.equal(controls.length, 1);
  const events = decodeControl(controls[0]);
  assert.deepEqual(events.map((e) => e.type), [
    ControlEventType.MouseMove, ControlEventType.MouseDown, ControlEventType.MouseUp,
  ]);

  agent.close();
  viewer.close();
});

test('new viewer immediately gets meta + last full frame', async () => {
  const agent = await connect(wsUrl('agent', 'm2'));
  agent.send(encodeMeta({ codec: 'jpeg-tiles', width: 50, height: 50 }));
  agent.send(encodeVideo({
    codec: VideoCodec.Jpeg, flags: VideoFlags.FullFrame, width: 50, height: 50,
    seq: 1, timestampMs: 1, payload: Buffer.from('last-frame'),
  }));
  await new Promise((r) => setTimeout(r, 150));

  // attach the listener before the handshake completes: the relay replays
  // meta + last frame immediately on upgrade, and those frames must not
  // slip past a listener attached only after 'open'
  const got = [];
  const viewer = await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl('viewer', 'm2'));
    ws.on('message', (data, isBinary) => isBinary && got.push(Buffer.from(data)));
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
  await new Promise((r) => setTimeout(r, 300));

  assert.ok(got.some((b) => b[0] === PacketType.Meta));
  assert.ok(got.some((b) => b[0] === PacketType.Video && b.subarray(15).toString() === 'last-frame'));

  agent.close();
  viewer.close();
});

test('HTTP fallback serves the latest jpeg frame', async () => {
  const agent = await connect(wsUrl('agent', 'm3'));
  agent.send(encodeVideo({
    codec: VideoCodec.Jpeg, flags: VideoFlags.FullFrame, width: 10, height: 10,
    seq: 1, timestampMs: 5, payload: Buffer.from('fake-jpeg'),
  }));
  await new Promise((r) => setTimeout(r, 150));

  const res = await fetch(`http://127.0.0.1:${port}/api/frame/m3`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
  assert.equal(res.headers.get('x-width'), '10');
  assert.equal(await res.text(), 'fake-jpeg');

  agent.close();
});

test('HTTP input fallback forwards events to the agent', async () => {
  const agent = await connect(wsUrl('agent', 'm4'));
  const got = [];
  agent.on('message', (data, isBinary) => isBinary && got.push(Buffer.from(data)));

  const res = await fetch(`http://127.0.0.1:${port}/api/input/m4?token=t1`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ events: [{ type: ControlEventType.KeyDown, payload: { key: 'a', code: 'KeyA' } }] }),
  });
  assert.equal(res.status, 200);
  await new Promise((r) => setTimeout(r, 200));

  const controls = got.filter((b) => b[0] === PacketType.Control);
  assert.equal(controls.length, 1);
  assert.equal(decodeControl(controls[0])[0].payload.code, 'KeyA');

  agent.close();
});

test('/api/clients requires auth and lists sessions', async () => {
  const unauth = await fetch(`http://127.0.0.1:${port}/api/clients`);
  assert.equal(unauth.status, 401);

  const agent = await connect(wsUrl('agent', 'm5'));
  const res = await fetch(`http://127.0.0.1:${port}/api/clients?token=t1`);
  assert.equal(res.status, 200);
  const list = await res.json();
  assert.ok(list.some((s) => s.clientId === 'm5' && s.agentOnline));
  agent.close();
});
