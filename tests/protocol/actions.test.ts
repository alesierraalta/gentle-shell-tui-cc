import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { sendAction } from "../../src/protocol/index.ts";
import { feedName, sessionsDir } from "../../src/protocol/wire.ts";
import { fakeInboxOwner, hubDirOf, publishTower, tempDir, towerSnapshot, type FakeAction } from "./fixtures.ts";

const session = (agentDir: string, id = "sess-1") => ({ agentDir, id });

test("writes the action exactly as the inbox expects: schema, keys, id-named 0600 file, no temp leftovers", async () => {
  const dir = tempDir();
  const inboxDir = join(dir, "desktop", "inbox", feedName("sess-1"));
  const owner = fakeInboxOwner(dir, "sess-1", () => ({ ok: true, data: { queued: true } }));
  const outcome = await sendAction(session(dir), { kind: "send_prompt", text: "hello\r\nworld" }, { timeoutMs: 2000, pollMs: 5 });
  owner.close();
  assert.deepEqual(outcome, { status: "accepted", data: { queued: true } });
  const action = JSON.parse(owner.seen[0]!) as FakeAction;
  assert.deepEqual(Object.keys(action).sort(), ["args", "createdAt", "id", "kind", "schema", "sessionId"]);
  assert.equal(action.schema, "gentle-shell.desktop-action/v1");
  assert.match(action.id, /^[A-Za-z0-9_-]{1,64}$/);
  assert.equal(action.sessionId, "sess-1");
  assert.deepEqual([action.kind, action.args], ["send_prompt", { text: "hello\nworld" }]);
  assert.ok(Math.abs(Date.parse(action.createdAt) - Date.now()) < 5000);
  assert.equal(readdirSync(inboxDir).filter((f) => f !== ".owner").length, 0);
});

test("the action file is private (0600) while it waits in the inbox", async () => {
  const dir = tempDir();
  const owner = fakeInboxOwner(dir, "sess-1");
  const inboxDir = join(dir, "desktop", "inbox", feedName("sess-1"));
  owner.close();
  const pending = sendAction(session(dir), { kind: "abort_turn" }, { timeoutMs: 150, pollMs: 5 });
  await new Promise((r) => setTimeout(r, 40));
  const files = readdirSync(inboxDir).filter((f) => f.endsWith(".json"));
  assert.equal(files.length, 1);
  assert.equal(statSync(join(inboxDir, files[0]!)).mode & 0o777, 0o600);
  await pending;
});

test("supports answer_question (always via the session), cancel_subagent and abort_turn", async () => {
  const dir = tempDir();
  const seen: Array<[string, Record<string, unknown>]> = [];
  const owner = fakeInboxOwner(dir, "sess-1", (a) => { seen.push([a.kind, a.args]); return { ok: true, data: {} }; });
  const opts = { timeoutMs: 2000, pollMs: 5 };
  await sendAction(session(dir), { kind: "answer_question", toolCallId: "call-1", option: 1 }, opts);
  await sendAction(session(dir), { kind: "answer_question", toolCallId: "call-1", text: "because" }, opts);
  await sendAction(session(dir), { kind: "cancel_subagent", id: "a1" }, opts);
  await sendAction(session(dir), { kind: "abort_turn" }, opts);
  owner.close();
  assert.deepEqual(seen, [
    ["answer_question", { toolCallId: "call-1", option: 1, via: "session" }],
    ["answer_question", { toolCallId: "call-1", text: "because", via: "session" }],
    ["cancel_subagent", { id: "a1" }],
    ["abort_turn", {}],
  ]);
});

test("a refusal comes back as rejected with the owner's code and a sanitized message", async () => {
  const dir = tempDir();
  const owner = fakeInboxOwner(dir, "sess-1", () => ({ ok: false, error: { code: "not_working", message: "The agent \u001b[31mis not working\u001b[0m" } }));
  const outcome = await sendAction(session(dir), { kind: "abort_turn" }, { timeoutMs: 2000, pollMs: 5 });
  owner.close();
  assert.deepEqual(outcome, { status: "rejected", code: "not_working", message: "The agent is not working" });
});

