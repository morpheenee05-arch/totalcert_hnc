/**
 * One-shot deploy helper. Do not commit credentials.
 * Usage: node _deploy_tmp.mjs
 * Env: DEPLOY_HOST DEPLOY_USER DEPLOY_PASS DEPLOY_PATH
 */
import { Client } from "ssh2";
import { createReadStream, statSync, readdirSync, existsSync } from "node:fs";
import { join, relative, posix } from "node:path";
import { fileURLToPath } from "node:url";

const host = process.env.DEPLOY_HOST || "45.153.126.146";
const user = process.env.DEPLOY_USER || "root";
const pass = process.env.DEPLOY_PASS || "";
const remoteRoot = process.env.DEPLOY_PATH || "/opt/cloudflare";
const localRoot = fileURLToPath(new URL(".", import.meta.url));

if (!pass) {
  console.error("Set DEPLOY_PASS");
  process.exit(1);
}

const SKIP = new Set([
  "node_modules",
  "data",
  ".git",
  "_deploy_tmp.mjs",
  "cloudflare.tgz",
]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(name.name)) continue;
    if (name.name.startsWith(".") && name.name !== ".env.example") continue;
    const full = join(dir, name.name);
    if (name.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function exec(conn, cmd) {
  return new Promise((resolve, reject) => {
    conn.exec(cmd, (err, stream) => {
      if (err) return reject(err);
      let stdout = "";
      let stderr = "";
      stream.on("data", (d) => {
        stdout += d;
        process.stdout.write(d);
      });
      stream.stderr.on("data", (d) => {
        stderr += d;
        process.stderr.write(d);
      });
      stream.on("close", (code) => {
        if (code !== 0) reject(new Error(`exit ${code}: ${stderr || stdout}`));
        else resolve(stdout);
      });
    });
  });
}

function uploadFile(sftp, local, remote) {
  return new Promise((resolve, reject) => {
    sftp.fastPut(local, remote, (err) => (err ? reject(err) : resolve()));
  });
}

function mkdirp(sftp, dir) {
  return new Promise((resolve) => {
    sftp.mkdir(dir, { mode: 0o755 }, () => resolve());
  });
}

async function ensureRemoteDirs(sftp, files) {
  const dirs = new Set();
  for (const f of files) {
    const rel = relative(localRoot, f).split("\\").join("/");
    const parts = posix.dirname(rel).split("/");
    let cur = remoteRoot;
    for (const p of parts) {
      if (!p || p === ".") continue;
      cur = posix.join(cur, p);
      dirs.add(cur);
    }
  }
  const sorted = [...dirs].sort((a, b) => a.length - b.length);
  for (const d of sorted) await mkdirp(sftp, d);
}

const files = walk(localRoot);
console.log(`Uploading ${files.length} files → ${user}@${host}:${remoteRoot}`);

const conn = new Client();
await new Promise((resolve, reject) => {
  conn
    .on("ready", resolve)
    .on("error", reject)
    .connect({ host, port: 22, username: user, password: pass, readyTimeout: 30000 });
});

await exec(conn, `mkdir -p ${remoteRoot}`);

const sftp = await new Promise((resolve, reject) => {
  conn.sftp((err, s) => (err ? reject(err) : resolve(s)));
});

await ensureRemoteDirs(sftp, files);

let i = 0;
for (const local of files) {
  const rel = relative(localRoot, local).split("\\").join("/");
  const remote = posix.join(remoteRoot, rel);
  await uploadFile(sftp, local, remote);
  i++;
  if (i % 25 === 0 || i === files.length) {
    console.log(`  ${i}/${files.length}`);
  }
}

console.log("Building + restarting on server…");
await exec(
  conn,
  `cd ${remoteRoot} && (command -v node >/dev/null || true) && npm ci && npm run build && (pm2 restart panel || pm2 restart cloudflare || pm2 restart all || (PORT=9090 HOST=127.0.0.1 pm2 start dist/server/index.js --name panel && pm2 save))`
);

conn.end();
console.log("DONE");
