// What a session was last asked and what it did lately, read from its transcript and received from other machines.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createTranscriptReader, readAllSessions, type SessionView } from "../../src/protocol/index.ts";
import { receivedRead } from "../../src/protocol/received.ts";
import { TRANSCRIPT_LIMITS } from "../../src/protocol/wire.ts";
import { PROTOCOL_VERSION } from "../../src/remote/wire.ts";
import { hubDirOf, publishTower, tempDir, towerSnapshot } from "./fixtures.ts";

const HOSTILE = "\u001b]0;pwn\u0007\u001b[31m‮⁦\u0007\u009b2J";
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]|pwn/;

const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const at = () => new Date(Date.now() - 1000).toISOString();
const entry = (message: object, extra: object = {}) => line({ type: "message", id: "e", timestamp: at(), ...extra, message });
const user = (content: unknown, extra?: object) => entry({ role: "user", content }, extra);
const calls = (content: object[], stopReason = "toolUse", extra?: object) => entry({ role: "assistant", stopReason, content }, extra);
const tool = (id: string, name: string, args: object) => ({ type: "toolCall", id, name, arguments: args });
const run = (id: string, command = id, extra?: object) => calls([tool(id, "bash", { command })], "toolUse", extra);
const result = (toolCallId: string, isError = false, extra?: object) => entry({ role: "toolResult", toolCallId, isError, content: [{ type: "text", text: "OUTPUT" }] }, extra);
const reply = (text: string, extra?: object) => calls([{ type: "text", text }], "stop", extra);
/** An entry's place in the conversation's tree. */
const under = (id: string, parentId: string | null) => ({ id, parentId });
const filler = () => user([{ type: "text", text: "" }, { type: "image", data: "x".repeat(TRANSCRIPT_LIMITS.tailBytes) }]);

function fleet(transcript: string | null, id = "web") {
  const agentDir = tempDir();
  const hubDir = hubDirOf(tempDir());
  publishTower(hubDir, towerSnapshot({ chat: [] }, id));
  const dir = join(agentDir, "sessions", "--work-app--");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `2026-12-28T09-00-00-000Z_${id}.jsonl`);
  if (transcript !== null) writeFileSync(path, transcript);
  const attach = createTranscriptReader({ agentDir, sessionDir: null });
  return { path, add: (more: string) => appendFileSync(path, more), read: (): SessionView => attach(readAllSessions({ agentDir: null, hubDir }).sessions)[0]! };
}
const recent = (transcript: string) => fleet(transcript).read().recent!;
const steps = (transcript: string) => recent(transcript).steps?.map((s) => `${s.text}|${s.state}`);

test("the last thing asked is the first text block of the latest user message", () => {
  assert.equal(recent(user("first") + reply("ok") + user([{ type: "text", text: "  the latest\nask  " }, { type: "text", text: "second block" }])).asked, "the latest\nask");
});

test("an ask is cut at 1000 characters", () => {
  const { asked } = recent(user("a".repeat(5000)));
  assert.equal(asked!.length, 1000);
  assert.ok(asked!.endsWith("…"));
});

test("an empty or image-only message leaves the previous ask", () => {
  assert.equal(recent(user("kept") + user([{ type: "image", data: "x" }]) + user("  ") + user([])).asked, "kept");
});

test("the subagent wake is not an ask, with or without its nonce", () => {
  const wake = "[System-generated Gentle Agents notification, not written by the user] Subagent output was delivered to this session above. Review it and continue.";
  assert.equal(recent(user("mine") + user(wake) + user(`${wake} [gentle-agents wake: 0f8fad5b-d9cb-469f-a165-70867728950e]`)).asked, "mine");
  assert.equal(recent(user(`${wake} and more`)).asked, `${wake} and more`);
});

