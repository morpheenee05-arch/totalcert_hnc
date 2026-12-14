import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {
  BridgeServer, BridgeCapturer, BridgeInjector,
  PixelFormat, encodeFrame, encodeInjectAck, decodeBridgeControl,
} from '../src/index.js';
import { decodeControl, ControlEventType } from '@rdk/protocol';
import { Agent } from '@rdk/agent';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };

let bridge;
let port;

before(async () => {
  bridge = new BridgeServer({ port: 0, logger: quiet });
  const addr = await bridge.listen();
  port = addr.port;
});

after(async () => {
  await bridge.close();
});

/**
 * Fake platform process (a "Java peer"): handshakes, pushes frames,
 * receives control batches and acks them with artificial latency.
 */
class FakePeer {
  constructor(ackDelayMs = 0) {
    this.ackDelayMs = ackDelayMs;
    this.controlBatches = [];
    this.helloAck = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`ws://127.0.0.1:${port}`);
      this.ws.on('open', () => {
        this.ws.send(JSON.stringify({
          role: 'platform', version: 1, desktopId: 'hidden-1', pixelFormat: 'BGRA',
        }));
        resolve(this);
      });
      this.ws.on('message', (data, isBinary) => {
        if (isBinary) {
          const { batchSeq, controlPacket } = decodeBridgeControl(Buffer.from(data));
          const events = decodeControl(Buffer.from(controlPacket));
          this.controlBatches.push({ batchSeq, events });
          setTimeout(() => {
            if (this.ws.readyState === 1) this.ws.send(encodeInjectAck(batchSeq));
          }, this.ackDelayMs);
        } else {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'hello-ack') this.helloAck = msg;
        }
      });
      this.ws.on('error', reject);
    });
  }

  pushFrame(seq, width, height, fill, pixelFormat = PixelFormat.BGRA) {
    const payload = Buffer.alloc(width * height * 4);
    for (let i = 0; i < payload.length; i += 4) {
      payload[i] = fill; payload[i + 1] = 0; payload[i + 2] = 255 - fill; payload[i + 3] = 255;
    }
    this.ws.send(encodeFrame({ seq, width, height, pixelFormat, payload }));
  }

  close() {
    this.ws?.close();
  }
}

test('handshake + pushed BGRA frame reaches the capturer as RGBA', async () => {
  const peer = await new FakePeer().connect();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(peer.helloAck?.ok, true);
  assert.equal(bridge.hello.desktopId, 'hidden-1');

  const capturer = new BridgeCapturer(bridge);
  await capturer.start();
  peer.pushFrame(7, 4, 2, 100);

  const frame = await capturer.capture({ minSeq: 6 });
  assert.equal(frame.seq, 7);
  assert.equal(frame.width, 4);
  // BGRA (100, 0, 155) must arrive as RGBA (155, 0, 100)
  assert.equal(frame.data[0], 155);
  assert.equal(frame.data[2], 100);
  peer.close();
});

test('capture({minSeq}) long-polls until a newer frame is pushed', async () => {
  const peer = await new FakePeer().connect();
  const capturer = new BridgeCapturer(bridge, { waitTimeoutMs: 500 });
  await capturer.start();

  peer.pushFrame(1, 2, 1, 10);
  await capturer.capture();
  const pending = capturer.capture({ minSeq: 1 }); // waits: only seq 1 so far
  await new Promise((r) => setTimeout(r, 50));
  peer.pushFrame(2, 2, 1, 20);
  const frame = await pending;
  assert.equal(frame.seq, 2);
  peer.close();
});

test('control batches arrive at the peer ordered, with monotonically increasing batchSeq', async () => {
  const peer = await new FakePeer().connect();
  await new Promise((r) => setTimeout(r, 100));

  const injector = new BridgeInjector(bridge);
  const agent = new Agent({
    relayUrl: 'http://127.0.0.1:1', clientId: 'test', injector, logger: quiet,
  });

  const ev = (type, payload = {}) => ({ type, timestampMs: 1, payload });
  agent._onControl([ev(ControlEventType.MouseDown, { x: 0.2, y: 0.3, button: 0 })]);
  agent._onControl([ev(ControlEventType.MouseMove, { x: 0.4, y: 0.3 })]);
  agent._onControl([ev(ControlEventType.MouseUp, { x: 0.4, y: 0.3, button: 0 })]);
  agent._onControl([ev(ControlEventType.Text, { text: 'привет' })]);
  await agent.drainInput();
  await new Promise((r) => setTimeout(r, 150));

  assert.equal(peer.controlBatches.length, 4);
  assert.deepEqual(peer.controlBatches.map((b) => b.batchSeq), [1, 2, 3, 4]);
  assert.deepEqual(peer.controlBatches.map((b) => b.events[0].type), [
    ControlEventType.MouseDown, ControlEventType.MouseMove,
    ControlEventType.MouseUp, ControlEventType.Text,
  ]);
  assert.equal(peer.controlBatches[3].events[0].payload.text, 'привет');
  peer.close();
});

test('slow-acking peer: agent still serializes injects; ackLag reflects the lag', async () => {
  const peer = new FakePeer(100); // acks lag behind by 100ms each
  await peer.connect();
  await new Promise((r) => setTimeout(r, 100));

  const injector = new BridgeInjector(bridge);
  const agent = new Agent({
    relayUrl: 'http://127.0.0.1:1', clientId: 'test', injector, logger: quiet,
  });
  const ev = (type, payload = {}) => ({ type, timestampMs: 1, payload });

  const base = bridge._batchSeq; // seq counter is shared across suite tests
  for (let i = 0; i < 6; i++) {
    agent._onControl([ev(ControlEventType.KeyDown, { key: String(i), code: `Digit${i}` })]);
  }
  await agent.drainInput();
  await new Promise((r) => setTimeout(r, 100)); // let the peer's socket drain

  // all six batches delivered in order even though acks trail behind
  assert.equal(peer.controlBatches.length, 6);
  assert.deepEqual(
    peer.controlBatches.map((b) => b.batchSeq),
    [1, 2, 3, 4, 5, 6].map((n) => base + n),
  );
  assert.ok(bridge.ackLag > 0);

  await new Promise((r) => setTimeout(r, 200)); // let acks catch up
  assert.equal(bridge.ackLag, 0);
  peer.close();
});

test('capture size is pushed to the peer (capture-size message)', async () => {
  const peer = await new FakePeer().connect();
  await new Promise((r) => setTimeout(r, 100));
  let captureSizeMsg = null;
  peer.ws.on('message', (data, isBinary) => {
    if (!isBinary) {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'capture-size') captureSizeMsg = msg;
    }
  });
  const injector = new BridgeInjector(bridge);
  injector.setCaptureSize({ width: 1280, height: 720 });
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual({ width: captureSizeMsg.width, height: captureSizeMsg.height }, { width: 1280, height: 720 });
  peer.close();
});
