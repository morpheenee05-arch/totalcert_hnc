import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cloudflareRoot = path.join(__dirname, '..');
const codecViewer = path.join(cloudflareRoot, '..', '..', 'codec', 'packages', 'viewer', 'src');
const outDir = path.join(cloudflareRoot, 'public', 'vendor', 'rdk');

// Plain copy only. The viewer core already includes the offline control
// queue and aspect-fit coordinate mapping — no string-replace patching.
// (The old patchRemoteViewer silently broke whenever core methods changed,
// producing `this._flushOutControl is not a function` on ws.onopen.)
const files = ['remote-viewer.js', 'h264-decoder.js', 'protocol-browser.js'];

fs.mkdirSync(outDir, { recursive: true });
for (const f of files) {
  const src = path.join(codecViewer, f);
  if (!fs.existsSync(src)) {
    console.warn(`[vendor-rdk] missing ${src} — is codec repo at ../../codec?`);
    continue;
  }
  fs.copyFileSync(src, path.join(outDir, f));
}
console.log('[vendor-rdk] copied viewer ESM to public/vendor/rdk/');
