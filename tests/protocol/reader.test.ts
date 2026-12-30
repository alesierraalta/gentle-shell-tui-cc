import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readSessions } from "../../src/protocol/index.ts";
import { feedName } from "../../src/protocol/wire.ts";
import { choiceQuestion, feedDirOf, publish, snapshot, tempDir, writeFeedFile } from "./fixtures.ts";

test("returns a live session with everything the UI needs, tagged with the injected machine", () => {
  const dir = tempDir();
  const snap = snapshot({ pendingQuestion: choiceQuestion() });
  publish(dir, snap);
  const { sessions, skipped } = readSessions(dir, { machine: "laptop" });
  assert.deepEqual(skipped, []);
  assert.equal(sessions.length, 1);
  const s = sessions[0]!;
  assert.deepEqual([s.id, s.name, s.machine, s.pid, s.agentDir], ["sess-1", "Main", "laptop", process.pid, dir]);
  assert.deepEqual(s.project, { cwd: "/work/app", branch: "main", dirty: 3 });
  assert.deepEqual([s.state, s.activityLabel], ["working", "Working · 1 agent · 1 job"]);
  assert.deepEqual([s.tasks.done, s.tasks.total, s.tasks.open, s.tasks.current], [0, 2, 2, "Write reader"]);
  assert.deepEqual(s.tasks.items.map((t) => [t.id, t.title, t.state, t.note]), [[1, "Write reader", "in_progress", null], [2, "Write client", "pending", "later"]]);
  assert.deepEqual(s.subagents.map((a) => [a.id, a.name, a.state, a.step, a.running]), [["a1", "worker", "running", "editing", true], ["a2", "explore", "completed", "done", false]]);
  assert.deepEqual(s.jobs.running.map((j) => j.label), ["npm test"]);
  assert.deepEqual(s.jobs.recent.map((j) => [j.label, j.status, j.exitCode]), [["build", "completed", 0]]);
  assert.equal(s.question?.toolCallId, "call-1");
  assert.equal(s.question?.answerable, true);
  assert.equal(s.updatedAt, Date.parse(snap.updatedAt));
});

test("sanitizes every foreign string that leaves the reader", () => {
  const dir = tempDir();
  const evil = "x\u001b]0;pwn\u0007\u001b[2Jy\u202Ez";
  const snap = snapshot();
  snap.identity.sessionName = evil;
  snap.project.branch = evil;
  snap.todo.items[0]!.title = evil;
  snap.agents!.items[0]!.step = evil;
  snap.jobs!.running[0]!.label = evil;
  snap.activity.label = evil;
  snap.pendingQuestion = choiceQuestion({ question: evil, options: [{ label: evil, description: evil }] });
  publish(dir, snap);
  const [s] = readSessions(dir).sessions;
  assert.ok(s);
  const text = JSON.stringify(s);
  assert.doesNotMatch(text, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202e]/);
  assert.equal(s.name, "xyz");
  assert.equal(s.question?.options[0]?.label, "xyz");
});

test("bad files become skipped entries with a reason and never throw; good ones survive", () => {
  const dir = tempDir();
  publish(dir, snapshot({}, "good"));
  writeFeedFile(dir, "corrupt.json", "{not json");
  writeFeedFile(dir, "half.json", '{"schema":"gentle-shell.desktop-feed/v1","identity":{"sessi');
  writeFeedFile(dir, "empty.json", "");
  writeFeedFile(dir, "array.json", "[]");
  writeFeedFile(dir, `${feedName("old")}.json`, { ...snapshot({}, "old"), schema: "gentle-shell.desktop-feed/v2" });
  writeFeedFile(dir, `${feedName("nopid")}.json`, (() => { const s = snapshot({}, "nopid"); (s.identity as { pid: unknown }).pid = "7"; return s; })());
  writeFeedFile(dir, "renamed.json", snapshot({}, "claims-another-name"));
  writeFeedFile(dir, `${feedName("stale")}.json`, snapshot({ updatedAt: new Date(Date.now() - 25 * 3600_000).toISOString() }, "stale"));
  writeFeedFile(dir, `${feedName("big")}.json`, JSON.stringify({ ...snapshot({}, "big"), pad: "x".repeat(4096) }));
  writeFeedFile(dir, "notes.txt", "ignored, not a feed file");

  const { sessions, skipped } = readSessions(dir, { maxBytes: 3000 });
  assert.deepEqual(sessions.map((s) => s.id), ["good"]);
  const reasons = Object.fromEntries(skipped.map((e) => [e.file, e.reason]));
  assert.deepEqual(reasons, {
    "corrupt.json": "corrupt",
    "half.json": "corrupt",
    "empty.json": "corrupt",
    "array.json": "invalid",
    [`${feedName("old")}.json`]: "unsupported-schema",
    [`${feedName("nopid")}.json`]: "invalid",
    "renamed.json": "name-mismatch",
    [`${feedName("stale")}.json`]: "stale",
    [`${feedName("big")}.json`]: "too-large",
  });
});

