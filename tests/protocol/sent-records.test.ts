// The sender's own record of a message, and what of a record travels from another machine (S10).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { receivedRead } from "../../src/protocol/received.ts";
import { createTranscriptReader } from "../../src/protocol/transcripts.ts";
import type { ExchangeView, SessionView } from "../../src/protocol/types.ts";
import { transcriptDir } from "../../src/protocol/wire.ts";
import { session } from "../command-center/harness.ts";
import { tempDir } from "./fixtures.ts";

const at = "2026-12-28T12:00:00.000Z";
const result = (id: string, details: Record<string, unknown>, extra = {}) => ({
  type: "message", id, timestamp: at,
  message: { role: "toolResult", toolCallId: id, toolName: "orchestrator_send_message", content: [{ type: "text", text: "PRIVATE" }], details: { gentleAgents: details }, ...extra },
});
const sent = (messageId: string, message: string, extra = {}) => ({ messageId, senderSessionId: "api", recipientSessionId: "web", state: "accepted", message, senderLabel: "API", recipientLabel: "Web", ...extra });
const received = (correlationId: string, message: string) => ({
  type: "custom_message", customType: "gentle-agents.orchestrator-message", id: `in-${correlationId}`, timestamp: at,
  details: { gentleAgents: { direction: "incoming", correlationId, senderSessionId: "api", recipientSessionId: "web", message } },
});

function read(files: Record<string, unknown[]>, live: string[]): ExchangeView[] {
  const agentDir = tempDir();
  const dir = transcriptDir(agentDir, "/work/app");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [id, entries] of Object.entries(files)) {
    writeFileSync(join(dir, `2026-01-01T00-00-00-000Z_${id}.jsonl`), entries.map((e) => `${JSON.stringify(e)}\n`).join(""), { mode: 0o600 });
  }
  const sessions = live.map((id) => session(id, { project: { cwd: "/work/app", branch: null, dirty: null } }));
  return createTranscriptReader({ agentDir, sessionDir: null })(sessions).flatMap((s: SessionView) => s.messages as ExchangeView[]);
}

test("the sender's record tells a message whose recipient has no transcript", () => {
  const messages = read({ api: [result("e1", sent("m1", "hello"))] }, ["api"]);
  assert.deepEqual(messages.map((m) => [m.from.sessionId, m.to.sessionId, m.text, m.id, m.sent]), [["api", "web", "hello", "m1", true]]);
  assert.doesNotMatch(JSON.stringify(messages), /PRIVATE/);
});

test("with both records on one machine the recipient's is the one told", () => {
  const messages = read({ api: [result("e1", sent("m1", "hello"))], web: [received("m1", "hello")] }, ["api", "web"]);
  assert.deepEqual(messages.map((m) => [m.id, m.sent]), [["m1", undefined]]);
});

test("a send that was refused, or another tool that says the same, is no message", () => {
  const messages = read({ api: [
    result("e1", { ...sent("m1", "no"), state: "rejected" }),
    result("e2", sent("m2", "no"), { toolName: "bash" }),
    result("e3", { senderSessionId: "api", receipt: {} }),
  ] }, ["api"]);
  assert.deepEqual(messages, []);
});

test("a record between machines keeps the machine it names and the message's id, also over the wire", () => {
  const [message] = read({ api: [result("e1", sent("m1", "hello", { remote: { messageId: "wire-1", machine: "laptop", direction: "outgoing" } }))] }, ["api"]);
  assert.deepEqual([message!.to.host, message!.from.host, message!.id], ["laptop", undefined, "m1"]);
  const wire = { sessions: [{ ...session("api"), messages: [message] }] };
  const [there] = receivedRead(JSON.parse(JSON.stringify(wire)), "server-b", (t) => t).sessions[0]!.messages as ExchangeView[];
  assert.deepEqual([there!.from.machine, there!.to.host, there!.id, there!.sent], ["server-b", "laptop", "m1", true]);
});
