import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../src/index.js';
import { ControlEventType } from '@rdk/protocol';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };

function makeAgent(injector) {
  // no start(): _onControl is exercised directly, without a relay
  return new Agent({
    relayUrl: 'http://127.0.0.1:1',
    clientId: 'test',
    injector,
    logger: quiet,
  });
}

const ev = (type, payload = {}) => ({ type, timestampMs: 1, payload });

test('async injector calls are serialized and keep wire order', async () => {
  const calls = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const injector = {
    setCaptureSize() {},
    async inject(events) {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // random latency: without a serial queue later batches would finish first
      await new Promise((r) => setTimeout(r, 5 + Math.random() * 25));
      calls.push(events.map((e) => e.type));
      inFlight--;
    },
  };
  const agent = makeAgent(injector);

  agent._onControl([ev(ControlEventType.MouseMove, { x: 0.1, y: 0.1 })]);
  agent._onControl([ev(ControlEventType.MouseDown, { x: 0.1, y: 0.1, button: 0 })]);
  agent._onControl([ev(ControlEventType.KeyDown, { key: 'a', code: 'KeyA' })]);
  agent._onControl([ev(ControlEventType.MouseUp, { x: 0.1, y: 0.1, button: 0 })]);
  agent._onControl([ev(ControlEventType.KeyUp, { key: 'a', code: 'KeyA' })]);
  await agent.drainInput();

  assert.equal(maxInFlight, 1);
  assert.deepEqual(calls, [
    [ControlEventType.MouseMove],
    [ControlEventType.MouseDown],
    [ControlEventType.KeyDown],
    [ControlEventType.MouseUp],
    [ControlEventType.KeyUp],
  ]);
});

test('a failing injector does not break the queue for later batches', async () => {
  const calls = [];
  let failOnce = true;
  const injector = {
    async inject(events) {
      if (failOnce) {
        failOnce = false;
        throw new Error('bridge down');
      }
      calls.push(events.map((e) => e.type));
    },
  };
  const agent = makeAgent(injector);

  agent._onControl([ev(ControlEventType.MouseDown, { x: 0, y: 0, button: 0 })]);
  agent._onControl([ev(ControlEventType.MouseUp, { x: 0, y: 0, button: 0 })]);
  await agent.drainInput();

  assert.deepEqual(calls, [[ControlEventType.MouseUp]]);
  assert.equal(agent.stats.injectErrors, 1);
});

test('keyframe-request and set-quality never reach the injector', async () => {
  const calls = [];
  const injector = { async inject(events) { calls.push(events); } };
  const agent = makeAgent(injector);

  agent._onControl([ev(ControlEventType.KeyframeRequest)]);
  agent._onControl([ev(ControlEventType.SetQuality, { fps: 7 })]);
  await agent.drainInput();

  assert.equal(calls.length, 0);
  assert.equal(agent.fps, 7);
});

test('inject metrics are tracked', async () => {
  const injector = { async inject() { await new Promise((r) => setTimeout(r, 5)); } };
  const agent = makeAgent(injector);
  agent._onControl([ev(ControlEventType.MouseMove, { x: 0, y: 0 })]);
  agent._onControl([ev(ControlEventType.MouseMove, { x: 1, y: 1 })]);
  assert.ok(agent.stats.injectQueueDepth >= 1);
  await agent.drainInput();
  assert.equal(agent.stats.injectQueueDepth, 0);
  assert.ok(agent.stats.lastInjectMs >= 0);
});