test("an owner that never answers times out, and the unread action is retracted so it cannot run later", async () => {
  const dir = tempDir();
  const owner = fakeInboxOwner(dir, "sess-1");
  owner.close();
  const outcome = await sendAction(session(dir), { kind: "send_prompt", text: "hi" }, { timeoutMs: 80, pollMs: 5 });
  assert.deepEqual(outcome, { status: "timeout", retracted: true });
  assert.deepEqual(readdirSync(join(dir, "desktop", "inbox", feedName("sess-1"))).filter((f) => f.endsWith(".json")), []);
});

test("no inbox owner: missing inbox, missing marker and a dead owner pid are unavailable and write nothing", async () => {
  const dir = tempDir();
  assert.equal((await sendAction(session(dir), { kind: "abort_turn" })).status, "unavailable");

  const inbox = join(dir, "desktop", "inbox", feedName("sess-1"));
  mkdirSync(inbox, { recursive: true, mode: 0o700 });
  assert.equal((await sendAction(session(dir), { kind: "abort_turn" })).status, "unavailable");

  const dead = spawnSync(process.execPath, ["-e", ""]).pid!;
  writeFileSync(join(inbox, ".owner"), JSON.stringify({ pid: dead }), { mode: 0o600 });
  const outcome = await sendAction(session(dir), { kind: "abort_turn" });
  assert.equal(outcome.status, "unavailable");
  assert.equal(readdirSync(inbox).filter((f) => f !== ".owner").length, 0);
  assert.equal(existsSync(join(dir, "desktop", "outbox")), false);
});

test("requests the protocol would refuse are rejected locally without writing a file", async () => {
  const dir = tempDir();
  const owner = fakeInboxOwner(dir, "sess-1", () => ({ ok: true, data: {} }));
  const bad = [
    { kind: "send_prompt", text: "   " },
    { kind: "send_prompt", text: "a".repeat(4001) },
    { kind: "send_prompt", text: "bell\u0007" },
    { kind: "answer_question", toolCallId: "c", option: 0, text: "both" },
    { kind: "answer_question", toolCallId: "c" },
    { kind: "answer_question", toolCallId: "c", text: "line\nbreak" },
    { kind: "answer_question", toolCallId: "c", option: -1 },
    { kind: "cancel_subagent", id: "" },
  ] as const;
  for (const request of bad) {
    const outcome = await sendAction(session(dir), request as never, { timeoutMs: 200, pollMs: 5 });
    assert.equal(outcome.status, "rejected", JSON.stringify(request));
    assert.equal((outcome as { code: string }).code, "invalid_action");
  }
  owner.close();
  assert.deepEqual(owner.seen, []);
});

test("a caller that stops waiting leaves no timer, and the written action stays for the session with an honest outcome", async () => {
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
  const before = timers();
  const options = () => { const stop = new AbortController(); return { stop, send: { signal: stop.signal, timeoutMs: 60_000, pollMs: 60_000 } }; };

  const dir = tempDir();
  fakeInboxOwner(dir, "sess-1").close();
  const inbox = join(dir, "desktop", "inbox", "sess-1");
  const desktop = options();
  const pending = sendAction(session(dir), { kind: "send_prompt", text: "hi" }, desktop.send);
  assert.equal(timers(), before + 1);
  desktop.stop.abort();
  assert.equal(timers(), before);
  assert.deepEqual(await pending, { status: "timeout", retracted: false });
  assert.equal(readdirSync(inbox).filter((f) => f.endsWith(".json")).length, 1);

  const hubDir = hubDirOf(tempDir());
  publishTower(hubDir, towerSnapshot({}, "t1"));
  const tower = options();
  const queued = sendAction({ id: "t1", hubDir }, { kind: "send_prompt", text: "hi" }, tower.send);
  tower.stop.abort();
  assert.equal(timers(), before);
  assert.deepEqual(await queued, { status: "queued" });
  assert.equal(readdirSync(join(hubDir, "..", "inbox", "t1")).length, 1);
});

