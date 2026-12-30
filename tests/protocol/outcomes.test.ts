// How a session's last turn failed, and what a subagent was asked, gave back and why it failed, from transcripts.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createTranscriptReader, readAllSessions, type SessionView } from "../../src/protocol/index.ts";
import { receivedRead } from "../../src/protocol/received.ts";
import type { SubagentView } from "../../src/protocol/types.ts";
import { hubDirOf, publishTower, tempDir, towerSnapshot } from "./fixtures.ts";

const AT = "2026-12-28T10:00:00.000Z";
let n = 0;
const entry = (message: object, extra: object = {}) => ({ type: "message", id: `e${++n}`, parentId: null, timestamp: AT, message, ...extra });
const user = () => entry({ role: "user", content: "do it" });
const reply = (stopReason: string, errorMessage?: string, extra: object = {}) => entry({ role: "assistant", stopReason, content: [], ...(errorMessage === undefined ? {} : { errorMessage }) }, extra);
const omitted = (targetId: string) => ({ type: "context_edit", id: `x${++n}`, parentId: targetId, timestamp: AT, targetId, replacement: null });

const agent = (id: string, more: Partial<SubagentView> = {}): SubagentView => ({ id, name: "worker", state: "running", step: "", model: "", thinking: null, tokens: 0, cost: 0, running: true, ...more });

function fleet(entries: object[], change: Partial<SessionView> = {}) {
  const agentDir = tempDir();
  const hubDir = hubDirOf(tempDir());
  publishTower(hubDir, towerSnapshot({ chat: [] }, "web"));
  const dir = join(agentDir, "sessions", "--work-app--");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "2026-12-28T09-00-00-000Z_web.jsonl");
  const lines = (list: object[]) => list.map((e) => `${JSON.stringify(e)}\n`).join("");
  writeFileSync(path, lines(entries));
  const attach = createTranscriptReader({ agentDir, sessionDir: null });
  return {
    add: (...more: object[]) => appendFileSync(path, lines(more)),
    read: (): SessionView => attach(readAllSessions({ agentDir: null, hubDir }).sessions.map((s) => ({ ...s, ...change })))[0]!,
  };
}

test("a turn that ended in an error is a failure, with the first line of its reason, sanitised", () => {
  const f = fleet([user(), reply("error", "\u001b[31m429 too many\u001b]0;x\u0007 requests\nstack line")]);
  assert.equal(f.read().failure, "429 too many requests");
});

test("a reason is bounded to 400 letters, and one the record leaves out is still a failure", () => {
  assert.equal(fleet([user(), reply("error", "r".repeat(5000))]).read().failure!.length, 400);
  assert.equal(fleet([user(), reply("error")]).read().failure, "The provider returned an error");
});

test("an attempt Pi retries is no failure", () => {
  const failed = reply("error", "overloaded");
  assert.equal(fleet([user(), failed, omitted(failed.id)]).read().failure, undefined);
});

test("the last attempt, with no retry left, is a failure", () => {
  const first = reply("error", "overloaded");
  assert.equal(fleet([user(), first, omitted(first.id), reply("error", "overloaded again")]).read().failure, "overloaded again");
});

test("a reply that follows an error ends the failure", () => {
  const f = fleet([user(), reply("error", "boom")]);
  assert.equal(f.read().failure, "boom");
  f.add(reply("stop"));
  assert.equal(f.read().failure, undefined);
});

test("a new turn ends the failure, also one a subagent's delivery starts", () => {
  const f = fleet([user(), reply("error", "boom")]);
  assert.equal(f.read().failure, "boom");
  f.add(user());
  assert.equal(f.read().failure, undefined);
  const woken = fleet([user(), reply("error", "boom"), { type: "custom_message", id: "w", parentId: null, timestamp: AT, customType: "gentle-agents.result", content: "done", details: {} }]);
  assert.equal(woken.read().failure, undefined);
});

test("a turn the user stopped is no failure", () => {
  assert.equal(fleet([user(), reply("aborted", "Request was aborted")]).read().failure, undefined);
});

