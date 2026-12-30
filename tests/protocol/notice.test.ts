// The last notice of a session: all it sent others since the user last wrote to it, and what came of it (T37 A).
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { receivedRead } from "../../src/protocol/received.ts";
import { createTranscriptReader } from "../../src/protocol/transcripts.ts";
import { NOTICE_LIMITS, type NoticeView, type SessionView } from "../../src/protocol/types.ts";
import { TRANSCRIPT_LIMITS, transcriptDir } from "../../src/protocol/wire.ts";
import { PROTOCOL_VERSION } from "../../src/remote/wire.ts";
import { session } from "../command-center/harness.ts";
import { tempDir } from "./fixtures.ts";

const SEND = "orchestrator_send_message";
const at = "2026-12-28T12:00:00.000Z";
let entries = 0;
const entry = (fields: object) => ({ type: "message", id: `e${++entries}`, timestamp: at, ...fields });
const user = (content: unknown = "Tell them") => entry({ message: { role: "user", content } });
const call = (id: string, args: object, name = SEND) => entry({ message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id, name, arguments: args }] } });
const result = (id: string, details: object, extra: object = {}, name = SEND) => entry({ message: { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "PRIVATE" }], details, ...extra } });

let calls = 0;
/** As gentle-shell records a send that was taken (gentle-agents.ts, `state: "accepted"`). */
function sent(to: string, message: string, about: object = {}, id = `c${++calls}`) {
  const gentleAgents = { messageId: `m-${id}`, senderSessionId: "api", recipientSessionId: to, state: "accepted", message, reason: "because it matters", senderLabel: "API", recipientLabel: `Called ${to}`, ...about };
  return [call(id, { recipient_session_id: to, message, reason: "because it matters" }), result(id, { gentleAgents })];
}
/** As gentle-shell records one that was not: `text("Error: …", { error: "not accepted" })`, no `gentleAgents`. */
function failed(to: string, message: string, details: object = { error: "not accepted" }, extra: object = {}, id = `c${++calls}`) {
  return [call(id, { recipient_session_id: to, message, reason: "because it matters" }), result(id, details, extra)];
}
const heard = (about: object, extra: object = {}) => ({ type: "custom_message", customType: "gentle-agents.orchestrator-message", id: `h${++entries}`, timestamp: at, content: "Session message", details: { gentleAgents: about }, ...extra });
const answer = (from: string, message: string) => heard({ direction: "incoming", correlationId: `r${++entries}`, senderSessionId: from, recipientSessionId: "api", message });

const lines = (records: unknown[]) => records.map((e) => `${JSON.stringify(e)}\n`).join("");

function fleet(files: Record<string, unknown[]>, born = "2026-01-01T00-00-00-000Z") {
  const agentDir = tempDir();
  const dir = transcriptDir(agentDir, "/work/app");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = (id: string) => join(dir, `${born}_${id}.jsonl`);
  for (const [id, records] of Object.entries(files)) writeFileSync(path(id), lines(records), { mode: 0o600 });
  const attach = createTranscriptReader({ agentDir, sessionDir: null });
  const sessions = Object.keys(files).map((id) => session(id, { project: { cwd: "/work/app", branch: null, dirty: null } }));
  return { read: (): SessionView[] => attach(sessions), add: (id: string, records: unknown[]) => appendFileSync(path(id), lines(records)) };
}
const one = (records: unknown[]) => fleet({ api: records }).read()[0]!;
const notice = (records: unknown[]) => one(records).told;
const rows = (told: NoticeView | undefined) => told?.recipients.map((r) => [r.address, r.text, r.state, r.answer ?? null]);

test("a notice is all that was sent since the user wrote: once per address, in first-sent order, texts joined", () => {
  const got = notice([user(), ...sent("web", "First"), ...sent("db", "Other"), ...sent("web", "Second")]);
  assert.deepEqual(rows(got), [["web", "First\n\nSecond", "sent", null], ["db", "Other", "sent", null]]);
  assert.deepEqual(got!.recipients.map((r) => r.label), ["Called web", "Called db"]);
  assert.equal(got!.calls.length, 3);
});

