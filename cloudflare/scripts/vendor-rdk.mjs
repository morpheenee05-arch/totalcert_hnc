import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCodecRoot } from './codec-root.mjs';

const cloudflareRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const codecRoot = resolveCodecRoot();
const codecViewer = path.join(codecRoot, 'packages', 'viewer', 'src');
const outDir = path.join(cloudflareRoot, 'public', 'vendor', 'rdk');

const files = ['remote-viewer.js', 'h264-decoder.js', 'protocol-browser.js'];

fs.mkdirSync(outDir, { recursive: true });
for (const f of files) {
  const src = path.join(codecViewer, f);
  if (!fs.existsSync(src)) {
    console.warn(`[vendor-rdk] missing ${src} — set CODEC_ROOT or place codec next to cloudflare (../codec)`);
    continue;
  }
  fs.copyFileSync(src, path.join(outDir, f));
}
console.log(`[vendor-rdk] copied viewer ESM from ${codecRoot} -> public/vendor/rdk/`);