test("a snapshot whose publisher process is gone is skipped as dead-process", () => {
  const dir = tempDir();
  const child = spawnSync(process.execPath, ["-e", ""]);
  assert.ok(child.pid);
  const snap = snapshot({}, "ghost");
  snap.identity.pid = child.pid;
  publish(dir, snap);
  const { sessions, skipped } = readSessions(dir);
  assert.deepEqual(sessions, []);
  assert.deepEqual(skipped.map((e) => e.reason), ["dead-process"]);
});

test("symlinked feed files and a symlinked sessions folder are refused", () => {
  const dir = tempDir();
  const outside = tempDir("pcc-outside-");
  const target = writeFeedFile(outside, "target.json", snapshot({}, "linked"));
  mkdirSync(feedDirOf(dir), { recursive: true, mode: 0o700 });
  symlinkSync(target, join(feedDirOf(dir), `${feedName("linked")}.json`));
  assert.deepEqual(readSessions(dir).skipped.map((e) => e.reason), ["unsafe-file"]);

  const other = tempDir();
  mkdirSync(join(other, "desktop"), { mode: 0o700 });
  symlinkSync(feedDirOf(outside), feedDirOf(other));
  const result = readSessions(other);
  assert.deepEqual(result.sessions, []);
  assert.deepEqual(result.skipped.map((e) => e.reason), ["unsafe-directory"]);
});

test("a missing agent dir or sessions folder is simply empty", () => {
  const dir = tempDir();
  assert.deepEqual(readSessions(dir), { sessions: [], skipped: [] });
  rmSync(dir, { recursive: true });
  assert.deepEqual(readSessions(dir), { sessions: [], skipped: [] });
});

test("only questions the protocol can answer remotely are marked answerable", () => {
  const one = [{ label: "A", description: null }];
  const cases: Record<string, ReturnType<typeof choiceQuestion>> = {
    single: choiceQuestion({ toolCallId: "t-single" }),
    multi: choiceQuestion({ toolCallId: "t-multi", multi: true, terminalOnly: true }),
    twoQuestions: choiceQuestion({ toolCallId: "t-two", kind: "questionnaire", terminalOnly: true, questions: [choiceQuestion().questions[0]!, choiceQuestion().questions[0]!] }),
    consent: choiceQuestion({ toolCallId: null, kind: "consent", tool: null, options: [], terminalOnly: true, questions: [{ question: "?", header: null, options: [], multi: false, custom: false, context: null }] }),
    dialog: choiceQuestion({ toolCallId: "d-1", kind: "prompt", tool: null, promptKind: "input", options: [], custom: true, questions: [{ question: "Name?", header: null, options: [], multi: false, custom: true, context: null }] }),
    noOptions: choiceQuestion({ toolCallId: "t-none", options: [], questions: [{ question: "?", header: null, options: [], multi: false, custom: true, context: null }] }),
    flagLies: choiceQuestion({ toolCallId: "t-lie", options: one, multi: true, terminalOnly: false }),
  };
  const result: Record<string, boolean> = {};
  for (const [name, q] of Object.entries(cases)) {
    const d = tempDir();
    publish(d, snapshot({ pendingQuestion: q }, `s-${name}`));
    result[name] = readSessions(d).sessions[0]!.question!.answerable;
  }
  assert.deepEqual(result, { single: true, multi: false, twoQuestions: false, consent: false, dialog: false, noOptions: false, flagLies: false });
});

test("C2 reads the context of a question, bounded, sanitized and without blank parts", () => {
  const dir = tempDir();
  const context = { happening: "  \u001b[31mred\u001b[0m alert ", done: "x".repeat(9000), risk: "   ", recommendation: 7, ifUnanswered: null };
  const q = choiceQuestion() as unknown as { questions: Array<Record<string, unknown>> };
  q.questions[0]!.context = context;
  publish(dir, snapshot({ pendingQuestion: q as never }));
  const read = readSessions(dir).sessions[0]!.question!.parts[0]!.context!;
  assert.equal(read.happening, "red alert");
  assert.ok(read.done!.length > 1000 && read.done!.length <= 2001);
  assert.deepEqual([read.risk, read.recommendation, read.ifUnanswered], [null, null, null]);
});

test("C31 the changed files of the feed are read, without the deleted ones, bounded and sanitized", () => {
  const dir = tempDir();
  const file = (path: string, status = "modified") => ({ path, status, added: 1, deleted: 0 });
  publish(dir, snapshot({ changes: { files: [file("src/a.ts"), file("gone.ts", "deleted"), file("b\u001b[2J.ts", "untracked"), file(""), 7] } } as never));
  assert.deepEqual(readSessions(dir).sessions[0]!.files, ["src/a.ts", "b.ts"]);
});

