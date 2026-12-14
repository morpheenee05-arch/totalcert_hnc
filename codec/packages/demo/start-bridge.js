import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { RelayServer } from '@rdk/relay';
import { Agent } from '@rdk/agent';
import {
  BridgeServer, BridgeCapturer, BridgeInjector,
  encodeFrame, encodeInjectAck, decodeBridgeControl, PixelFormat,
} from '@rdk/agent-bridge';
import { decodeControl } from '@rdk/protocol';
import { SimScreen } from './sim-screen.js';

/**
 * Bridge demo: same architecture as a split Node + external-platform setup.
 *
 *   Node:  relay + agent (encode, WS to relay) + bridge server
 *   "Java": fake platform peer — pushes frames with artificial capture
 *           latency, applies input with artificial inject latency
 *
 * Even with a slow peer, click/key ordering is preserved by the agent's
 * serialized inject queue — the exact scenario that used to break when
 * inject() was fire-and-forget.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT ?? 8081;
const CAPTURE_DELAY_MS = Number(process.env.RDK_CAPTURE_DELAY ?? 80);
const INJECT_DELAY_MS = Number(process.env.RDK_INJECT_DELAY ?? 60);
const PEER_PORT = Number(process.env.RDK_BRIDGE_PORT ?? 0); // 0 = auto

const publicDir = path.join(__dirname, 'public');
const vendorDir = path.join(publicDir, 'vendor');
fs.mkdirSync(vendorDir, { recursive: true });
for (const f of ['remote-viewer.js', 'h264-decoder.js', 'protocol-browser.js']) {
  fs.copyFileSync(path.join(__dirname, '..', 'viewer', 'src', f), path.join(vendorDir, f));
}

const relay = new RelayServer({ port: PORT, staticDir: publicDir, logger: console });
await relay.listen();
console.log(`[demo-bridge] relay + viewer page: http://localhost:${PORT}/`);

const bridge = new BridgeServer({ port: PEER_PORT, logger: console });
const bridgeAddr = await bridge.listen();
console.log(`[demo-bridge] platform bridge: ws://127.0.0.1:${bridgeAddr.port}`);

const agent = new Agent({
  relayUrl: `http://localhost:${PORT}`,
  clientId: 'bridge-machine',
  capturer: new BridgeCapturer(bridge),
  injector: new BridgeInjector(bridge),
  encoder: 'jpeg',
  encoderOpts: { maxWidth: 1280, quality: 70 },
  fps: 20,
  logger: console,
});
await agent.start();

// -------- fake "Java" platform peer --------

const screen = new SimScreen(960, 540);
let seq = 0;

const peer = new WebSocket(`ws://127.0.0.1:${bridgeAddr.port}`);
peer.on('open', () => {
  peer.send(JSON.stringify({ role: 'platform', version: 1, desktopId: 'hidden-demo', pixelFormat: 'RGBA' }));
});
peer.on('message', (data, isBinary) => {
  if (!isBinary) return;
  const { batchSeq, controlPacket } = decodeBridgeControl(Buffer.from(data));
  const events = decodeControl(Buffer.from(controlPacket));
  // artificial platform-side latency, like PostMessage over HTTP/JNI
  setTimeout(() => {
    screen.handleInput(events);
    for (const ev of events) console.log('[peer] input <-', ev.type, JSON.stringify(ev.payload));
    if (peer.readyState === 1) peer.send(encodeInjectAck(batchSeq));
  }, INJECT_DELAY_MS);
});

// pushed frames with artificial capture latency
setInterval(async () => {
  if (peer.readyState !== 1) return;
  await new Promise((r) => setTimeout(r, CAPTURE_DELAY_MS));
  const frame = await screen.capture();
  peer.send(encodeFrame({
    seq: ++seq, width: frame.width, height: frame.height,
    pixelFormat: PixelFormat.RGBA, payload: frame.data,
  }));
}, 50);

console.log(`[demo-bridge] fake peer: capture delay ${CAPTURE_DELAY_MS}ms, inject delay ${INJECT_DELAY_MS}ms`);
console.log('[demo-bridge] open the page with ?clientId=bridge-machine — clicks/keys stay ordered despite the slow peer');
