import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readAllSessions, sendAction, towerHubDir, watchAllSessions } from "../../src/protocol/index.ts";
import { choiceQuestion, fakeInboxOwner, hubDirOf, publish, publishTower, snapshot, tempDir, towerSnapshot, writeTowerFile } from "./fixtures.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const deadPid = () => { const child = spawnSync(process.execPath, ["-e", ""]); return child.pid!; };
const inboxOf = (hub: string, id: string) => join(hub, "..", "inbox", id);

test("the hub follows gentle-pi's resolution: GENTLE_TOWER_HOME, else ~/.gentle-shell/tower/sessions", () => {
  assert.equal(towerHubDir({ GENTLE_TOWER_HOME: "/x/hub" }, "/home/u"), "/x/hub");
  assert.equal(towerHubDir({ GENTLE_TOWER_HOME: "" }, "/home/u"), "/home/u/.gentle-shell/tower/sessions");
});

test("one session per id from both sources: desktop fields win, tower adds chat; tower-only sessions keep their source", () => {
  const agentDir = tempDir();
  const hubDir = hubDirOf(tempDir());
  publish(agentDir, snapshot({}, "both-1"));
  publishTower(hubDir, towerSnapshot({ name: "tower name", notice: { text: "Stopped worker", ok: true, at: 5 } }, "both-1"));
  publishTower(hubDir, towerSnapshot({ waiting: true, phase: "apply", permission: "yolo" }, "tower-1"));

  const { sessions, skipped } = readAllSessions({ agentDir, hubDir, machine: "pc" });
  assert.deepEqual(skipped, []);
  assert.deepEqual(sessions.map((s) => [s.id, s.source]), [["both-1", "both"], ["tower-1", "tower"]]);

  const both = sessions[0]!;
  assert.deepEqual([both.name, both.project.branch, both.state, both.agentDir, both.hubDir], ["Main", "main", "working", agentDir, hubDir]);
  assert.deepEqual(both.messages, [{ from: "user", to: null, text: "hi", at: 1000 }, { from: "agent", to: null, text: "hello", at: null }]);
  assert.deepEqual(both.notice, { text: "Stopped worker", ok: true, at: 5 });

  const tower = sessions[1]!;
  assert.deepEqual([tower.name, tower.machine, tower.agentDir, tower.hubDir, tower.state, tower.phase], ["app", "pc", null, hubDir, "blocked", "apply"]);
  assert.deepEqual(tower.permission, { mode: "yolo", yolo: true });
  assert.deepEqual([tower.tasks.done, tower.tasks.total, tower.tasks.open, tower.tasks.current], [1, 3, 2, "Merge"]);
  assert.deepEqual(tower.subagents.map((a) => [a.id, a.name, a.state, a.step, a.running]), [["h1", "worker", "running", "editing", true]]);
  // A tower question has no content: it is shown as waiting and is answered only in its terminal.
  assert.deepEqual([tower.question?.kind, tower.question?.answerable, tower.question?.toolCallId], ["consent", false, null]);
  assert.deepEqual(tower.capabilities, { sendMessage: true, answerQuestion: false, cancelSubagent: true, abortTurn: false });
});

test("tower files are untrusted: text is sanitized, bad files are skipped with a reason, an unsafe hub is refused", () => {
  const hubDir = hubDirOf(tempDir());
  const evil = "x\u001b]0;pwn\u0007\u001b[2Jy\u202Ez";
  publishTower(hubDir, towerSnapshot({ name: evil, chat: [{ role: "agent", text: evil, at: 1 }], todos: [{ id: 1, title: evil, status: "pending" }] }, "good"));
  writeTowerFile(hubDir, "corrupt.json", "{not json");
  writeTowerFile(hubDir, "renamed.json", towerSnapshot({}, "other"));
  writeTowerFile(hubDir, "old.json", { ...towerSnapshot({}, "old"), version: 2 });
  writeTowerFile(hubDir, "dead.json", towerSnapshot({ pid: deadPid() }, "dead"));
  writeTowerFile(hubDir, "big.json", towerSnapshot({ said: "z".repeat(70 * 1024) }, "big"));

  const { sessions, skipped } = readAllSessions({ agentDir: null, hubDir });
  assert.deepEqual(sessions.map((s) => s.id), ["good"]);
  assert.doesNotMatch(JSON.stringify(sessions), /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202e]/);
  assert.deepEqual([sessions[0]!.name, sessions[0]!.messages[0]!.text, sessions[0]!.tasks.items[0]!.title], ["xyz", "xyz", "xyz"]);
  assert.deepEqual(Object.fromEntries(skipped.map((e) => [e.file, `${e.source}:${e.reason}`])), {
    "big.json": "tower:too-large", "corrupt.json": "tower:corrupt", "dead.json": "tower:dead-process", "old.json": "tower:unsupported-schema", "renamed.json": "tower:name-mismatch",
  });

  const root = tempDir();
  symlinkSync(hubDir, join(root, "linked"));
  assert.deepEqual(readAllSessions({ agentDir: null, hubDir: join(root, "linked") }).skipped.map((e) => e.reason), ["unsafe-directory"]);
  assert.deepEqual(readAllSessions({ agentDir: null, hubDir: join(root, "missing") }), { sessions: [], skipped: [] });
});

