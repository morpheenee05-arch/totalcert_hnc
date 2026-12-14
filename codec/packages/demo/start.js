import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RelayServer } from '@rdk/relay';
import { Agent, CallbackCapturer } from '@rdk/agent';
import { SimScreen } from './sim-screen.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT ?? 8080;
const TOKEN = process.env.RDK_TOKEN ?? '';
const ENCODER = process.env.RDK_ENCODER ?? 'auto'; // auto | jpeg | h264
const FPS = Number(process.env.RDK_FPS ?? 20);

// expose the browser viewer library through the demo's static dir
const publicDir = path.join(__dirname, 'public');
const vendorDir = path.join(publicDir, 'vendor');
fs.mkdirSync(vendorDir, { recursive: true });
for (const f of ['remote-viewer.js', 'h264-decoder.js', 'protocol-browser.js']) {
  fs.copyFileSync(path.join(__dirname, '..', 'viewer', 'src', f), path.join(vendorDir, f));
}

const relay = new RelayServer({
  port: PORT,
  tokens: TOKEN ? [TOKEN] : undefined,
  staticDir: publicDir,
  logger: console,
});
await relay.listen();
console.log(`[demo] relay + viewer page: http://localhost:${PORT}/`);

const screen = new SimScreen(960, 540);

const agent = new Agent({
  relayUrl: `http://localhost:${PORT}`,
  clientId: 'demo-machine',
  token: TOKEN || undefined,
  capturer: new CallbackCapturer(() => screen.capture()),
  injector: {
    setCaptureSize() {},
    async inject(events) {
      screen.handleInput(events);
      for (const ev of events) console.log('[demo] input <-', ev.type, JSON.stringify(ev.payload));
    },
  },
  encoder: ENCODER,
  encoderOpts: { maxWidth: 1280, quality: 70, fps: FPS },
  fps: FPS,
  logger: console,
});

await agent.start();
console.log(`[demo] sim agent started: clientId=demo-machine, encoder=${ENCODER}, fps=${FPS}`);
console.log('[demo] open the page, click the canvas — ripples are rendered by the agent');
