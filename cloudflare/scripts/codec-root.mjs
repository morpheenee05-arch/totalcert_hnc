import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cloudflareRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Resolve codec repo root for panel scripts.
 * Layouts:
 *   jbootstrap/cloudflare + jbootstrap/codec  -> ../codec
 *   RustNative/cloudflare + RustNative/codec  -> ../codec
 *   RustNative/cloudflare + Desktop/codec     -> ../../codec (legacy)
 */
export function resolveCodecRoot() {
  const fromEnv = (process.env.CODEC_ROOT || '').trim();
  const candidates = [
    fromEnv,
    path.join(cloudflareRoot, '..', 'codec'),
    path.join(cloudflareRoot, '..', '..', 'codec'),
  ].filter(Boolean);
  for (const root of candidates) {
    const marker = path.join(root, 'packages', 'viewer', 'src', 'remote-viewer.js');
    if (fs.existsSync(marker)) return path.resolve(root);
  }
  return path.resolve(candidates[0] || path.join(cloudflareRoot, '..', 'codec'));
}