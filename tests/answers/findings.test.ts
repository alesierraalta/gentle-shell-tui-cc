// One test per finding of the independent verification of 3169f87.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { createAnswerHost } from "../../src/answers/host.ts";
import { notePath, sessionDir } from "../../src/answers/spool.ts";
import { tempDir } from "../protocol/fixtures.ts";
import { answer, ANSWERS, GENTLE_PI, PARAMS, pi, read, SID } from "./harness.ts";

const request = (id: string, overrides: object = {}) =>
  JSON.stringify({ schema: "pi-command-center.answer/v1", id, sessionId: SID, toolCallId: "call-1", answers: ANSWERS, createdAt: new Date().toISOString(), ...overrides });
const put = (agentDir: string, id: string, body: string) => writeFileSync(join(sessionDir(agentDir, SID), "inbox", `${id}.json`), body, { mode: 0o600 });

async function asking() {
  const session = pi();
  await session.start();
  const { result } = await session.open();
  return { session, result, view: read(session.agentDir) };
}

// 1. Untrusted JSON read inside the timer.
test("a request whose fields are not what they claim is dropped, and the next one is applied", async () => {
  const { session, result } = await asking();
  const trap = { toString: 1, valueOf: 1 };
  ["createdAt", "schema", "id", "sessionId", "toolCallId", "answers"].forEach((field, i) => put(session.agentDir, `a${i}`, request(`a${i}`, { [field]: trap })));
  put(session.agentDir, "b0", request("b0", { answers: [{ options: trap }, { options: [trap] }] }));
  put(session.agentDir, "b1", request("b1", { answers: [{ text: trap }, { options: { length: 1 } }] }));
  await sleep(500);
  assert.equal(session.screens[0]!.closed(), false);
  put(session.agentDir, "c0", request("c0"));
  assert.equal((await result).details.cancelled, false);
  await session.shutdown();
});

test("nothing thrown while applying a request leaves the timer", async () => {
  const agentDir = tempDir("pcc-answers-");
  const host = createAnswerHost(agentDir, SID);
  host.open("call-1", PARAMS.questions, () => { throw new Error("the list is broken"); }, () => true);
  put(agentDir, "a0", request("a0"));
  await sleep(500);
  let rows = 0;
  host.open("call-1", PARAMS.questions, (given) => { rows = given.length; return true; }, () => true);
  put(agentDir, "a1", request("a1"));
  await sleep(500);
  assert.equal(rows, 2);
  host.dispose();
});

// 2. The agent's own tools are kept out of gentle-pi's desktop folder, so ours lives there.
const guard = `${GENTLE_PI}/extensions/gentle-ai.ts`;
test("gentle-pi's real guard covers every file of the inbox, and its real sweeps leave them", { skip: existsSync(guard) ? false : `gentle-pi not found at ${GENTLE_PI}` }, async () => {
  const { isDesktopActionPathOn } = (await import(guard)) as { isDesktopActionPathOn(value: string, options: object): boolean };
  const { session } = await asking();
  const dir = sessionDir(session.agentDir, SID);
  const note = notePath(session.agentDir, SID);
  put(session.agentDir, "kept", request("kept", { toolCallId: "other" }));
  for (const path of [note, dir, join(dir, "inbox", "x.json"), join(dir, "outbox", "x.json")]) {
    assert.equal(isDesktopActionPathOn(path, { platform: process.platform, home: homedir(), homes: [session.agentDir] }), true, path);
  }
  const later = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const actions = (await import(`${GENTLE_PI}/lib/desktop-feed-actions.ts`)) as { sweepDesktopActionOrphans(agentDir: string, keep: string, now: number): void };
  const store = (await import(`${GENTLE_PI}/lib/desktop-feed-store.ts`)) as { sweepDesktopFeedOrphans(agentDir: string, keep: string, now: number): void };
  actions.sweepDesktopActionOrphans(session.agentDir, "another", later);
  store.sweepDesktopFeedOrphans(session.agentDir, "another", later);
  assert.equal(statSync(note).isFile(), true);
  assert.equal(statSync(join(dir, "outbox")).isDirectory(), true);
  await session.shutdown();
});

