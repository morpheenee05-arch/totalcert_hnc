#!/usr/bin/env node
/**
 * RDK agent for jbootstrap: @rdk/agent + @rdk/agent-bridge (Java platform peer over WS).
 *
 * Usage:
 *   node run.mjs --clientId UUID --relay http://host:8091 [--token SECRET]
 *
 * Prints `@rdk-bridge-ready port=N` when the loopback bridge is listening (Java connects here).
 */
import { Agent } from '@rdk/agent';
import { BridgeServer, BridgeCapturer, BridgeInjector } from '@rdk/agent-bridge';
import { fileURLToPath } from 'node:url';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : '';
}

const clientId = arg('--clientId');
const relayUrl = arg('--relay');
const token = arg('--token') || process.env.RDK_TOKEN || '';

if (!clientId || !relayUrl) {
  console.error('Usage: node run.mjs --clientId ID --relay URL [--token T]');
  process.exit(1);
}

const bridgePort = Number(process.env.RDK_BRIDGE_PORT || 0);
const bridge = new BridgeServer({ port: bridgePort, logger: console });
const addr = await bridge.listen();
console.log(`@rdk-bridge-ready port=${addr.port}`);

const encoder = process.env.RDK_ENCODER || 'auto';
const fps = Number(process.env.RDK_FPS || 25);
const minFps = Number(process.env.RDK_MIN_FPS || 12);

const capturer = new BridgeCapturer(bridge, {
  waitTimeoutMs: Number(process.env.RDK_BRIDGE_CAPTURE_WAIT_MS || 250),
});
const injector = new BridgeInjector(bridge);

const agent = new Agent({
  relayUrl,
  clientId,
  token: token || undefined,
  capturer,
  injector,
  encoder,
  encoderOpts: {
    maxWidth: Number(process.env.RDK_MAX_WIDTH || 1280),
    quality: Number(process.env.RDK_JPEG_QUALITY || 70),
    tileSize: Number(process.env.RDK_TILE_SIZE || 128),
    fullFrameEvery: Number(process.env.RDK_FULL_FRAME_EVERY || 90),
    fps,
    ffmpegPath: process.env.FFMPEG_PATH,
  },
  fps,
  minFps,
  maxBufferedBytes: Number(process.env.RDK_MAX_BUFFERED || 2 * 1024 * 1024),
  adaptive: process.env.RDK_ADAPTIVE !== '0',
  reconnectDelayMs: Number(process.env.RDK_RECONNECT_MS || 1500),
  controlTraceFile: fileURLToPath(new URL('./agent-control-trace.log', import.meta.url)),
  logger: console,
});

await capturer.start();
await injector.start();
await agent.start();

// window list from the Java platform peer -> relay -> panel
bridge.onWindows = (windows) => agent.sendMeta({ type: 'windows', windows });
console.log(
  `[rdk-agent] clientId=${clientId} relay=${relayUrl} bridge=ws://127.0.0.1:${addr.port} encoder=${encoder}`,
);

const stop = async () => {
  await agent.stop();
  await bridge.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);