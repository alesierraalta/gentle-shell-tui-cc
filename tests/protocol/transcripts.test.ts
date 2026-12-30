// Record and path shapes follow gentle-pi 5.6.1 extensions/gentle-agents.ts and Pi 1.12.0 session-manager.js.
import assert from "node:assert/strict";
import { appendFileSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";
import { createTranscriptReader, type MessageView, readAllSessions } from "../../src/protocol/index.ts";
import { sessionFile } from "../../src/protocol/transcripts.ts";
import { TRANSCRIPT_LIMITS } from "../../src/protocol/wire.ts";
import { hubDirOf, publishTower, tempDir, towerSnapshot } from "./fixtures.ts";

const AT = "2026-12-28T10:00:00.000Z";
const STAMP = "2026-12-28T09-00-00-000Z";
const PRIVATE = "PRIVATE-CONVERSATION";
type Details = Record<string, unknown>;

const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const header = (id: string) => line({ type: "session", version: 3, id, timestamp: AT, cwd: "/work/app" });
const privateLine = (text = PRIVATE) => line({ type: "message", id: "e0", parentId: null, timestamp: AT, message: { role: "user", content: text } });
const message = (correlationId: string, details: Details = {}, entry: Details = {}) => line({
  type: "custom_message", customType: "gentle-agents.orchestrator-message", content: `Session message ${PRIVATE}`, display: true, id: `e-${correlationId}`, parentId: "e0", timestamp: AT,
  details: { gentleAgents: { senderSessionId: "api", recipientSessionId: "web", correlationId, direction: "incoming", message: `text ${correlationId}`, senderLabel: "API", recipientLabel: "Web", ...details } }, ...entry,
});
/** As `sendToParent` writes a message from a linked machine: no sender session id and no correlation id. */
const remote = (entryId: string) => message("-", { senderSessionId: undefined, correlationId: undefined, senderLabel: "agent on laptop", message: "from afar", remote: { messageId: null, machine: "laptop" } }, { id: entryId });

/** Live tower sessions in /work/app, plus the transcript folder Pi would use for them. */
function fleet(...ids: string[]) {
  const agentDir = tempDir();
  const hubDir = hubDirOf(tempDir());
  for (const id of ids) publishTower(hubDir, towerSnapshot({ chat: [] }, id));
  const dir = join(agentDir, "sessions", "--work-app--");
  mkdirSync(dir, { recursive: true });
  const attach = createTranscriptReader({ agentDir, sessionDir: null });
  const sessions = () => readAllSessions({ agentDir: null, hubDir }).sessions;
  return { agentDir, dir, sessions, path: (id: string) => join(dir, `${STAMP}_${id}.jsonl`), read: () => attach(sessions()).flatMap((s) => s.messages) };
}
const texts = (messages: MessageView[]) => messages.map((m) => m.text);

test("a transcript yields the messages between sessions with their real ends and received time, and nothing else", () => {
  const f = fleet("web", "quiet");
  const quoted = line({ type: "message", id: "e1", timestamp: AT, message: { role: "assistant", content: [{ type: "toolCall", arguments: { customType: "gentle-agents.orchestrator-message", details: { gentleAgents: { message: PRIVATE, direction: "incoming" } } } }] } });
  writeFileSync(f.path("web"), header("web") + privateLine() + message("c1") + quoted + remote("r1") + message("c2", { senderSessionId: undefined, senderLabel: undefined }) + privateLine());
  // Another live-looking file nobody publishes a session for.
  writeFileSync(f.path("ended"), header("ended") + message("c9"));
  const before = statSync(f.path("web"));

  const messages = f.read();
  const to = { sessionId: "web", label: "Web" };
  const at = Date.parse(AT);
  assert.deepEqual(messages, [
    { from: { sessionId: "api", label: "API" }, to, text: "text c1", at, id: "c1" },
    { from: { sessionId: null, label: "agent on laptop", host: "laptop" }, to, text: "from afar", at },
    { from: { sessionId: null, label: null }, to, text: "text c2", at, id: "c2" },
  ]);
  assert.doesNotMatch(JSON.stringify(messages), new RegExp(PRIVATE));
  const after = statSync(f.path("web"));
  assert.deepEqual([after.size, after.mtimeMs], [before.size, before.mtimeMs]);
  assert.deepEqual(readdirSync(f.dir).length, 2, "nothing is created beside the transcripts");
});

test("a configured session directory is honoured, absolute or relative to the session's folder", () => {
  const cwd = tempDir();
  const custom = join(cwd, "kept");
  mkdirSync(custom);
  writeFileSync(join(custom, `${STAMP}_web.jsonl`), header("web") + message("c1"));
  // An id that merely ends the same is another session.
  writeFileSync(join(custom, `${STAMP}_my_web.jsonl`), header("my_web") + message("c2"));
  const hubDir = hubDirOf(tempDir());
  publishTower(hubDir, towerSnapshot({ chat: [], project: { cwd, name: "x" } }, "web"));
  for (const sessionDir of [custom, "kept"]) {
    const [web] = createTranscriptReader({ agentDir: tempDir(), sessionDir })(readAllSessions({ agentDir: null, hubDir }).sessions);
    assert.deepEqual(texts(web!.messages), ["text c1"], sessionDir);
  }
});

test("a transcript written by Pi itself is found by the session's folder and id", (t) => {
  const agentDir = tempDir();
  const before = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => { if (before === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = before; });
  assert.equal(getAgentDir(), agentDir, "never the user's own sessions");
  const cwd = tempDir("my.app:x_");
  const pi = SessionManager.create(cwd);
  pi.appendMessage({ role: "user", content: PRIVATE, timestamp: 1 });
  const id = pi.getSessionId();
  pi.appendCustomMessageEntry("gentle-agents.orchestrator-message", "x", true, { gentleAgents: { senderSessionId: "api", recipientSessionId: id, correlationId: "c1", direction: "incoming", message: "hello", senderLabel: "API", recipientLabel: "" } });
  const hubDir = hubDirOf(tempDir());
  publishTower(hubDir, towerSnapshot({ chat: [], project: { cwd, name: "x" } }, id));
  const [session] = createTranscriptReader({ agentDir, sessionDir: null })(readAllSessions({ agentDir: null, hubDir }).sessions);
  assert.deepEqual(session!.messages.map((m) => [m.from, m.to, m.text]), [[{ sessionId: "api", label: "API" }, { sessionId: id, label: null }, "hello"]]);
});

test("appended messages are picked up, and an unfinished last line waits until it is whole", () => {
  const f = fleet("web");
  assert.deepEqual(f.read(), [], "no transcript yet");
  writeFileSync(f.path("web"), header("web") + message("c1"));
  assert.deepEqual(texts(f.read()), ["text c1"]);
  const next = message("c2", { message: "año 漢字" });
  const bytes = Buffer.from(next);
  const cut = bytes.indexOf("漢") + 1;
  appendFileSync(f.path("web"), bytes.subarray(0, cut));
  assert.deepEqual(texts(f.read()), ["text c1"]);
  appendFileSync(f.path("web"), bytes.subarray(cut));
  assert.deepEqual(texts(f.read()), ["text c1", "año 漢字"]);
  assert.deepEqual(texts(f.read()), ["text c1", "año 漢字"], "an unchanged file repeats nothing");
});

test("a file that shrinks, is replaced, or is rewritten in place is read again from its new content", () => {
  const f = fleet("web");
  const path = f.path("web");
  writeFileSync(path, header("web") + message("c1") + message("c2"));
  f.read();
  writeFileSync(path, header("web") + message("c3"));
  assert.deepEqual(texts(f.read()), ["text c3"]);
  writeFileSync(`${path}.new`, header("web") + message("c4") + message("c5") + message("c6"));
  renameSync(`${path}.new`, path);
  assert.deepEqual(texts(f.read()), ["text c4", "text c5", "text c6"]);
  writeFileSync(path, header("web") + privateLine("x".repeat(5000)) + message("c7"));
  assert.deepEqual(texts(f.read()), ["text c7"]);
});

test("only a bounded tail of a large transcript is read, also when it grows by more than that at once", () => {
  const f = fleet("web");
  const filler = privateLine("x".repeat(TRANSCRIPT_LIMITS.tailBytes));
  writeFileSync(f.path("web"), header("web") + message("old") + filler + message("c1"));
  assert.deepEqual(texts(f.read()), ["text c1"]);
  // A line longer than the bound, still being written, then finished.
  appendFileSync(f.path("web"), message("missed") + filler.slice(0, -10));
  assert.deepEqual(texts(f.read()), ["text c1"]);
  appendFileSync(f.path("web"), filler.slice(-10) + message("c2"));
  assert.deepEqual(texts(f.read()), ["text c1", "text c2"]);
});

test("one read of the whole fleet is bounded too; the rest follows in the next one", () => {
  const ids = Array.from({ length: TRANSCRIPT_LIMITS.readBytes / TRANSCRIPT_LIMITS.tailBytes + 2 }, (_, i) => `s${i}`);
  const f = fleet(...ids);
  for (const id of ids) writeFileSync(f.path(id), header(id) + privateLine("x".repeat(TRANSCRIPT_LIMITS.tailBytes)) + message(id, { recipientSessionId: id }));
  assert.equal(f.read().length, ids.length - 2);
  assert.equal(f.read().length, ids.length);
});

test("only the latest messages of a session are kept", () => {
  const f = fleet("web");
  writeFileSync(f.path("web"), header("web") + Array.from({ length: TRANSCRIPT_LIMITS.messages + 5 }, (_, i) => message(`c${i}`)).join(""));
  const messages = f.read();
  assert.equal(messages.length, TRANSCRIPT_LIMITS.messages);
  assert.equal(messages[0]!.text, "text c5");
});

test("copies of a message in forked transcripts count once, at its recipient when that session is live", () => {
  const f = fleet("a-fork", "b-fork", "web");
  for (const id of ["a-fork", "b-fork"]) writeFileSync(f.path(id), header(id) + message("c1") + remote("r1") + message("c2", { recipientSessionId: "ended" }));
  writeFileSync(f.path("web"), header("web") + message("c1") + remote("r1"));
  assert.deepEqual(texts(f.read()).sort(), ["from afar", "text c1", "text c2"]);
  const live = createTranscriptReader({ agentDir: f.agentDir, sessionDir: null })(f.sessions());
  assert.deepEqual(texts(live.find((s) => s.id === "web")!.messages), ["text c1", "from afar"]);
});

test("malformed records are dropped and hostile text is cleaned", () => {
  const f = fleet("web");
  const evil = "x\u001b]0;pwn\u0007\u001b[2Jy\u202Ez";
  writeFileSync(f.path("web"), [
    header("web"),
    "{\"customType\":\"gentle-agents.orchestrator-message\", broken\n",
    message("no-text", { message: 7 }), message("blank", { message: "\u001b[2J " }), message("sent", { direction: "outgoing" }),
    message("no-details", {}, { details: null }), message("wrong-type", {}, { type: "custom" }),
    message("-", { correlationId: undefined }, { id: { toString: 1, valueOf: 1 } }), message("-", { correlationId: undefined }, { timestamp: { toString: 1 } }),
    message("evil", { message: evil, senderLabel: evil, senderSessionId: `api${evil}`, recipientSessionId: 5 }, { timestamp: "never" }),
  ].join(""));
  assert.deepEqual(f.read(), [{ from: { sessionId: null, label: "xyz" }, to: { sessionId: null, label: "Web" }, text: "xyz", at: null, id: "evil" }]);
});

test("symlinks and hard links are refused, for the transcript and for its folders", () => {
  const outside = tempDir();
  const target = join(outside, "real.jsonl");
  writeFileSync(target, header("web") + message("c1"));
  for (const link of [symlinkSync, linkSync]) {
    const f = fleet("web");
    link(target, f.path("web"));
    assert.deepEqual(f.read(), []);
  }

  const f = fleet("web");
  writeFileSync(f.path("web"), header("web") + message("c1"));
  assert.deepEqual(texts(f.read()), ["text c1"], "the same file is read through real folders");
  const linkedRoot = tempDir();
  symlinkSync(dirname(f.dir), join(linkedRoot, "sessions"));
  assert.deepEqual(createTranscriptReader({ agentDir: linkedRoot, sessionDir: null })(f.sessions()).flatMap((s) => s.messages), []);
  symlinkSync(f.dir, join(outside, "linked"));
  assert.deepEqual(createTranscriptReader({ agentDir: tempDir(), sessionDir: join(outside, "linked") })(f.sessions()).flatMap((s) => s.messages), []);
});

test("a transcript folder swapped for a link after it was read is no longer followed", () => {
  for (const level of ["project", "sessions"]) {
    const f = fleet("web");
    writeFileSync(f.path("web"), header("web") + message("c1"));
    assert.deepEqual(texts(f.read()), ["text c1"]);
    const folder = level === "project" ? f.dir : dirname(f.dir);
    renameSync(folder, `${folder}-moved`);
    symlinkSync(`${folder}-moved`, folder);
    appendFileSync(f.path("web"), message("c2"));
    assert.deepEqual(f.read(), [], level);
  }
});

test("no file stays open between reads, and a session that ends takes its messages along", { skip: process.platform !== "linux" }, () => {
  const f = fleet("web");
  writeFileSync(f.path("web"), header("web") + message("c1"));
  const attach = createTranscriptReader({ agentDir: f.agentDir, sessionDir: null });
  const open = () => readdirSync("/proc/self/fd").length;
  const before = open();
  for (let i = 0; i < 5; i++) assert.equal(attach(f.sessions())[0]!.messages.length, 1);
  assert.equal(open(), before);
  assert.deepEqual(attach([]), []);
  assert.equal(readFileSync(f.path("web"), "utf8"), header("web") + message("c1"));
});

test("a session's file is found by its id and folder", () => {
  const f = fleet("web", "other_web");
  writeFileSync(f.path("web"), header("web"));
  writeFileSync(f.path("other_web"), header("other_web"));
  const dirs = { agentDir: f.agentDir, sessionDir: null };
  assert.equal(sessionFile(dirs, "web", "/work/app"), f.path("web"));
  assert.equal(sessionFile(dirs, "gone", "/work/app"), null);
  assert.equal(sessionFile(dirs, "web", "/work/elsewhere"), null);
  assert.equal(sessionFile(dirs, "web", ""), null);
});

test("a session's file is offered only when it and its folder can be trusted", () => {
  const f = fleet("web");
  const dirs = { agentDir: f.agentDir, sessionDir: null };
  const elsewhere = join(f.agentDir, "elsewhere.jsonl");
  writeFileSync(elsewhere, header("web"));
  symlinkSync(elsewhere, f.path("web"));
  assert.equal(sessionFile(dirs, "web", "/work/app"), null);
  const real = tempDir();
  writeFileSync(join(real, `${STAMP}_web.jsonl`), header("web"));
  symlinkSync(real, join(f.agentDir, "sessions", "--work-linked--"));
  assert.equal(sessionFile(dirs, "web", "/work/linked"), null);
});
