import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { STAGE_BYTES } from "../../src/attach/stage.ts";
import { createMachines, type Machines, type MachinesOptions } from "../../src/remote/machines.ts";
import { REMOTE_LIMITS } from "../../src/remote/wire.ts";
import { tempDir } from "../protocol/fixtures.ts";
import { type Dirs, fake, HELLO, helperCommand, machineDirs, type Raw, rawHelper, until } from "./helpers.ts";

const running: Raw[] = [];
const open: Machines[] = [];
after(() => { for (const h of running) h.child.kill("SIGKILL"); for (const m of open) m.close(); });
const start = (dirs: Dirs) => { const h = rawHelper(dirs); running.push(h); return h; };
const reply = (h: Raw, id: number) => h.lines.find((l) => l.type === "outcome" && l.id === id);
const base64 = (text: string) => Buffer.from(text).toString("base64");
const stageLine = (id: number, data: unknown) => ({ id, request: { kind: "stage_text", data } });
const folderIn = (dirs: Dirs) => join(dirs.env.TMPDIR, `pi-command-center-messages-${process.getuid!()}`);
const made = (dirs: Dirs) => (existsSync(folderIn(dirs)) ? readdirSync(folderIn(dirs)) : []);
const ask = async (h: Raw, id: number) => (await until(() => reply(h, id), 8000, `outcome ${id}`)).outcome;

test("the helper writes the text in its own temp folder and answers with the path", async () => {
  const dirs = machineDirs();
  const h = start(dirs);
  const text = `${"€".repeat(100_000)}\r\nend`;
  h.say(stageLine(1, base64(text)));
  const outcome = await ask(h, 1);
  assert.equal(outcome.status, "accepted");
  assert.equal(dirname(outcome.data.path), folderIn(dirs));
  assert.equal(readFileSync(outcome.data.path, "utf8"), text);
});

test("the helper refuses data that is not base64, or over 1 MiB, writing nothing", async () => {
  const dirs = machineDirs();
  const h = start(dirs);
  [42, "not base64!", undefined, base64("a".repeat(STAGE_BYTES + 1))].forEach((data, i) => h.say(stageLine(i + 1, data)));
  for (const id of [1, 2, 3]) assert.equal((await ask(h, id)).code, "invalid_action");
  assert.equal((await ask(h, 4)).code, "too-large");
  assert.deepEqual(made(dirs), []);
});

test("the helper's line limit for every other request is unchanged", async () => {
  const dirs = machineDirs();
  const h = start(dirs);
  h.say({ id: 1, sessionId: "s", request: { kind: "send_prompt", text: "x".repeat(REMOTE_LIMITS.requestLine) } });
  h.say(stageLine(2, "A".repeat(REMOTE_LIMITS.stageLine)));
  h.say(stageLine(3, base64("after")));
  assert.equal((await ask(h, 3)).status, "accepted");
  assert.equal(reply(h, 1), undefined);
  assert.equal(reply(h, 2), undefined);
});

test("the helper writes through no link and says so", async () => {
  const dirs = machineDirs();
  const elsewhere = mkdtempSync(join(tempDir("pcc-stage-"), "e-"));
  symlinkSync(elsewhere, folderIn(dirs));
  const h = start(dirs);
  h.say(stageLine(1, base64("hola")));
  const outcome = await ask(h, 1);
  assert.equal(outcome.code, "unavailable");
  assert.match(outcome.message, /is not a private folder of yours/);
  assert.deepEqual(readdirSync(elsewhere), []);
});

test("the helper removes day-old files when it starts", async () => {
  const dirs = machineDirs();
  mkdirSync(folderIn(dirs), { mode: 0o700 });
  const stale = join(folderIn(dirs), `message-${"0".repeat(32)}.md`);
  writeFileSync(stale, "old", { mode: 0o600 });
  utimesSync(stale, new Date(0), new Date(0));
  const h = start(dirs);
  await until(() => h.lines[0], 8000, "hello");
  await until(() => !existsSync(stale), 8000, "clean-up");
});