test("another notice starts at the first send after a user message; until then the last one stays", () => {
  const before = [user(), ...sent("web", "Old")];
  assert.deepEqual(rows(notice([...before, user("Thanks")])), [["web", "Old", "sent", null]]);
  assert.deepEqual(rows(notice([...before, user("Now"), ...sent("db", "New")])), [["db", "New", "sent", null]]);
  // An image alone is still the user writing; Gentle Agents' wake is not.
  assert.deepEqual(rows(notice([...before, user([{ type: "image", data: "x" }]), ...sent("db", "New")])), [["db", "New", "sent", null]]);
  const wake = "[System-generated Gentle Agents notification, not written by the user] Subagent output was delivered to this session above. Review it and continue.";
  assert.deepEqual(notice([...before, user(wake), ...sent("db", "New")])!.recipients.map((r) => r.address), ["web", "db"]);
});

test("a send that failed is a row that says so, and is no message", () => {
  const got = one([user(), ...sent("web", "Hi"),
    ...failed("db", "Hi"),
    ...failed("app", "Hi", {}, { isError: true }),
    ...failed("ops", "Hi", { error: "paused" }),
  ]);
  assert.deepEqual(rows(got.told), [["web", "Hi", "sent", null], ["db", "Hi", "failed", null], ["app", "Hi", "failed", null], ["ops", "Hi", "failed", null]]);
  assert.deepEqual(got.messages.map((m) => (m as { to: { sessionId: string } }).to.sessionId), ["web"]);
});

test("what a recipient got outlives a failure; a message sent again after it failed is the only one it got", () => {
  const first = [user(), ...sent("web", "First"), ...failed("web", "Second")];
  assert.deepEqual(rows(notice(first)), [["web", "First\n\nSecond", "failed", null]]);
  assert.deepEqual(rows(notice([...first, ...sent("web", "Third")])), [["web", "First\n\nThird", "sent", null]]);
  assert.deepEqual(rows(notice([user(), ...failed("web", "Hi"), ...sent("web", "Hi")])), [["web", "Hi", "sent", null]]);
});

test("an answer goes to the row it comes from; before the send, from another, or to what failed, nothing", () => {
  const got = notice([user(), answer("web", "Before"), ...sent("web", "Hi"), ...sent("db", "Hi"), ...failed("app", "Hi"),
    answer("db", "On it"), answer("zed", "Not asked"), answer("app", "Not of this"), user("And?"), answer("db", "Done")]);
  assert.deepEqual(rows(got), [["web", "Hi", "sent", null], ["db", "Hi", "answered", "On it\n\nDone"], ["app", "Hi", "failed", null]]);
  assert.deepEqual(got!.recipients[1]!.answers, [3, 3]);
});

test("between machines a row is its address, and an answer says it in replyTo", () => {
  const away = (to: string) => sent(to, "Hi", { recipientLabel: "box.app / Backend", remote: { messageId: "m", activationId: to.split("/")[1], machine: "box.app", direction: "outgoing" } });
  const back = heard({ direction: "incoming", message: "On it", senderLabel: "agent on box.app", remote: { messageId: "n", activationId: "me-there", machine: "box.app", direction: "incoming", replyTo: "box.app/x" } });
  const got = one([user(), ...away("box.app/x"), ...failed("box.app/z", "Hi"), back]);
  assert.deepEqual(rows(got.told), [["box.app/x", "Hi", "answered", "On it"], ["box.app/z", "Hi", "failed", null]]);
  assert.deepEqual(got.told!.recipients.map((r) => [r.host, r.label]), [["box.app", "box.app / Backend"], ["box.app", null]]);
  assert.equal(got.activation, "me-there", "what the other machine calls this session");
});

test("what a script sent counts, from the record its result keeps of its calls", () => {
  const nested = (id: string, name: string, to: string, status: string) => ({ id, name, status, arguments: { recipient_session_id: to, message: "Hi" } });
  const script = (record: object) => [call("s", { code: "…" }, "codemode"), result("s", {}, { nestedCalls: record }, "codemode")];
  const got = one([user(), ...script({ complete: true, calls: [nested("s/1", SEND, "web", "ok"), nested("s/2", "orchestrator_list", "no", "ok"), nested("s/3", SEND, "db", "error")] })]);
  assert.deepEqual(rows(got.told), [["web", "Hi", "sent", null], ["db", "Hi", "failed", null]]);
});

