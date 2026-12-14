import fs from "node:fs";
import readline from "node:readline";

const p = process.argv[2];
const needle = process.argv[3];
const rl = readline.createInterface({ input: fs.createReadStream(p) });
for await (const line of rl) {
  if (!line.includes(needle)) continue;
  const i = line.indexOf(needle);
  console.log(JSON.parse(JSON.stringify(line.slice(i, i + 2500))));
}