test("the attached files block is removed, and names the files when there is nothing else", () => {
  assert.equal(recent(user("look at these\n\nAttached files:\n- /work/a.pdf\n- notes.txt\n")).asked, "look at these");
  assert.equal(recent(user("Attached files:\n- /up/1/report.pdf (on studio)\n- src\\main.rs")).asked, "report.pdf, main.rs");
  assert.equal(recent(user("Attached files:\n- a.pdf\nand then more")).asked, "Attached files:\n- a.pdf\nand then more");
});

test("Pi's expanded skill block is stripped from an ask", () => {
  const block = `<skill name="deploy" location="/skills/deploy/SKILL.md">\nReferences are relative to /skills/deploy.\n\nSKILL BODY\n</skill>`;
  assert.equal(recent(user(`${block}\n\nship it`)).asked, "ship it");
  assert.equal(recent(user("before") + user(block)).asked, "before");
});

test("the latest 6 tool calls are the steps, oldest first, and a new message keeps them", () => {
  const ran = Array.from({ length: 8 }, (_, i) => run(`c${i}`) + result(`c${i}`)).join("");
  assert.deepEqual(recent(ran + user("and now?")).steps!.map((s) => [s.id, s.text]), [2, 3, 4, 5, 6, 7].map((i) => [`c${i}`, `Bash c${i}`]));
});

test("a later result marks its step done or failed; without one it is running", () => {
  const f = fleet(run("a") + run("b") + run("c"));
  assert.deepEqual(f.read().recent!.steps!.map((s) => s.state), ["running", "running", "running"]);
  f.add(result("b", true) + result("a"));
  assert.deepEqual(f.read().recent!.steps!.map((s) => s.state), ["done", "failed", "running"]);
});

test("an unfinished step is dropped when no turn is running", () => {
  assert.deepEqual(steps(run("a") + result("a") + run("b") + reply("stopped")), ["Bash a|done"]);
  assert.equal(steps(run("b") + reply("stopped")), undefined);
});

test("steps are one line, named as GPUI names tools", () => {
  const named: Array<[string, object, string]> = [
    ["bash", { command: "npm   test\nnpm run build" }, "Bash npm test …"],
    ["edit", { path: "a.ts", oldText: "HIDDEN" }, "Edit a.ts"],
    ["write", { path: "b.ts", content: "HIDDEN" }, "Write b.ts"],
    ["read", { path: "c.ts" }, "Read c.ts"],
    ["grep", { pattern: "x+" }, "Grep x+"],
    ["find", { pattern: "*.ts" }, "Find *.ts"],
  ];
  const more: Array<[string, object, string]> = [
    ["ls", { path: "src" }, "List src"],
    ["todo", { action: "add" }, "Todo add"],
    ["browser", { op: "open", tab: "app", url: "http://localhost" }, "Browser open app · http://localhost"],
    ["screen", { op: "click", window: 885, x: 36, y: 212 }, "Screen click 885 · 36,212"],
    ["screen", { op: "launch", command: ["npm", "run", "app"] }, "Screen launch · npm run app"],
    ["web_search", { query: "node test" }, "Web search node test"],
  ];
  for (const set of [named, more]) {
    assert.deepEqual(steps(set.map(([name, args], i) => calls([tool(`c${i}`, name, args)])).join("")), set.map(([, , want]) => `${want}|running`));
  }
});

test("a step is at most 160 characters", () => {
  const [step] = recent(run("a", "y".repeat(100_000))).steps!;
  assert.ok(step!.text.length <= 160 && step!.text.startsWith("Bash yyy") && step!.text.endsWith("…"), step!.text);
});

test("escape sequences, bidi and control characters never reach an ask or a step", () => {
  const read = recent(user(`${HOSTILE}hi\r\n${"z".repeat(100_000)}`) + calls([tool(`id${HOSTILE}`, `x${HOSTILE}`, { path: `${HOSTILE}p\r\nq` })]));
  assert.ok(read.asked!.startsWith("hi\nzzz"));
  assert.deepEqual(read.steps, [{ id: "id", text: "X p …", state: "running" }]);
  assert.doesNotMatch(JSON.stringify(read), /\\u00|pwn|‮|⁦/);
});

