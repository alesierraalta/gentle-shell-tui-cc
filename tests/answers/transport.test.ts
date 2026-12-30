// The inbox takes a request only as gentle-pi's takes its actions: private, fresh, ours, once.
import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { answer, ANSWERS, pi, read, SID } from "./harness.ts";

const root = (agentDir: string) => join(agentDir, "desktop", "pi-command-center-answers");
const inbox = (agentDir: string) => join(root(agentDir), SID, "inbox");

async function asking() {
  const session = pi();
  await session.start();
  const { result } = await session.open();
  return { session, result, view: read(session.agentDir) };
}

const request = (overrides: object = {}) =>
  JSON.stringify({ schema: "pi-command-center.answer/v1", id: "r1", sessionId: SID, toolCallId: "call-1", answers: ANSWERS, createdAt: new Date().toISOString(), ...overrides });

test("folders are 0700 and the note 0600", async () => {
  const { session } = await asking();
  const mode = (path: string) => lstatSync(path).mode & 0o777;
  for (const dir of [join(session.agentDir, "desktop"), root(session.agentDir), inbox(session.agentDir)]) assert.equal(mode(dir), 0o700, dir);
  assert.equal(mode(join(root(session.agentDir), `${SID}.json`)), 0o600);
  await session.shutdown();
});

test("a well made request written by hand is applied once and removed", async () => {
  const { session, result } = await asking();
  writeFileSync(join(inbox(session.agentDir), "r1.json"), request(), { mode: 0o600 });
  assert.equal((await result).details.cancelled, false);
  assert.equal(existsSync(join(inbox(session.agentDir), "r1.json")), false);
  await session.shutdown();
});

const HOSTILE: Array<[string, (dir: string, outside: string) => void]> = [
  ["readable by others", (dir) => { writeFileSync(join(dir, "r1.json"), request()); chmodSync(join(dir, "r1.json"), 0o644); }],
  ["a symbolic link", (dir, outside) => { writeFileSync(outside, request(), { mode: 0o600 }); symlinkSync(outside, join(dir, "r1.json")); }],
  ["a hard link", (dir, outside) => { writeFileSync(outside, request(), { mode: 0o600 }); linkSync(outside, join(dir, "r1.json")); }],
  ["too large", (dir) => writeFileSync(join(dir, "r1.json"), request({ padding: "x".repeat(40_000) }), { mode: 0o600 })],
  ["older than a minute", (dir) => writeFileSync(join(dir, "r1.json"), request({ createdAt: new Date(Date.now() - 61_000).toISOString() }), { mode: 0o600 })],
  ["for another session", (dir) => writeFileSync(join(dir, "r1.json"), request({ sessionId: "other" }), { mode: 0o600 })],
  ["for another call", (dir) => writeFileSync(join(dir, "r1.json"), request({ toolCallId: "call-0" }), { mode: 0o600 })],
  ["named unlike its id", (dir) => writeFileSync(join(dir, "r2.json"), request(), { mode: 0o600 })],
];
for (const [what, plant] of HOSTILE) {
  test(`a request ${what} is not applied`, async () => {
    const { session } = await asking();
    plant(inbox(session.agentDir), join(session.agentDir, "outside.json"));
    await sleep(500);
    assert.equal(session.screens[0]!.closed(), false);
    await session.shutdown();
  });
}

test("a folder others can enter is not used, on either side", async () => {
  const session = pi();
  mkdirSync(root(session.agentDir), { recursive: true, mode: 0o700 });
  chmodSync(root(session.agentDir), 0o755);
  await session.start();
  await session.open();
  assert.deepEqual(readdirSync(root(session.agentDir)), []);
  await session.shutdown();

  const open = await asking();
  chmodSync(inbox(open.session.agentDir), 0o755);
  assert.equal((await answer(open.view, ANSWERS)).status, "unavailable");
  await open.session.shutdown();
});

test("a linked folder is not used", async () => {
  const session = pi();
  const elsewhere = join(session.agentDir, "elsewhere");
  mkdirSync(elsewhere, { mode: 0o700 });
  mkdirSync(join(session.agentDir, "desktop"), { mode: 0o700 });
  symlinkSync(elsewhere, root(session.agentDir));
  await session.start();
  await session.open();
  assert.deepEqual(readdirSync(elsewhere), []);
  await session.shutdown();
});

test("a request not taken in time is taken back", async () => {
  const { session, view } = await asking();
  assert.deepEqual(await answer(view, ANSWERS, "call-1", { timeoutMs: 1, pollMs: 1 }), { status: "timeout", retracted: true });
  assert.equal(session.screens[0]!.closed(), false);
  await session.shutdown();
});