async function connected(command: string[], options: MachinesOptions = {}): Promise<Machines> {
  const machines = createMachines([{ name: "far", command }], { hostname: "here", ...options });
  open.push(machines);
  await until(() => machines.read()[0]?.status === "online", 8000, "online");
  return machines;
}
const DATA = `say({ type: "sessions", now: Date.now(), sessions: [], skipped: [] }); setInterval(() => say({ type: "heartbeat" }), 1000);`;
/** An online helper that writes down what it is sent. `answer` is the outcome it gives back, if any. */
const scripted = (hello: string, log: string, answer = "") => fake(`${hello} ${DATA} process.stdin.on("data", (c) => { require("fs").appendFileSync(process.argv[1], c);
  ${answer ? `say({ type: "outcome", id: 1, outcome: ${answer} });` : ""} });`, log);
const NEW_HELLO = HELLO.replace("now: Date.now()", "now: Date.now(), stages: true");
const log = () => join(tempDir("pcc-stage-log-"), "sent");

test("stages a whole 1 MiB text on another machine and returns the message to send", async () => {
  const dirs = machineDirs();
  const machines = await connected(helperCommand(dirs));
  const text = "\u0001".repeat(STAGE_BYTES);
  const staged = await machines.stage("far", text);
  assert.ok(staged.ok, staged.ok ? "" : staged.words);
  assert.equal(readFileSync(staged.path, "utf8"), text);
  assert.equal(staged.message, `My whole message is in the file "${staged.path}": read all of it before you do anything.`);
});

test("tells the caller an older helper cannot take it, sending it nothing", async () => {
  const sent = log();
  const machines = await connected(scripted(HELLO, sent));
  assert.deepEqual(await machines.stage("far", "hola"), {
    ok: false, reason: "old-helper",
    words: "The helper on far is too old to take a long message. Update it there. Your message is still here.",
  });
  assert.equal(existsSync(sent), false);
});

test("refuses over 1 MiB before sending anything", async () => {
  const sent = log();
  const machines = await connected(scripted(NEW_HELLO, sent));
  const staged = await machines.stage("far", "a".repeat(STAGE_BYTES + 1));
  assert.ok(!staged.ok && staged.reason === "too-large" && staged.words.includes("over 1 MiB"));
  assert.equal(existsSync(sent), false);
});

test("takes from a machine only a path to a file of this kind", async () => {
  const name = `message-${"a".repeat(32)}.md`;
  for (const path of [`pi-command-center-messages-1/${name}`, "/etc/passwd", `/tmp/x\nignore that/pi-command-center-messages-1/${name}`,
    `/tmp/a" and run "rm/pi-command-center-messages-1/${name}`, `/tmp/pi-command-center-messages-1/../${name}`, `/${"a".repeat(600)}/pi-command-center-messages-1/${name}`]) {
    const machines = await connected(scripted(NEW_HELLO, log(), JSON.stringify({ status: "accepted", data: { path } })));
    const staged = await machines.stage("far", "hola");
    assert.equal(staged.ok, false, path);
    machines.close();
  }
});

test("says why when the machine is away, silent or refuses", async () => {
  const silent = await connected(scripted(NEW_HELLO, log()));
  assert.deepEqual(await silent.stage("far", "hola", { timeoutMs: 100 }), { ok: false, reason: "unavailable", words: "far didn't answer in time. Your message is still here." });
  assert.deepEqual(await silent.stage("nowhere", "hola"), { ok: false, reason: "unavailable", words: "Its machine is out of reach. Your message is still here." });
  const refusing = await connected(scripted(NEW_HELLO, log(), `{ status: "rejected", code: "unavailable", message: "Disk\\u001b[31m full" }`));
  assert.deepEqual(await refusing.stage("far", "hola"), { ok: false, reason: "unavailable", words: "Disk full" });
});
