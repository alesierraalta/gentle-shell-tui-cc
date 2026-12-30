// Record shapes follow gentle-pi extensions/gentle-agents.ts, lib/agents-message-delivery.ts and Pi's session entries.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createTranscriptReader, type ExchangeView, readAllSessions } from "../../src/protocol/index.ts";
import { hubDirOf, publishTower, tempDir, towerSnapshot } from "./fixtures.ts";

const AT = "2026-12-28T10:00:00.000Z";
const STAMP = "2026-12-28T09-00-00-000Z";
const PRIVATE = "PRIVATE-CONVERSATION";

const line = (value: unknown) => `${JSON.stringify(value)}\n`;
let ids = 0;
const entry = (value: Record<string, unknown>, at = AT) => line({ id: `e${++ids}`, parentId: null, timestamp: at, ...value });
const call = (id: string, name: string, args: Record<string, unknown>, at = AT) => entry({ type: "message", message: { role: "assistant", content: [
  { type: "thinking", thinking: PRIVATE }, { type: "text", text: PRIVATE }, { type: "toolCall", id: `${id}-other`, name: "bash", arguments: { command: PRIVATE } }, { type: "toolCall", id, name, arguments: args },
] } }, at);
const result = (id: string, toolName: string, details: Record<string, unknown>, text = "ok", isError = false) =>
  entry({ type: "message", message: { role: "toolResult", toolCallId: id, toolName, content: [{ type: "text", text }], details, isError } });
const custom = (customType: string, content: string, gentleAgents: Record<string, unknown>) => entry({ type: "custom_message", customType, content, display: true, details: { gentleAgents } });
const finished = (taskId: string, report: string) => custom("gentle-agents.result", `Subagent gentle-ai-worker (task ${taskId}, "label") finished.\n\n${report}`, { taskId, agent: "gentle-ai-worker", status: "completed" });

function fleet(...names: string[]) {
  const agentDir = tempDir();
  const hubDir = hubDirOf(tempDir());
  for (const id of names) publishTower(hubDir, towerSnapshot({ chat: [] }, id));
  const dir = join(agentDir, "sessions", "--work-app--");
  mkdirSync(dir, { recursive: true });
  const attach = createTranscriptReader({ agentDir, sessionDir: null });
  const read = () => attach(readAllSessions({ agentDir: null, hubDir }).sessions);
  return { write: (id: string, body: string, stamp = STAMP) => writeFileSync(join(dir, `${stamp}_${id}.jsonl`), body), read, letters: () => read().flatMap((s) => s.messages) as ExchangeView[] };
}
const told = (m: ExchangeView) => [m.subagent?.kind, m.subagent?.direction, m.text];

test("the parent's transcript yields tasks, queries, replies, messages and results, and nothing else of it", () => {
  const f = fleet("web");
  f.write("web",
    call("c1", "subagent_run", { agent: "gentle-ai-worker", task: "Build the cards" })
    + result("c1", "subagent_run", { gentleAgents: { taskId: "t1", agent: "gentle-ai-worker", status: "running" } })
    + custom("gentle-agents.message", "Subagent gentle-ai-worker asks:\nTask ID: t1\nRequest ID: q1\nQuestion: Which branch?", { taskId: "t1", agent: "gentle-ai-worker", requestId: "q1", kind: "query" })
    + call("c2", "subagent_reply", { task_id: "t1", request_id: "q1", message: "The look branch" })
    + result("c2", "subagent_reply", {})
    + custom("gentle-agents.message", "Half way", { taskId: "t1", agent: "gentle-ai-worker", kind: "notification" })
    + call("c3", "subagent_send_message", { task_id: "t1", message: "Hurry" })
    + finished("t1", "All done")
    + custom("gentle-agents.result", "Subagent gentle-ai-worker (task t2, \"x\") failed.\n\nboom", { taskId: "t2", agent: "gentle-ai-worker", status: "failed", error: "It ran out of time" }));

  const letters = f.letters();
  assert.deepEqual(letters.map(told), [
    ["task", "to", "Build the cards"], ["query", "from", "Which branch?"], ["reply", "to", "The look branch"],
    ["message", "from", "Half way"], ["message", "to", "Hurry"], ["result", "from", "All done"], ["failure", "from", "It ran out of time"],
  ]);
  assert.deepEqual(letters[0]!.from, { sessionId: "web", label: null });
  assert.deepEqual(letters[0]!.to, { sessionId: null, label: "gentle-ai-worker" });
  assert.equal(letters[0]!.subagent!.taskId, "t1");
  assert.equal(letters[2]!.to.label, "gentle-ai-worker", "a call that names only the task is told by the agent known for it");
  assert.doesNotMatch(JSON.stringify(letters), new RegExp(PRIVATE));
});

