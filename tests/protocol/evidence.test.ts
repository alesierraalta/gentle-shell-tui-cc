// What a transcript's tail says about a session whose source publishes neither its words nor its state.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createTranscriptReader, readAllSessions, type SessionView } from "../../src/protocol/index.ts";
import { TRANSCRIPT_LIMITS } from "../../src/protocol/wire.ts";
import { hubDirOf, publishTower, tempDir, towerSnapshot } from "./fixtures.ts";

const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const entry = (message: object, at = ago(1000)) => line({ type: "message", id: "e", timestamp: at, message });
const user = (at?: string) => entry({ role: "user", content: "do it" }, at);
const reply = (text: string, stopReason = "stop", at?: string) => entry({ role: "assistant", stopReason, content: [{ type: "thinking", thinking: "SECRET-THOUGHT" }, { type: "text", text }] }, at);
const call = (at?: string) => entry({ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "c", name: "bash", arguments: { command: "SECRET-ARGUMENT" } }] }, at);
const result = (text = "SECRET-OUTPUT", at?: string) => entry({ role: "toolResult", toolCallId: "c", content: [{ type: "text", text }] }, at);
const HOUR = 3_600_000;

function fleet(transcript: string | null, overrides: Parameters<typeof towerSnapshot>[0] = {}) {
  const agentDir = tempDir();
  const hubDir = hubDirOf(tempDir());
  publishTower(hubDir, towerSnapshot({ chat: [], ...overrides }, "web"));
  const dir = join(agentDir, "sessions", "--work-app--");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "2026-12-28T09-00-00-000Z_web.jsonl");
  if (transcript !== null) writeFileSync(path, transcript);
  const attach = createTranscriptReader({ agentDir, sessionDir: null });
  return { path, read: (): SessionView => attach(readAllSessions({ agentDir: null, hubDir }).sessions)[0]! };
}

test("the last assistant text is read, never thinking, tool arguments or tool output", () => {
  const s = fleet(reply("first") + reply("The last words", "toolUse") + call() + result()).read();
  assert.equal(s.said?.text, "The last words");
  const { recent, ...rest } = s;
  assert.doesNotMatch(JSON.stringify(rest), /SECRET/);
  // A command is in its step; thinking and tool output are nowhere.
  assert.deepEqual(recent, { steps: [{ id: "c", text: "Bash SECRET-ARGUMENT", state: "done" }] });
});

test("a session that publishes its turns keeps those, and no words are read for it", () => {
  const s = fleet(reply("from the transcript"), { chat: [{ role: "agent", text: "published", at: 1 }] }).read();
  assert.equal(s.said ?? null, null);
});

test("a finished, truncated or aborted reply at the end means idle, inferred", () => {
  for (const stop of ["stop", "length", "aborted"]) {
    const s = fleet(user() + reply("bye", stop, ago(9 * HOUR))).read();
    assert.deepEqual([s.state, s.inferred], ["idle", true], stop);
  }
});

test("a recent user message, tool call, tool result or message from another session means working, inferred", () => {
  const peer = line({ type: "custom_message", customType: "gentle-agents.result", id: "p", timestamp: ago(1000), content: "x", details: {} });
  for (const [name, tail] of [["user", user()], ["call", call()], ["result", result()], ["peer", reply("done") + peer]] as const) {
    const s = fleet(tail).read();
    assert.deepEqual([s.state, s.inferred], ["working", true], name);
  }
});

test("the same but old, an errored reply or no transcript stays unknown, with when it was last active", () => {
  const old = fleet(call(ago(2 * HOUR))).read();
  assert.equal(old.state, "unknown");
  assert.ok(Date.now() - old.activeAt! >= 2 * HOUR);
  assert.equal(fleet(reply("boom", "error")).read().state, "unknown");
  const none = fleet(null).read();
  assert.deepEqual([none.state, none.activeAt], ["unknown", undefined]);
});

test("a published state is never replaced", () => {
  const s = fleet(reply("done"), { waiting: true }).read();
  assert.deepEqual([s.state, s.inferred ?? false], ["blocked", false]);
});

test("appended lines are followed, and a tail that skipped past the end of the reply claims nothing", () => {
  const f = fleet(reply("one"));
  assert.equal(f.read().state, "idle");
  appendFileSync(f.path, user());
  assert.equal(f.read().state, "working");
  appendFileSync(f.path, reply("two"));
  assert.equal(f.read().said?.text, "two");
  appendFileSync(f.path, result("x".repeat(TRANSCRIPT_LIMITS.tailBytes)));
  assert.equal(f.read().state, "unknown");
});