test("a dialog's id is refused even when the session's file says nothing about it", async () => {
  const dir = tempDir();
  const owner = fakeInboxOwner(dir, "sess-1", () => ({ ok: true, data: {} }));
  const outcome = await sendAction(session(dir), { kind: "answer_question", toolCallId: "dialog-7", option: 0 }, { timeoutMs: 200, pollMs: 5 });
  owner.close();
  assert.equal(outcome.status, "rejected");
  assert.equal(owner.seen.length, 0);
});

test("a pending permission with an ordinary id is refused by its kind", async () => {
  const dir = tempDir();
  mkdirSync(sessionsDir(dir), { recursive: true });
  writeFileSync(join(sessionsDir(dir), `${feedName("sess-1")}.json`), JSON.stringify({ pendingQuestion: { kind: "prompt", toolCallId: "call-1" } }), { mode: 0o600 });
  const owner = fakeInboxOwner(dir, "sess-1", () => ({ ok: true, data: {} }));
  const outcome = await sendAction(session(dir), { kind: "answer_question", toolCallId: "call-1", option: 0 }, { timeoutMs: 200, pollMs: 5 });
  owner.close();
  assert.equal(outcome.status, "rejected");
  assert.equal(owner.seen.length, 0);
});

test("T41a dialog- succeeds only with matching digest, option in allowedOptions, and valid live tool_permission snapshot", async () => {
  const dir = tempDir();
  mkdirSync(sessionsDir(dir), { recursive: true });
  const live = {
    pendingQuestion: {
      kind: "prompt",
      toolCallId: "dialog-7",
      remoteKind: "tool_permission",
      actionText: "rm -rf ./tmp/build",
      digest: "sha256:good-digest",
      allowedOptions: [0, 2],
      terminalOnly: false,
      questions: [{
        question: "Allow bash?",
        header: "Permission",
        options: [{ label: "Allow once" }, { label: "Always allow" }, { label: "Deny" }],
        multi: false,
        custom: false,
      }],
    },
  };
  writeFileSync(join(sessionsDir(dir), `${feedName("sess-1")}.json`), JSON.stringify(live), { mode: 0o600 });
  const owner = fakeInboxOwner(dir, "sess-1", () => ({ ok: true, data: {} }));
  const opts = { timeoutMs: 500, pollMs: 5 };

  // Valid request forwards digest in wire args.
  const ok = await sendAction(session(dir), { kind: "answer_question", toolCallId: "dialog-7", option: 2, digest: "sha256:good-digest" }, opts);
  assert.equal(ok.status, "accepted");
  assert.deepEqual((JSON.parse(owner.seen[0]!) as FakeAction).args, { toolCallId: "dialog-7", option: 2, via: "session", digest: "sha256:good-digest" });

  // Wrong digest, missing digest, empty digest, blocked option, free text are all rejected without writing.
  const rejectedRequests = [
    { kind: "answer_question", toolCallId: "dialog-7", option: 0 },
    { kind: "answer_question", toolCallId: "dialog-7", option: 0, digest: "" },
    { kind: "answer_question", toolCallId: "dialog-7", option: 0, digest: "sha256:wrong-digest" },
    { kind: "answer_question", toolCallId: "dialog-7", option: 1, digest: "sha256:good-digest" },
    { kind: "answer_question", toolCallId: "dialog-7", text: "yes", digest: "sha256:good-digest" },
  ] as const;
  for (const req of rejectedRequests) {
    const out = await sendAction(session(dir), req as never, opts);
    assert.equal(out.status, "rejected", JSON.stringify(req));
  }
  owner.close();
  assert.equal(owner.seen.length, 1);
});
