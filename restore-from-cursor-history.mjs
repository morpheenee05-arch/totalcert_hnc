import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const historyRoot = path.join(
  process.env.APPDATA || "",
  "Cursor",
  "User",
  "History"
);
const root = "C:\\Users\\konon\\Desktop\\RustNative";

function decodeResource(resource) {
  if (!resource || !resource.startsWith("file:///")) return null;
  let p = decodeURIComponent(resource.slice("file://".length));
  if (p.startsWith("/")) p = p.slice(1);
  p = p.replace(/\//g, "\\");
  const low = p.toLowerCase();
  if (low.includes("\\rustnative\\")) return p;
  if (low.includes("\\desktop\\cloudflare\\")) {
    return p.replace(/Desktop\\cloudflare/i, "Desktop\\RustNative\\cloudflare");
  }
  return null;
}

const picks = new Map();

for (const dir of fs.readdirSync(historyRoot, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  const folder = path.join(historyRoot, dir.name);
  const metaPath = path.join(folder, "entries.json");
  if (!fs.existsSync(metaPath)) continue;
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  } catch {
    continue;
  }
  const target = decodeResource(meta.resource);
  if (!target) continue;
  const entries = meta.entries;
  if (!Array.isArray(entries) || entries.length === 0) continue;
  const latest = entries.reduce((a, b) =>
    (b.timestamp || 0) > (a.timestamp || 0) ? b : a
  );
  const src = path.join(folder, latest.id);
  if (!fs.existsSync(src)) continue;
  const prev = picks.get(target);
  if (!prev || latest.timestamp > prev.ts) {
    picks.set(target, { src, ts: latest.timestamp || 0 });
  }
}

let n = 0;
for (const [dest, { src }] of picks) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  n++;
}

console.log(`Restored from Cursor History: ${n} files -> ${root}`);