test("a send whose script record left out what it said is skipped, and the rest of the notice stays", () => {
  const cut = { complete: false, calls: [{ id: "s/2", name: SEND, status: "ok", argumentsBytes: 99999 }] };
  const got = notice([user(), ...sent("web", "Hi"), call("s", {}, "codemode"), result("s", {}, { nestedCalls: cut }, "codemode")]);
  assert.deepEqual(rows(got), [["web", "Hi", "sent", null]]);
});

test("subagents, a question about whom to write to and a session that wrote to nobody are no notice", () => {
  const asks = [call("q", { message: "Hi" }), result("q", { gentleAgents: { candidates: [] } })];
  const subagent = [call("x", { task_id: "a", message: "Go" }, "subagent_send_message"), result("x", {}, {}, "subagent_send_message")];
  assert.equal(notice([user(), ...asks, ...subagent, answer("web", "Hi")]), undefined);
  assert.deepEqual(rows(notice([user(), ...asks, ...subagent, ...sent("web", "Hi")])), [["web", "Hi", "sent", null]]);
});

test("appended lines build on what was read, a call in one read and its result in the next", () => {
  const [asked, taken] = failed("db", "Second");
  const f = fleet({ api: [user(), ...sent("web", "First")] });
  assert.equal(f.read()[0]!.told!.recipients.length, 1);
  f.add("api", [asked]);
  f.read();
  f.add("api", [taken, answer("web", "Done")]);
  assert.deepEqual(rows(f.read()[0]!.told), [["web", "First", "answered", "Done"], ["db", "Second", "failed", null]]);
});

const filler = () => entry({ message: { role: "toolResult", toolCallId: "big", toolName: "read", content: [{ type: "text", text: "x".repeat(TRANSCRIPT_LIMITS.tailBytes) }] } });

test("when bytes were skipped, a notice that may be incomplete is not shown", () => {
  const big = fleet({ api: [user(), ...sent("web", "Old"), filler(), ...sent("db", "Late")] });
  assert.equal(big.read()[0]!.told, undefined, "whom it told before what was read is not known");
  big.add("api", [...sent("app", "Still the same one")]);
  assert.equal(big.read()[0]!.told, undefined);
  big.add("api", [user(), ...sent("ops", "Whole")]);
  assert.deepEqual(rows(big.read()[0]!.told), [["ops", "Whole", "sent", null]]);

  const grown = fleet({ api: [user(), ...sent("web", "Old")] });
  assert.equal(grown.read()[0]!.told!.recipients.length, 1);
  grown.add("api", [filler(), ...sent("db", "Late")]);
  assert.equal(grown.read()[0]!.told, undefined);
});

test("while appended bytes wait for another pass, no notice is shown", () => {
  const ids = Array.from({ length: 9 }, (_, i) => `s${i}`);
  const f = fleet(Object.fromEntries(ids.map((id) => [id, [user(), ...sent("web", id)]])));
  assert.equal(f.read().filter((s) => s.told).length, 9);
  const chunk = () => entry({ message: { role: "toolResult", toolCallId: "big", content: [{ type: "text", text: "x".repeat(TRANSCRIPT_LIMITS.tailBytes - 1000) }] } });
  for (const id of ids) f.add(id, [chunk()]);
  assert.equal(f.read()[8]!.told, undefined);
  assert.equal(f.read()[8]!.told!.recipients.length, 1);
});

test("what a change of branch left behind is no part of it", () => {
  const chain = (parent: string | null, records: object[]) => records.map((record) => {
    const linked = { ...record, parentId: parent } as { id: string; parentId: string | null };
    parent = linked.id;
    return linked;
  });
  const start = chain(null, [user(), ...sent("web", "Kept")]);
  const tip = start.at(-1)!.id;
  const dropped = chain(tip, [user(), ...sent("db", "Dropped")]);
  const back = chain(tip, [user("Again")]);
  assert.deepEqual(rows(notice([...start, ...dropped, ...back])), [["web", "Kept", "sent", null]]);
});