test("a message to a tower session is queued in its inbox the way the tower writes it, and reported consumed only once it is taken", async () => {
  const hubDir = hubDirOf(tempDir());
  publishTower(hubDir, towerSnapshot({}, "t1"));
  const target = { id: "t1", agentDir: null, hubDir };

  const queued = await sendAction(target, { kind: "send_prompt", text: "  hello  " }, { timeoutMs: 80, pollMs: 5 });
  assert.deepEqual(queued, { status: "queued" });
  const inbox = inboxOf(hubDir, "t1");
  const files = readdirSync(inbox);
  assert.equal(files.length, 1);
  assert.match(files[0]!, /^\d{15}-\d{6}-[0-9a-f]{12}\.json$/);
  assert.equal(statSync(join(inbox, files[0]!)).mode & 0o777, 0o600);
  assert.equal(statSync(inbox).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(readFileSync(join(inbox, files[0]!), "utf8")), { type: "message", sessionId: "t1", text: "hello" });
  rmSync(join(inbox, files[0]!));

  const consumer = setInterval(() => { for (const f of readdirSync(inbox)) if (!f.startsWith(".")) rmSync(join(inbox, f)); }, 5);
  try {
    assert.deepEqual(await sendAction(target, { kind: "cancel_subagent", id: "h1" }, { timeoutMs: 2000, pollMs: 5 }), { status: "consumed" });
  } finally { clearInterval(consumer); }

  // The tower carries no question content and no abort: refused before anything is written.
  assert.equal((await sendAction(target, { kind: "answer_question", toolCallId: "c", option: 0 })).status, "unavailable");
  assert.equal((await sendAction(target, { kind: "abort_turn" })).status, "unavailable");
  assert.equal((await sendAction(target, { kind: "cancel_subagent", id: "../x" })).status, "rejected");
  assert.deepEqual(readdirSync(inbox), []);

  rmSync(join(hubDir, "t1.json"));
  assert.equal((await sendAction(target, { kind: "send_prompt", text: "late" })).status, "unavailable");
  assert.deepEqual(readdirSync(inbox), []);
});

test("a session served by both channels uses the desktop inbox while it is live, and its capabilities follow it", async () => {
  const agentDir = tempDir();
  const hubDir = hubDirOf(tempDir());
  publish(agentDir, snapshot({ pendingQuestion: choiceQuestion() }, "s1"));
  publishTower(hubDir, towerSnapshot({}, "s1"));
  assert.deepEqual(readAllSessions({ agentDir, hubDir }).sessions[0]!.capabilities, { sendMessage: true, answerQuestion: false, cancelSubagent: true, abortTurn: false });

  const owner = fakeInboxOwner(agentDir, "s1", () => ({ ok: true, data: { queued: false } }));
  try {
    const [s] = readAllSessions({ agentDir, hubDir }).sessions;
    assert.deepEqual(s!.capabilities, { sendMessage: true, answerQuestion: true, cancelSubagent: true, abortTurn: true });
    assert.deepEqual(await sendAction(s!, { kind: "send_prompt", text: "hi" }, { timeoutMs: 2000, pollMs: 5 }), { status: "accepted", data: { queued: false } });
    assert.equal(existsSync(inboxOf(hubDir, "s1")), false);
  } finally { owner.close(); }
});

test("one watcher covers both folders, attaches the hub when it appears later, and one dispose closes everything", async () => {
  const agentDir = tempDir();
  const hubDir = hubDirOf(tempDir());
  mkdirSync(join(agentDir, "desktop", "sessions"), { recursive: true, mode: 0o700 });
  let calls = 0;
  const opened: string[] = [];
  let closed = 0;
  const fire = new Map<string, () => void>();
  const stop = watchAllSessions({ agentDir, hubDir }, () => { calls++; }, {
    debounceMs: 10, pollMs: 30,
    watch: (dir, onChange) => {
      if (!existsSync(dir)) throw new Error("ENOENT");
      opened.push(dir); fire.set(dir, onChange); return () => { closed++; };
    },
  });
  try {
    assert.deepEqual(opened, [join(agentDir, "desktop", "sessions")]);
    mkdirSync(hubDir, { recursive: true, mode: 0o700 });
    await sleep(120);
    assert.deepEqual(opened, [join(agentDir, "desktop", "sessions"), hubDir]);
  } finally { stop(); }
  const before = calls;
  fire.get(hubDir)!();
  await sleep(40);
  assert.equal(calls, before, "nothing fires after dispose");
  assert.equal(closed, 2);
});