test("a session still at work shows no failure", () => {
  assert.equal(fleet([user(), reply("error", "boom")], { state: "working" }).read().failure, undefined);
});

test("a failure on a branch that was left is gone", () => {
  const root = entry({ role: "user", content: "a" });
  const failed = reply("error", "boom", { parentId: root.id });
  const f = fleet([root, failed]);
  assert.equal(f.read().failure, "boom");
  f.add({ type: "branch_summary", id: "b", parentId: root.id, timestamp: AT, summary: "back" });
  assert.equal(f.read().failure, undefined);
});

const launch = (call: string, args: object) => entry({ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: call, name: "subagent_run", arguments: args }] });
const launched = (call: string, taskId: string, status = "running") => entry({ role: "toolResult", toolCallId: call, toolName: "subagent_run", content: [{ type: "text", text: "started" }], details: { gentleAgents: { taskId, agent: "worker", status } } });
const ended = (taskId: string, status: string, content: string, error?: string) => ({ type: "custom_message", id: `z${++n}`, parentId: null, timestamp: AT, customType: "gentle-agents.result", content, details: { gentleAgents: { taskId, agent: "worker", status, ...(error === undefined ? {} : { error }) } } });

test("each subagent gets its own task, result and reason by its id, never by its name", () => {
  const task = `Look\n${"a".repeat(300)}`;
  const f = fleet(
    [launch("c1", { agent: "worker", task }), launched("c1", "t1"), launch("c2", { agent: "worker", prompt: "Second" }), launched("c2", "t2"),
      ended("t1", "completed", "Subagent worker (task t1) finished.\n\n**Done**\nwell"), ended("t2", "failed", "noise", "it broke\nat line 2")],
    { subagents: [agent("t1"), agent("t2"), agent("t3")] },
  );
  const [one, two, three] = f.read().subagents;
  assert.deepEqual([one!.asked, one!.result, one!.failure], [task, "**Done**\nwell", undefined]);
  assert.deepEqual([two!.asked, two!.result, two!.failure], ["Second", undefined, "it broke\nat line 2"]);
  assert.deepEqual([three!.asked, three!.result, three!.failure], [undefined, undefined, undefined]);
});

test("a subagent's texts are sanitised and bounded to 2000 letters", () => {
  const long = `\u001b[2J‮${"x".repeat(5000)}`;
  const f = fleet([launch("c1", { agent: "worker", task: long }), launched("c1", "t1"), ended("t1", "completed", long)], { subagents: [agent("t1")] });
  const [one] = f.read().subagents;
  for (const text of [one!.asked!, one!.result!]) assert.match(text, /^x{1999}…$/);
});

const remote = (session: object) => receivedRead({ sessions: [{ id: "s", updatedAt: 1, ...session }] }, "laptop", (ms) => ms).sessions[0]!;

test("another machine's failure and subagent texts are taken, sanitised and bounded here too", () => {
  const s = remote({ failure: `\u001b[31m${"r".repeat(900)}\nmore`, subagents: [{ id: "t1", asked: "\u001b[31mask", result: "y".repeat(9000), failure: "why\nmore" }] });
  assert.equal(s.failure, `${"r".repeat(399)}…`);
  const [one] = s.subagents;
  assert.deepEqual([one!.asked, one!.result!.length, one!.failure], ["ask", 2000, "why\nmore"]);
});

test("malformed ones are dropped without the session, and an older helper sends none", () => {
  for (const session of [{ failure: { a: 1 }, subagents: [{ id: "t1", asked: 7, result: ["x"], failure: "" }] }, { subagents: [{ id: "t1" }] }]) {
    const s = remote(session);
    assert.equal(s.id, "s");
    assert.equal("failure" in s, false);
    assert.deepEqual(["asked", "result", "failure"].filter((key) => key in s.subagents[0]!), []);
  }
});

test("a failure behind a stretch too long to be read is not kept", () => {
  const f = fleet([user(), reply("error", "boom")]);
  assert.equal(f.read().failure, "boom");
  f.add(entry({ role: "toolResult", toolCallId: "c", content: [{ type: "text", text: "w".repeat(1_100_000) }] }));
  assert.equal(f.read().failure, undefined);
});
