// Another cc process: `node child.ts <agentDir> <action> [drafts JSON file]`.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createInterface } from "node:readline";
import { openDrafts, type SavedDrafts } from "../../src/drafts/store.ts";

const [agentDir, action, from] = process.argv.slice(2) as [string, string, string?];
const data = from ? (JSON.parse(fs.readFileSync(from, "utf8")) as SavedDrafts) : undefined;
const say = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
const die = () => process.kill(process.pid, "SIGKILL");
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const open = () => openDrafts(agentDir, (problem) => process.stderr.write(`${JSON.stringify(problem)}\n`));

if (action === "write" || action === "live") {
  const store = open();
  store.set(data!);
  store.flush();
  if (action === "live") { say("ready"); await lines.next(); }
} else if (action === "adopt") {
  say("ready");
  await lines.next();
  say(open().restored);
  // Stays alive, so what it took is a live process's while the others look.
  await lines.next();
} else if (action === "die-after-claim") {
  open();
  die();
} else if (action === "die-mid-write") {
  const store = open();
  store.set(data!);
  store.flush();
  fs.renameSync = die as unknown as typeof fs.renameSync;
  syncBuiltinESMExports();
  store.set({ box: { text: "never landed", to: null, bound: null }, messages: [] });
  store.flush();
}
process.exit(0);