test("keeps the Herdr pane a session published, and no id that is not one", () => {
  const dir = tempDir();
  publish(dir, snapshot({ identity: { ...snapshot({}, "a").identity, herdr: { paneId: "w1:p4", env: true } } } as never, "a"));
  publish(dir, snapshot({ identity: { ...snapshot({}, "b").identity, herdr: { paneId: "--help", env: true } } } as never, "b"));
  const byId = new Map(readSessions(dir).sessions.map((s) => [s.id, s.herdr]));
  assert.deepEqual(byId.get("a"), { paneId: "w1:p4" });
  assert.equal(byId.get("b"), null);
});

test("T41a tool_permission prompt is answerable only when all four fields are valid, with the whole actionText", () => {
  const longCmd = `echo "start" && ${"ls -la /some/long/path/".repeat(120)}end`;
  const validPrompt = (overrides: Record<string, unknown> = {}) => ({
    kind: "prompt",
    toolCallId: "dialog-1",
    tool: null,
    promptKind: "select",
    remoteKind: "tool_permission",
    actionText: longCmd,
    digest: "sha256:abc123def456",
    allowedOptions: [0, 2],
    terminalOnly: false,
    questions: [{
      question: "Allow bash command?",
      header: "Permission",
      options: [
        { label: "Allow once", description: null },
        { label: "Allow for this session", description: null },
        { label: "Deny", description: null },
      ],
      multi: false,
      custom: false,
      context: null,
    }],
    ...overrides,
  });

  const okDir = tempDir();
  publish(okDir, snapshot({ pendingQuestion: validPrompt() as never }, "ok"));
  const q = readSessions(okDir).sessions[0]!.question!;
  assert.equal(q.answerable, true);
  assert.equal(q.remoteKind, "tool_permission");
  assert.equal(q.digest, "sha256:abc123def456");
  assert.deepEqual(q.allowedOptions, [0, 2]);
  assert.ok(longCmd.length > 2000);
  assert.equal(q.actionText, longCmd);

  const colored = tempDir();
  publish(colored, snapshot({ pendingQuestion: validPrompt({ actionText: "echo \u001b[31mstart" }) as never }, "ok"));
  assert.equal(readSessions(colored).sessions[0]!.question!.answerable, false);

  const twoAccents = tempDir();
  publish(twoAccents, snapshot({ pendingQuestion: validPrompt({ actionText: "cat caf\u0065\u0301" }) as never }, "ok"));
  assert.equal(readSessions(twoAccents).sessions[0]!.question!.answerable, false, "drawn the same as the one-letter form");

  const badCases: Record<string, Record<string, unknown>> = {
    missingRemoteKind: { remoteKind: undefined },
    wrongRemoteKind: { remoteKind: "confirm" },
    missingDigest: { digest: undefined },
    emptyDigest: { digest: "" },
    whitespaceDigest: { digest: "bad digest" },
    controlDigest: { digest: "abc\n123" },
    missingActionText: { actionText: undefined },
    emptyActionText: { actionText: "" },
    controlOnlyActionText: { actionText: "\u001b[31m   \u001b[0m" },
    missingAllowedOptions: { allowedOptions: undefined },
    emptyAllowedOptions: { allowedOptions: [] },
    outOfRangeAllowed: { allowedOptions: [0, 3] },
    negativeAllowed: { allowedOptions: [-1] },
    duplicateAllowed: { allowedOptions: [0, 0] },
    terminalOnlyTrue: { terminalOnly: true },
    nullToolCallId: { toolCallId: null },
    consentEvenWithFields: { kind: "consent" },
    genericSelect: { remoteKind: undefined, promptKind: "select" },
    genericConfirm: { remoteKind: undefined, promptKind: "confirm" },
    genericInput: { remoteKind: undefined, promptKind: "input", custom: true },
  };
  for (const [name, overrides] of Object.entries(badCases)) {
    const d = tempDir();
    publish(d, snapshot({ pendingQuestion: validPrompt(overrides) as never }, `bad-${name}`));
    assert.equal(readSessions(d).sessions[0]!.question!.answerable, false, name);
  }
});

test("T35b the turn count is read, and one that is no count stays absent", () => {
  const read = (turns: unknown) => {
    const dir = tempDir();
    publish(dir, snapshot({ stats: { turns } } as never));
    return readSessions(dir).sessions[0]!;
  };
  assert.equal(read(0).turns, 0);
  assert.equal(read(7).turns, 7);
  for (const bad of [undefined, null, -1, 1.5, "7"]) assert.equal("turns" in read(bad), false, String(bad));
});

test("what a session says is pending is read, and anything not boolean is left unknown", () => {
  const read = (pending: unknown) => {
    const dir = tempDir();
    publish(dir, { ...snapshot(), ...{ pending } });
    return readSessions(dir).sessions[0]!.pending;
  };
  assert.deepEqual(read({ messages: true, compacting: false }), { messages: true, compacting: false });
  assert.deepEqual(read({ messages: "yes", compacting: true }), { compacting: true });
  for (const bad of [undefined, null, true, {}, { messages: 1, compacting: "no" }]) assert.equal(read(bad), undefined);
});