// 3. A folder that cannot be cleared.
for (const stuck of [["x"], ["inbox", "x"]]) {
  test(`an undeletable ${stuck.join("/")} never breaks the terminal's list`, async () => {
    const session = pi();
    await session.start();
    const folder = join(sessionDir(session.agentDir, SID), ...stuck);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, "f"), "", { mode: 0o600 });
    chmodSync(folder, 0o500);
    try {
      const { result } = await session.open();
      assert.equal(session.screens.length, 1);
      session.screens[0]!.component.done({ cancelled: true, answers: [] });
      assert.deepEqual((await result).details, { cancelled: true, answers: [] });
      await session.shutdown();
    } finally { chmodSync(folder, 0o700); }
  });
}

// 4. The next question must not take the last one's reply away.
test("an applied answer is still reported accepted when the next question opens first", async () => {
  const { session, result, view } = await asking();
  const sent = answer(view, ANSWERS, "call-1", { timeoutMs: 3000, pollMs: 400 });
  await result;
  await session.open(undefined, PARAMS, { id: "call-2" });
  assert.deepEqual(await sent, { status: "accepted", data: {} });
  await session.shutdown();
});

test("a reply nobody read is cleared by a later question once it is too old to be waited for", async () => {
  const session = pi();
  await session.start();
  const outbox = join(sessionDir(session.agentDir, SID), "outbox");
  await session.open();
  const old = join(outbox, "old.json");
  writeFileSync(old, "{}", { mode: 0o600 });
  utimesSync(old, new Date(Date.now() - 61_000), new Date(Date.now() - 61_000));
  session.screens[0]!.component.done({ cancelled: true, answers: [] });
  await session.open(undefined, PARAMS, { id: "call-2" });
  assert.deepEqual(readdirSync(outbox), []);
  await session.shutdown();
});

// 5. Own words reach the model and the screen.
test("own words with terminal control or direction characters are refused", async () => {
  const { session, view } = await asking();
  for (const character of ["\u009b", "‮", "⁦", "\u007f", "\u001b", "\t", "\n", "\r"]) {
    const outcome = await answer(view, [{ text: `a${character}b` }, { options: [0] }]);
    assert.equal(outcome.status, "rejected", JSON.stringify(character));
  }
  assert.equal(session.screens[0]!.closed(), false);
  await session.shutdown();
});

// 6. Repeated session_start must dispose previous host/wrap and clear running before re-wrapping.
test("repeated session_start disposes previous AnswerHost and never double-wraps ui.custom", async () => {
  const session = pi();
  await session.start();
  await session.open(undefined, PARAMS, { id: "call-1" });
  assert.equal(existsSync(notePath(session.agentDir, SID)), true);
  assert.equal(existsSync(sessionDir(session.agentDir, SID)), true);
  // Switch to a second session without session_shutdown in between.
  const secondId = "sess-2";
  session.manager.newSession({ id: secondId });
  session.manager.appendCustomEntry("test.earlier", {});
  await session.start();
  // Previous host was disposed: its note and spool directory are gone.
  assert.equal(existsSync(notePath(session.agentDir, SID)), false);
  assert.equal(existsSync(sessionDir(session.agentDir, SID)), false);
  // Opening a question on the new session works cleanly (stale running entry from sess-1 was cleared).
  const { result } = await session.open(undefined, PARAMS, { id: "call-2" });
  const view = read(session.agentDir, "call-2", PARAMS, secondId);
  assert.equal(view.question!.full, true);
  assert.deepEqual(await answer(view, ANSWERS, "call-2"), { status: "accepted", data: {} });
  assert.equal((await result).details.cancelled, false);
  // Shutdown restores the original ui.custom (proving no double-wrap occurred).
  await session.shutdown();
  assert.equal(session.ui.custom, session.custom);
  // Switching from TUI to non-TUI on repeated session_start also unwraps and disposes.
  await session.start();
  assert.notEqual(session.ui.custom, session.custom);
  session.ctx.mode = "rpc";
  await session.start();
  assert.equal(session.ui.custom, session.custom);
  assert.equal(existsSync(sessionDir(session.agentDir, secondId)), false);
});
