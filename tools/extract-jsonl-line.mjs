import fs from "node:fs";
import readline from "node:readline";

const transcript = process.argv[2];
const needle = process.argv[3] || "";
let n = 0;
const rl = readline.createInterface({
  input: fs.createReadStream(transcript, { encoding: "utf8" }),
  crlfDelay: Infinity,
});
for await (const line of rl) {
  if (!line.includes(needle)) continue;
  n++;
  const obj = JSON.parse(line);
  for (const item of obj.message?.content || []) {
    if (item.type !== "tool_use") continue;
    const in_ = item.input;
    if (!in_?.path?.toLowerCase().includes("commandpoller")) continue;
    console.error("tool", item.name, in_.path);
    const chunk = in_.contents || in_.new_string || "";
    if (chunk.startsWith("package ")) process.stdout.write(chunk);
  }
}
console.error("lines matched", n);