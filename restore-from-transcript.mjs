import fs from "node:fs";
import readline from "node:readline";

const root = "C:\\Users\\konon\\Desktop\\RustNative";
const transcriptDir =
  "C:\\Users\\konon\\.cursor\\projects\\c-Users-konon-Desktop-RustNative\\agent-transcripts\\5adf64e3-888b-409f-ad95-e10ebd1ef2bb";

const files = new Map();
let writes = 0;
let replaces = 0;
let skippedReplace = 0;
let badLines = 0;

function normPath(p) {
  if (!p || typeof p !== "string") return null;
  const s = p.trim().replace(/\//g, "\\");
  const m = s.match(/RustNative\\(.+)$/i);
  if (m) return `${root}\\${m[1]}`;
  const c = s.match(/Desktop\\cloudflare\\(.+)$/i);
  if (c) return `${root}\\cloudflare\\${c[1]}`;
  if (s.toLowerCase().startsWith(root.toLowerCase())) return s;
  return null;
}

function replaceFirst(text, oldStr, newStr, all) {
  if (all) return text.split(oldStr).join(newStr);
  const idx = text.indexOf(oldStr);
  if (idx < 0) return null;
  return text.slice(0, idx) + newStr + text.slice(idx + oldStr.length);
}

function collectTranscripts(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of fs.readdirSync(d, { withFileTypes: true })) {
      const p = `${d}\\${name.name}`;
      if (name.isDirectory()) walk(p);
      else if (name.name.endsWith(".jsonl")) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

async function processFile(transcriptPath) {
  const rl = readline.createInterface({
    input: fs.createReadStream(transcriptPath, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
  if (!line.trim().startsWith("{")) continue;
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    badLines++;
    continue;
  }
  if (obj.role !== "assistant" || !obj.message?.content) continue;

  for (const item of obj.message.content) {
    if (item.type !== "tool_use" || !item.input) continue;
    const name = item.name;
    const inp = item.input;

    if (name === "Write" && inp.path && typeof inp.contents === "string") {
      const path = normPath(inp.path);
      if (!path) continue;
      files.set(path, inp.contents);
      writes++;
      continue;
    }

    if (name === "StrReplace" && inp.path) {
      const path = normPath(inp.path);
      if (!path) continue;
      const oldStr = inp.old_string ?? "";
      const newStr = inp.new_string ?? "";
      const all = !!inp.replace_all;
      let text = files.get(path);
      if (text === undefined && fs.existsSync(path)) {
        text = fs.readFileSync(path, "utf8");
      }
      if (text === undefined) {
        skippedReplace++;
        continue;
      }
      const updated = replaceFirst(text, oldStr, newStr, all);
      if (updated === null) {
        skippedReplace++;
        continue;
      }
      files.set(path, updated);
      replaces++;
    }
  }
  }
}

for (const transcript of collectTranscripts(transcriptDir)) {
  await processFile(transcript);
}

for (const [path, content] of files) {
  fs.mkdirSync(path.replace(/\\[^\\]+$/, ""), { recursive: true });
  fs.writeFileSync(path, content, "utf8");
}

console.log(
  `Restored ${files.size} files (writes=${writes}, replaceOk=${replaces}, replaceSkipped=${skippedReplace}, badLines=${badLines})`
);