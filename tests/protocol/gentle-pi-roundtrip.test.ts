// Dev-only: drives the real gentle-pi inbox implementation. Skipped visibly when gentle-pi is not checked out.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { readAllSessions, sendAction } from "../../src/protocol/index.ts";
import { hubDirOf, tempDir } from "./fixtures.ts";

const SOURCE = process.env.GENTLE_PI_DIR ?? `${process.env.HOME}/gentle-pi`;
const ACTIONS = `${SOURCE}/lib/desktop-feed-actions.ts`;
const present = existsSync(ACTIONS);

test("round trip against the real gentle-pi action inbox", { skip: present ? false : `gentle-pi not found at ${SOURCE}` }, async () => {
  const source = (await import(ACTIONS)) as {
    createDesktopActionInbox(options: Record<string, unknown>): { start(): boolean; close(): void };
    watchDesktopActionInbox: unknown;
  };
  const dir = tempDir();
  const calls: string[] = [];
  const inbox = source.createDesktopActionInbox({
    agentDir: dir,
    sessionId: "real-1",
    now: Date.now,
    timers: { set: (fn: () => void, ms: number) => setTimeout(fn, ms), clear: (h: unknown) => clearTimeout(h as NodeJS.Timeout) },
    watch: source.watchDesktopActionInbox,
    owners: {
      setPermissionMode: async () => undefined, cancelJob: async () => undefined,
      cancelSubagent: async (id: string) => { calls.push(`cancel:${id}`); return { data: { cancelled: id } } as never; },
      question: () => undefined, working: () => false, abortTurn: () => { calls.push("abort"); },
      permissionMode: () => "normal", busyAt: () => false,
      questionOpen: () => false, commandSource: () => undefined,
      sendPrompt: (text: string) => { calls.push(`prompt:${text}`); return { queued: false }; },
      answerQuestion: () => false,
    },
  });
  assert.equal(inbox.start(), true);
  try {
    const target = { agentDir: dir, id: "real-1" };
    const opts = { timeoutMs: 5000, pollMs: 10 };
    assert.deepEqual(await sendAction(target, { kind: "send_prompt", text: "hello" }, opts), { status: "accepted", data: { queued: false } });
    assert.deepEqual(await sendAction(target, { kind: "cancel_subagent", id: "a1" }, opts), { status: "accepted", data: { cancelled: "a1" } });
    // Rejections decided by the real owner rules.
    const abort = await sendAction(target, { kind: "abort_turn" }, opts);
    assert.deepEqual([abort.status, (abort as { code?: string }).code], ["rejected", "not_working"]);
    const shell = await sendAction(target, { kind: "send_prompt", text: "!ls" }, opts);
    assert.deepEqual([shell.status, (shell as { code?: string }).code], ["rejected", "terminal_command"]);
    const stale = await sendAction(target, { kind: "answer_question", toolCallId: "gone", option: 0 }, opts);
    assert.deepEqual([stale.status, (stale as { code?: string }).code], ["rejected", "question_mismatch"]);
    assert.deepEqual(calls, ["prompt:hello", "cancel:a1"]);
  } finally {
    inbox.close();
  }
  assert.equal((await sendAction({ agentDir: dir, id: "real-1" }, { kind: "abort_turn" })).status, "unavailable");
});

const TOWER = `${SOURCE}/lib`;
const towerPresent = existsSync(`${TOWER}/tower-hub.ts`) && existsSync(`${TOWER}/tower-actions.ts`);

test("round trip against the real gentle-pi tower hub and inbox", { skip: towerPresent ? false : `gentle-pi tower not found at ${TOWER}` }, async () => {
  const hub = (await import(`${TOWER}/tower-hub.ts`)) as { writeTowerSnapshot(dir: string, s: unknown): void; removeTowerSnapshot(dir: string, id: string): void };
  const snap = (await import(`${TOWER}/tower-snapshot.ts`)) as { buildTowerSnapshot(input: unknown): Record<string, unknown>; chatFromBranch(entries: unknown[]): unknown[] };
  const actions = (await import(`${TOWER}/tower-actions.ts`)) as { consumeTowerActions(hubDir: string, id: string): unknown[] };
  const hubDir = hubDirOf(tempDir());
  const chat = snap.chatFromBranch([
    { type: "message", message: { role: "user", content: "hi", timestamp: 1000 } },
    { type: "message", timestamp: "2026-01-01T00:00:00.000Z", message: { role: "assistant", content: [{ type: "text", text: "hello" }, { type: "thinking", thinking: "x" }] } },
    { type: "message", message: { role: "user", content: "[System-generated wake]" } },
  ]);
  hub.writeTowerSnapshot(hubDir, { pid: process.pid, ...snap.buildTowerSnapshot({
    sessionId: "real-t", cwd: "/work/app", stats: { cost: 0.2, input: 1, output: 1 }, permission: "auto", waiting: true, chat,
    todos: [{ id: 1, title: "Merge", status: "in_progress" }], agents: [{ id: "h1", agent: "gentle-ai-worker", status: "running", lastStep: "edit" }], now: Date.now(),
  }) });

  const [s, ...rest] = readAllSessions({ agentDir: null, hubDir }).sessions;
  assert.deepEqual(rest, []);
  assert.deepEqual([s!.id, s!.source, s!.name, s!.state, s!.tasks.current, s!.permission?.mode], ["real-t", "tower", "app", "blocked", "Merge", "auto"]);
  assert.deepEqual(s!.subagents.map((a) => [a.id, a.name, a.running]), [["h1", "worker", true]]);
  assert.deepEqual(s!.messages, [{ from: "user", to: null, text: "hi", at: 1000 }, { from: "agent", to: null, text: "hello", at: Date.parse("2026-01-01T00:00:00.000Z") }]);
  assert.deepEqual(s!.capabilities, { sendMessage: true, answerQuestion: false, cancelSubagent: true, abortTurn: false });

  const got: unknown[] = [];
  const drain = setInterval(() => got.push(...actions.consumeTowerActions(hubDir, "real-t")), 10);
  try {
    const opts = { timeoutMs: 5000, pollMs: 10 };
    assert.deepEqual(await sendAction(s!, { kind: "send_prompt", text: "hello there" }, opts), { status: "consumed" });
    assert.deepEqual(await sendAction(s!, { kind: "cancel_subagent", id: "h1" }, opts), { status: "consumed" });
  } finally { clearInterval(drain); }
  // Every file was a valid action for the real parser: none was dropped.
  assert.deepEqual(got, [{ type: "message", sessionId: "real-t", text: "hello there" }, { type: "cancel-helper", sessionId: "real-t", helperId: "h1" }]);

  hub.removeTowerSnapshot(hubDir, "real-t");
  assert.equal((await sendAction(s!, { kind: "send_prompt", text: "late" })).status, "unavailable");
});