test("a send fails only by an error, not by the state its record names", () => {
  assert.deepEqual(rows(notice([user(), ...sent("web", "Hi", { state: "queued" })])), [["web", "Hi", "sent", null]]);
});

test("a fork's notice is told from its whole conversation, what it copied too", () => {
  const own = sent("db", "Mine").map((record) => ({ ...record, timestamp: "2026-12-29T01:00:00.000Z" }));
  const forked = (records: unknown[]) => fleet({ api: records }, "2026-12-29T00-00-00-000Z").read()[0]!.told;
  assert.deepEqual(rows(forked([user(), ...sent("web", "Theirs")])), [["web", "Theirs", "sent", null]]);
  assert.deepEqual(rows(forked([user(), ...sent("web", "Theirs"), user(), ...own])), [["db", "Mine", "sent", null]]);
});

test("rows, texts and answers are bounded, and nothing hostile gets through", () => {
  const long = "a".repeat(NOTICE_LIMITS.text);
  const got = notice([user(), ...sent("web", `\u001b]0;pwn\u0007${long}`, { recipientLabel: "\u001b[31mWeb‮" }), ...sent("web", long), answer("web", long), answer("web", long)])!;
  const [row] = got.recipients;
  assert.equal(row!.label, "Web");
  assert.equal(row!.text.length, NOTICE_LIMITS.text);
  assert.equal(row!.answer!.length, NOTICE_LIMITS.text);
  assert.ok(row!.text.endsWith("…") && !row!.text.includes("pwn"));
  const many = (n: number) => [user(), ...Array.from({ length: n }, (_, i) => sent(`s${i}`, "Hi")).flat()];
  assert.equal(notice(many(NOTICE_LIMITS.rows))!.recipients.length, NOTICE_LIMITS.rows);
  assert.equal(notice(many(NOTICE_LIMITS.rows + 1)), undefined, "never some of them as if they were all");
  const again = [user(), ...Array.from({ length: NOTICE_LIMITS.calls + 1 }, () => sent("web", "Hi")).flat()];
  assert.equal(notice(again), undefined);
  assert.equal(notice([user(), ...sent("we\u001bb", "Hi")]), undefined, "an address that does not survive cleaning names nobody");
});

test("a notice of another machine is rebuilt with these limits, and both ways work with an older version", () => {
  const read = (value: object) => receivedRead({ sessions: [{ ...session("api"), ...value }] }, "box", (t) => t).sessions[0]!;
  const row = { address: "web", label: "Web", text: "Hi", state: "answered", answer: "On it", answers: [1], extra: "no" };
  const here = read({ told: { calls: ["c1"], recipients: [row] }, activation: "act-1" });
  assert.deepEqual(here.told, { calls: ["c1"], recipients: [{ address: "web", label: "Web", text: "Hi", state: "answered", answer: "On it", answers: [1] }] });
  assert.equal(here.activation, "act-1");
  const hostile = read({ told: { calls: ["c1"], recipients: [{ ...row, label: "\u001b[31mWeb‮", host: "b\u0007ox", text: `\u001b]0;pwn\u0007${"a".repeat(NOTICE_LIMITS.text * 2)}`, answer: "\u001b[2Jx" }] } }).told!.recipients[0]!;
  assert.deepEqual([hostile.label, hostile.host, hostile.text.length, hostile.answer], ["Web", "box", NOTICE_LIMITS.text, "x"]);
  const rows = Array.from({ length: NOTICE_LIMITS.rows + 1 }, (_, i) => ({ ...row, address: `s${i}` }));
  for (const bad of [{ calls: ["c1"], recipients: rows }, { calls: Array(NOTICE_LIMITS.calls + 1).fill("c"), recipients: [row] }, { calls: ["c1"], recipients: [{ ...row, state: "other" }] }, { calls: ["c1"], recipients: [{ ...row, address: "a\nb" }] }, { calls: ["c1"], recipients: [] }, "x"]) {
    assert.equal(read({ told: bad }).told, undefined, JSON.stringify(bad).slice(0, 80));
  }
  // An older helper sends neither field, and this side adds none.
  const older = read({});
  assert.ok(!("told" in older) && !("activation" in older));
  assert.equal(PROTOCOL_VERSION, 1);
});
