import fs from "node:fs";
import readline from "node:readline";

const transcript =
  "C:\\Users\\konon\\.grok\\agent-host-daemon\\projects\\c-Users-konon-Desktop-RustNative\\agent-transcripts\\5adf64e3-888b-409f-ad95-e10ebd1ef2bb\\5adf64e3-888b-409f-ad95-e10ebd1ef2bb.jsonl";

const hits = [];

const rl = readline.createInterface({
  input: fs.createReadStream(transcript, { encoding: "utf8" }),
  crlfDelay: Infinity,
});

for await (const line of rl) {
  if (!line.includes("CommandPoller.java")) continue;
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    continue;
  }
  for (const item of obj.message?.content || []) {
    if (item.type !== "tool_use") continue;
  const input = item.input;
  if (!input) continue;
  const path = (input.path || "").replace(/\\/g, "/");
  if (!path.toLowerCase().includes("commandpoller.java")) continue;
  const chunk = input.new_string || input.contents || "";
  if (chunk.includes("execute(RemoteCommand") || chunk.includes("case \"fs_list\"")) {
    hits.push({ len: chunk.length, hasHvnc: chunk.includes("hvnc_start"), hasSsUpd: chunk.includes("screenshare_update"), chunk });
  }
  }
}

hits.sort((a, b) => b.len - a.len);
for (const h of hits.slice(0, 8)) {
  console.error(h.len, "hvnc=" + h.hasHvnc, "ssUpd=" + h.hasSsUpd);
}
const idx = Number(process.argv[2] || 0);
const best = hits[idx] || hits[0];
if (best) process.stdout.write(best.chunk);
else console.error("nothing found");