test("a session with no transcript or nothing in it says it was looked at", () => {
  assert.deepEqual(fleet(null).read().recent, {});
  assert.deepEqual(fleet("").read().recent, {});
});

test("a transcript that cannot be read says the read failed", () => {
  const f = fleet(null);
  const real = join(tempDir(), "real.jsonl");
  writeFileSync(real, user("elsewhere"));
  symlinkSync(real, f.path);
  assert.deepEqual(f.read().recent, { failed: true });
});

test("after skipped bytes nothing older is shown as the ask or the steps", () => {
  const f = fleet(user("old ask") + run("old") + result("old"));
  assert.equal(f.read().recent!.asked, "old ask");
  f.add(user("missed") + filler() + reply("after"));
  assert.deepEqual(f.read().recent, {});
  f.add(user("new ask") + run("new"));
  assert.equal(f.read().recent!.asked, "new ask");
});

test("a first read of a large file knows only what its tail holds", () => {
  assert.deepEqual(recent(user("old ask") + run("old") + filler() + run("new")), { steps: [{ id: "new", text: "Bash new", state: "running" }] });
});

test("a session left for the next pass shows no ask or steps until it is read", () => {
  const ids = Array.from({ length: TRANSCRIPT_LIMITS.readBytes / TRANSCRIPT_LIMITS.tailBytes + 1 }, (_, i) => `s${i}`);
  const agentDir = tempDir();
  const hubDir = hubDirOf(tempDir());
  const dir = join(agentDir, "sessions", "--work-app--");
  mkdirSync(dir, { recursive: true });
  const path = (id: string) => join(dir, `2026-12-28T09-00-00-000Z_${id}.jsonl`);
  for (const id of ids) {
    publishTower(hubDir, towerSnapshot({ chat: [] }, id));
    writeFileSync(path(id), user(`ask ${id}`));
  }
  const attach = createTranscriptReader({ agentDir, sessionDir: null });
  const read = () => attach(readAllSessions({ agentDir: null, hubDir }).sessions).map((s) => s.recent!.asked);
  assert.equal(read().filter(Boolean).length, ids.length);
  // Each grows by nearly a tail: the pass runs out before the last one.
  const grown = user([{ type: "image", data: "x".repeat(TRANSCRIPT_LIMITS.tailBytes - 400) }]);
  for (const id of ids) appendFileSync(path(id), grown);
  assert.equal(read().filter(Boolean).length, ids.length - 1);
  assert.equal(read().filter(Boolean).length, ids.length);
});

test("a rewritten file is read again from its new content", () => {
  const f = fleet(user("first") + run("a"));
  f.read();
  writeFileSync(f.path, user("other"));
  assert.equal(f.read().recent!.asked, "other");
});

test("after a branch change the abandoned ask, steps and words are not shown", () => {
  const f = fleet(user("root ask", under("u1", null)) + reply("root words", under("a1", "u1")) + user("abandoned ask", under("u2", "a1")) + run("gone", "gone", under("a2", "u2")) + result("gone", false, under("r2", "a2")) + reply("abandoned words", under("a3", "r2")));
  assert.equal(f.read().said!.text, "abandoned words");
  // `/tree` back to `a1`: the next entry hangs from there.
  f.add(line({ type: "custom", customType: "x", id: "c1", parentId: "a1", timestamp: at() }));
  const left = f.read();
  assert.deepEqual(left.recent, {});
  assert.equal(left.said ?? null, null);
  f.add(user("new ask", under("u3", "c1")));
  assert.equal(f.read().recent!.asked, "new ask");
});

test("a branch change keeps what is still on the branch", () => {
  const chain = user("kept ask", under("u1", null)) + run("kept", "kept", under("a1", "u1")) + result("kept", false, under("r1", "a1")) + run("gone", "gone", under("a2", "r1"));
  const read = recent(chain + reply("instead", under("a3", "r1")));
  assert.equal(read.asked, "kept ask");
  assert.deepEqual(read.steps!.map((s) => s.id), ["kept"]);
});