test("a launch or reply that was refused tells nothing, and a foreground run tells its ending once", () => {
  const f = fleet("web");
  f.write("web",
    call("c1", "subagent_run", { agent: "nope", task: "Never started" }) + result("c1", "subagent_run", { error: "unknown agent" }, "Error")
    + call("c2", "subagent_reply", { task_id: "t9", request_id: "q", message: "Never sent" }) + result("c2", "subagent_reply", { error: "no query" })
    + call("c3", "subagent_send_message", { task_id: "t9", message: "Broke" }) + result("c3", "subagent_send_message", {}, "Error", true)
    + call("c4", "subagent_continue", { task_id: "t0", prompt: "Carry on" })
    + result("c4", "subagent_continue", { gentleAgents: { taskId: "t1", agent: "worker", status: "completed" } }, "Subagent worker (task t1, \"x\") finished.\n\nDone here")
    + call("c5", "subagent_result", { task_id: "t1" })
    + result("c5", "subagent_result", { gentleAgents: { taskId: "t1", agent: "worker", status: "completed" } }, "Subagent worker (task t1, \"x\") finished.\n\nDone here"));

  assert.deepEqual(f.letters().map(told), [["task", "to", "Carry on"], ["result", "from", "Done here"]]);
});

test("a subagent's words are kept short, sanitized and capped apart from session messages", () => {
  const f = fleet("web");
  const peer = custom("gentle-agents.orchestrator-message", "x", { senderSessionId: "api", recipientSessionId: "web", correlationId: "p1", direction: "incoming", message: "from a peer" });
  f.write("web", peer + Array.from({ length: 60 }, (_, i) => finished(`t${i}`, `\u001b[31mreport ${i} ${"y".repeat(500)}`)).join(""));

  const all = f.letters();
  const letters = all.filter((m) => m.subagent);
  assert.equal(letters.length, 50);
  assert.equal(letters.at(-1)!.text.length <= 160, true);
  assert.doesNotMatch(letters.at(-1)!.text, /\u001b/);
  assert.equal(all.filter((m) => !m.subagent).length, 1, "subagent traffic never pushes a session's message out");
});

test("a fork's copy of its parent's subagent traffic is not told as its own", () => {
  const f = fleet("child");
  f.write("child", finished("t1", "Parent's work") + finished("t2", "Own work").replace(AT, "2026-12-28T11:30:00.000Z"), "2026-12-28T11-00-00-000Z");

  assert.deepEqual(f.letters().map((m) => m.text), ["Own work"]);
});

test("a result keeps its beginning, whatever its own text looks like", () => {
  const f = fleet("web");
  const about = { taskId: "t1", agent: "worker", status: "completed" };
  f.write("web", finished("t0", "Done (see above).\n\nAll tests pass.")
    + call("c1", "subagent_result", { task_id: "t1" }) + result("c1", "subagent_result", { gentleAgents: about }, "Root cause: null id (parser.ts).\n\nFix applied."));
  assert.deepEqual(f.letters().map((m) => m.text), ["Done (see above).\n\nAll tests pass.", "Root cause: null id (parser.ts).\n\nFix applied."]);
});

test("a result asked for again stays where it was, and a reply names its subagent from the launch", () => {
  const f = fleet("web");
  const later = "2026-12-28T11:00:00.000Z";
  f.write("web", call("c1", "subagent_run", { agent: "scout", task: "Look" }) + result("c1", "subagent_run", { gentleAgents: { taskId: "t1", agent: "scout", status: "running" } })
    + call("c2", "subagent_reply", { task_id: "t1", message: "Yes" }) + result("c2", "subagent_reply", {})
    + finished("t1", "All done")
    + result("c3", "subagent_result", { gentleAgents: { taskId: "t1", agent: "scout", status: "completed" } }, "All done").replace(AT, later));
  const letters = f.letters();
  assert.equal(letters.find((m) => m.subagent?.kind === "result")?.at, Date.parse(AT));
  assert.equal(letters.find((m) => m.subagent?.kind === "reply")?.to.label, "scout");
});

test("a continued subagent's new result has its own time", () => {
  const f = fleet("web");
  const later = "2026-12-28T11:00:00.000Z";
  f.write("web", finished("t1", "First report") + finished("t1", "Second report").replace(AT, later));
  assert.deepEqual(f.letters().map((m) => [m.text, m.at]), [["Second report", Date.parse(later)]]);
});
