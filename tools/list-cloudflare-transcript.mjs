import fs from "node:fs";

const path =
  "C:/Users/konon/.cursor/projects/c-Users-konon-Desktop-RustNative/agent-transcripts/5adf64e3-888b-409f-ad95-e10ebd1ef2bb/5adf64e3-888b-409f-ad95-e10ebd1ef2bb.jsonl";
const writes = new Map();
for (const line of fs.readFileSync(path, "utf8").split("\n")) {
  if (!line.includes('"Write"') || !line.includes("cloudflare")) continue;
  const pm = line.match(/"path":\s*"([^"]*cloudflare[^"]+)"/);
  if (!pm) continue;
  const p = pm[1].replace(/\\/g, "/");
  if (!writes.has(p)) writes.set(p, 0);
  writes.set(p, writes.get(p) + 1);
}
console.log([...writes.keys()].sort().join("\n"));
console.log("\ntotal write paths:", writes.size);