import fs from "node:fs";
import readline from "node:readline";

const DEFAULT_TRANSCRIPT =
  "C:\\Users\\konon\\.cursor\\projects\\c-Users-konon-Desktop-RustNative\\agent-transcripts\\5adf64e3-888b-409f-ad95-e10ebd1ef2bb\\5adf64e3-888b-409f-ad95-e10ebd1ef2bb.jsonl";
const a2 = process.argv[2] || "";
const a3 = process.argv[3] || "";
const a4 = process.argv[4] || "";
const outPath = a4 || (a3.includes("\\") || a3.includes("/") ? a3 : "");
const wantRaw = a4 ? a3 : a2.includes(".jsonl") ? a3 : a2 || a3;
const transcript = a2.includes(".jsonl") ? a2 : DEFAULT_TRANSCRIPT;
const want = wantRaw.replace(/\\/g, "/").toLowerCase();

let best = null;

const rl = readline.createInterface({
  input: fs.createReadStream(transcript, { encoding: "utf8" }),
  crlfDelay: Infinity,
});

for await (const line of rl) {
  const low = line.toLowerCase();
  if (!low.includes('"write"') || !low.includes(want)) continue;
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    continue;
  }
  for (const item of obj.message?.content || []) {
    if (item.type !== "tool_use" || item.name !== "Write") continue;
    const p = (item.input?.path || "").replace(/\\/g, "/").toLowerCase();
    if (!p.includes(want)) continue;
    best = item.input.contents;
  }
}

if (!best) {
  console.error("Not found:", want);
  process.exit(1);
}
if (outPath) {
  fs.mkdirSync(outPath.replace(/[\\/][^\\/]+$/, ""), { recursive: true });
  fs.writeFileSync(outPath, best, "utf8");
  console.log("Wrote", outPath, best.length, "chars");
} else {
  process.stdout.write(best);
}