// The other machine's side: what `receivedRead` rebuilds.
const wireSession = (over: object) => ({ id: "s", updatedAt: 1, ...over });
const received = (over: object) => receivedRead({ sessions: [wireSession(over)], skipped: [] }, "laptop", (t) => t).sessions[0]!;
const step = { id: "c", text: "Bash ls", state: "done" };

test("what another machine read is received, and the protocol stays 1", () => {
  const value = { asked: "do it", steps: [step], failed: true as const };
  assert.deepEqual(received({ recent: value }).recent, value);
  assert.equal(PROTOCOL_VERSION, 1);
});

test("an older helper sends nothing of it, which is not the same as nothing known", () => {
  assert.equal("recent" in received({}), false);
  assert.deepEqual(received({ recent: {} }).recent, {});
});

test("malformed fields are dropped without dropping the session", () => {
  for (const bad of [3, "x", null, [step]]) assert.equal("recent" in received({ recent: bad }), false, String(bad));
  const read = received({ recent: { asked: 7, failed: "yes", steps: [null, 3, { ...step, state: "odd" }, { ...step, text: " " }, { ...step, id: "" }, { ...step, text: 4 }, step] } });
  assert.equal(read.id, "s");
  assert.deepEqual(read.recent, {});
  assert.deepEqual(received({ recent: { asked: " ", steps: "no" } }).recent, {});
});

test("received fields have their own limits and fields nobody knows are ignored", () => {
  const long = "é".repeat(5000);
  const read = received({ extra: long, recent: { asked: long, extra: long, steps: Array.from({ length: 100 }, () => ({ ...step, text: long, extra: long })) } });
  assert.equal(read.recent!.asked!.length, 1000);
  assert.equal(read.recent!.steps!.length, 6);
  assert.equal(read.recent!.steps![0]!.text.length, 160);
  assert.deepEqual(Object.keys(read.recent!.steps![0]!), ["id", "text", "state"]);
  assert.doesNotMatch(JSON.stringify(read), /extra/);
});

test("received text is sanitized again", () => {
  const read = received({ recent: { asked: `${HOSTILE}hi`, steps: [{ id: `c${HOSTILE}`, text: `Bash ${HOSTILE}ls`, state: "failed" }] } });
  assert.deepEqual(read.recent, { asked: "hi", steps: [{ id: "c", text: "Bash ls", state: "failed" }] });
  assert.doesNotMatch(JSON.stringify(read.recent), UNSAFE);
});

test("the last ask carries its own time, in milliseconds", () => {
  const sent = (content: string, extra: object, message: object = {}) => entry({ role: "user", content, ...message }, extra);
  const iso = "2026-12-28T09:00:00.000Z";
  assert.equal(recent(sent("go", { timestamp: iso })).askedAt, Date.parse(iso));
  // As the hub's chat: the message's own time, which is when it was sent, before the entry's.
  assert.equal(recent(sent("go", { timestamp: iso }, { timestamp: 1234 })).askedAt, 1234);
  assert.equal(recent(sent("go", { timestamp: iso }) + sent("go", { timestamp: "2026-12-28T09:00:05.000Z" })).askedAt, Date.parse(iso) + 5000);
  assert.deepEqual(recent(sent("go", { timestamp: "never" }, { timestamp: "1234" })), { asked: "go" });
});

test("the time of an ask is received on this machine's clock, or not at all", () => {
  const shifted = (value: object) => receivedRead({ sessions: [wireSession({ recent: value })], skipped: [] }, "laptop", (t) => t + 3_600_000).sessions[0]!.recent;
  assert.deepEqual(shifted({ asked: "go", askedAt: 5 }), { asked: "go", askedAt: 3_600_005 });
  for (const askedAt of [undefined, null, "5", Number.NaN, Number.POSITIVE_INFINITY]) assert.deepEqual(shifted({ asked: "go", askedAt }), { asked: "go" }, String(askedAt));
  assert.deepEqual(shifted({ askedAt: 5 }), {});
});
