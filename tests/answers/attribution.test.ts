// An answer from outside is never the user's word to gentle-pi: no receipt, so no authority and no counter reset.
import assert from "node:assert/strict";
import fs, { existsSync, readdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { mock, test } from "node:test";
import { sessionDir } from "../../src/answers/spool.ts";
import { answer, ANSWERS, GENTLE_PI, PARAMS, pi, read, realTool, ROWS, SID, standIn, standInPackage, type Tool } from "./harness.ts";

const MARK = "pi-command-center.remote-answer";
const marks = (session: ReturnType<typeof pi>) => session.manager.getEntries().filter((e: any) => e.type === "custom" && e.customType === MARK);
/** Down and Enter; Space, two down, Space and Enter: the answer `ANSWERS` gives, typed in the terminal. */
const type = (list: any) => { for (const key of ["\x1b[B", "\r", " ", "\x1b[B", "\x1b[B", " ", "\r"]) list.handleInput(key); };

const real = await realTool("ask-user-question");

/** The real list with gentle-pi's real capture listening, as its auto permission runtime does. */
async function captured(options: Parameters<typeof pi>[0] = {}) {
  const { subscribeHumanAnswers } = (await import(`${GENTLE_PI}/lib/auto-permission-answers.ts`)) as { subscribeHumanAnswers(ctx: unknown, callback: (receipt: any) => void): () => void };
  const session = pi({ real: true, ...options });
  await session.start();
  const receipts: any[] = [];
  subscribeHumanAnswers(session.ctx, (receipt) => receipts.push(receipt.answer));
  const { result } = await session.open(real.tool as Tool);
  return { session, result, receipts, view: read(session.agentDir) };
}

test("an answer from outside reaches the model and gives gentle-pi no human receipt", { skip: real.skip }, async () => {
  const { session, result, receipts, view } = await captured();
  assert.deepEqual(await answer(view, ANSWERS), { status: "accepted", data: {} });
  assert.deepEqual((await result).details.answers, ROWS);
  assert.deepEqual(receipts, []);
  assert.equal(marks(session).length, 1);
  assert.deepEqual((marks(session)[0] as any).data, { toolCallId: "call-1" });
  await session.shutdown();
});

test("an answer typed in the terminal stays the user's, with the extension loaded", { skip: real.skip }, async () => {
  const { session, result, receipts } = await captured();
  type(session.screens[0]!.component);
  await result;
  assert.deepEqual(receipts, [{ kind: "option", text: "Blue" }, { kind: "multi", selected: ["Bell", "Flag"] }]);
  assert.equal(marks(session).length, 0);
  await session.shutdown();
});

const UNSURE: Array<[string, NonNullable<Parameters<typeof pi>[0]>["append"]]> = [
  ["the entry cannot be written", () => { throw new Error("disk full"); }],
  ["the entry is silently not written", () => {}],
  ["another extension writes on top of it", (manager, type, data) => { manager.appendCustomEntry(type, data); manager.appendCustomEntry("other.entry", {}); }],
  ["the session is moved back while it is written", (manager, type, data) => { const before = manager.getLeafId()!; manager.appendCustomEntry(type, data); manager.branch(before); }],
];
for (const [what, append] of UNSURE) {
  test(`when ${what}, the answer from outside is refused and the list stays the terminal's`, { skip: real.skip }, async () => {
    const { session, result, receipts, view } = await captured({ append });
    const outcome = await answer(view, ANSWERS);
    assert.equal(outcome.status === "rejected" && outcome.code, "not_attributable");
    assert.equal(session.screens[0]!.closed(), false);
    assert.deepEqual(receipts, []);
    assert.equal(read(session.agentDir).question!.full, undefined);
    type(session.screens[0]!.component);
    assert.deepEqual((await result).details.answers, ROWS);
    await session.shutdown();
  });
}

test("a gentle-pi whose files are not the audited ones is not answered from outside", async () => {
  for (const changed of ["extensions/ask-user-question.ts", "lib/auto-permission-answers.ts", "lib/auto-permission-runtime.ts"]) {
    const gentle = standInPackage();
    writeFileSync(join(gentle.root, changed), "changed");
    const session = pi({ gentle });
    await session.start();
    await session.open();
    assert.equal(read(session.agentDir).question!.full, undefined, changed);
    assert.equal(session.screens[0]!.closed(), false);
    await session.shutdown();
  }
  // Nor is any package this one has not audited, with the digests it ships.
  const session = pi({ gentle: { path: standInPackage().path } });
  await session.start();
  await session.open();
  assert.equal(read(session.agentDir).question!.full, undefined);
});

test("a reply its sender reads while old ones are cleared does not stop the next question", async () => {
  const session = pi();
  await session.start();
  await session.open();
  const outbox = join(sessionDir(session.agentDir, SID), "outbox");
  writeFileSync(join(outbox, "gone.json"), "{}", { mode: 0o600 });
  session.screens[0]!.component.done({ cancelled: true, answers: [] });
  const original = fs.lstatSync;
  mock.method(fs, "lstatSync", (path: string, ...rest: []) => {
    if (path.endsWith("gone.json") && existsSync(path)) fs.unlinkSync(path);
    return original(path, ...rest);
  });
  syncBuiltinESMExports();
  try {
    await session.open(standIn, PARAMS, { id: "call-2" });
    assert.equal(read(session.agentDir, "call-2").question!.full, true);
  } finally { mock.restoreAll(); syncBuiltinESMExports(); }
  await session.shutdown();
});

test("any other failure while clearing keeps the question in the terminal", async () => {
  const session = pi();
  await session.start();
  await session.open();
  const outbox = join(sessionDir(session.agentDir, SID), "outbox");
  writeFileSync(join(outbox, "locked.json"), "{}", { mode: 0o600 });
  session.screens[0]!.component.done({ cancelled: true, answers: [] });
  const original = fs.lstatSync;
  mock.method(fs, "lstatSync", (path: string, ...rest: []) => {
    if (path.endsWith("locked.json")) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    return original(path, ...rest);
  });
  syncBuiltinESMExports();
  try {
    await session.open(standIn, PARAMS, { id: "call-2" });
    assert.equal(read(session.agentDir, "call-2").question!.full, undefined);
    assert.deepEqual(readdirSync(outbox), ["locked.json"]);
  } finally { mock.restoreAll(); syncBuiltinESMExports(); }
  await session.shutdown();
});

test("an answer applied just before shutdown is reported as one that may have run", async () => {
  const session = pi();
  await session.start();
  const { result } = await session.open();
  const sent = answer(read(session.agentDir), ANSWERS, "call-1", { timeoutMs: 1500, pollMs: 600 });
  await result;
  await session.shutdown();
  await sleep(10);
  assert.deepEqual(await sent, { status: "timeout", retracted: false });
});
