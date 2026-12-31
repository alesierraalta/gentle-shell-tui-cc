import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  type AwayEvent,
  type AwayState,
  awayStateDir,
  claimNotice,
  createAwayState,
  diffAway,
  formatAwayNotice,
  isClaimed,
  keepPending,
  markSeen,
  parseHerdrFocused,
  pruneClaims,
  pruneOverPending,
  recordFocus,
  readFocus,
} from "../../src/command-center/away.ts";
import { sessionKey } from "../../src/protocol/sessions.ts";
import type { SessionView } from "../../src/protocol/types.ts";

function makeSession(overrides: Partial<SessionView> = {}): SessionView {
  return {
    id: overrides.id ?? "s1",
    machine: overrides.machine ?? "host-a",
    name: overrides.name ?? "api",
    project: overrides.project ?? { cwd: "/work/api", name: "api" },
    state: overrides.state ?? "idle",
    question: overrides.question ?? null,
    failure: overrides.failure ?? undefined,
    inferred: overrides.inferred ?? false,
    unreachable: overrides.unreachable ?? false,
    activeSubagents: overrides.activeSubagents ?? 0,
    subagents: overrides.subagents ?? [],
    jobs: overrides.jobs ?? { running: [], completed: 0 },
    messages: overrides.messages ?? [],
    updatedAt: overrides.updatedAt ?? 1000,
    activeAt: overrides.activeAt ?? null,
    turns: overrides.turns,
    capabilities: overrides.capabilities ?? { sendMessage: true, answerQuestion: true, cancel: true },
  } as SessionView;
}

const ask = (toolCallId: string, openedAt = 2000, question = "SECRET PERMISSION TEXT") => ({
  kind: "confirm" as const,
  toolCallId,
  openedAt,
  parts: [{ header: "Permission", question, options: [] }],
  question,
  header: "Permission",
  options: [],
  multi: false,
  custom: false,
  secret: false,
  answered: false,
} as never);

test("first reading emits nothing", () => {
  const state: AwayState = createAwayState();
  const events = diffAway(state, [
    makeSession({ id: "s1", question: ask("q1"), state: "blocked" }),
    makeSession({ id: "s2", failure: "boom" }),
    makeSession({ id: "s3", state: "working" }),
  ], sessionKey({ machine: "host-a", id: "mine" }));
  assert.deepEqual(events, []);
});

test("needs-you emits once per question identity and never includes question text", () => {
  const state = createAwayState();
  const mine = sessionKey({ machine: "host-a", id: "mine" });
  diffAway(state, [makeSession({ id: "s1", state: "idle" })], mine);

  const first = diffAway(state, [makeSession({ id: "s1", state: "blocked", question: ask("q1", 1000, "rm -rf /secret") })], mine);
  assert.equal(first.length, 1);
  assert.equal(first[0]!.kind, "needs-you");
  assert.equal(first[0]!.name, "api");

  const notice = formatAwayNotice(first);
  assert.ok(notice.text.includes("api"));
  assert.ok(notice.text.includes("/cc"));
  assert.ok(!notice.text.includes("rm -rf"));
  assert.ok(!notice.text.includes("secret"));

  // Same question on next poll: silent
  assert.deepEqual(diffAway(state, [makeSession({ id: "s1", state: "blocked", question: ask("q1", 1000, "rm -rf /secret") })], mine), []);

  // Flicker: disappears then same question id reappears: silent
  assert.deepEqual(diffAway(state, [makeSession({ id: "s1", state: "working", question: null })], mine), []);
  assert.deepEqual(diffAway(state, [makeSession({ id: "s1", state: "blocked", question: ask("q1", 1000, "rm -rf /secret") })], mine), []);

  // New question identity: emits again
  const second = diffAway(state, [makeSession({ id: "s1", state: "blocked", question: ask("q2", 3000) })], mine);
  assert.equal(second.length, 1);
  assert.equal(second[0]!.kind, "needs-you");
});

test("bare blocked (no question) re-emits after the session stops being blocked", () => {
  const state = createAwayState();
  const mine = sessionKey({ machine: "host-a", id: "mine" });
  diffAway(state, [makeSession({ id: "s1", state: "working" })], mine);

  assert.equal(diffAway(state, [makeSession({ id: "s1", state: "blocked", question: null })], mine).length, 1);
  assert.equal(diffAway(state, [makeSession({ id: "s1", state: "blocked", question: null })], mine).length, 0);

  // Stops being blocked -> clears bare blocked latch
  diffAway(state, [makeSession({ id: "s1", state: "working", question: null })], mine);
  assert.equal(diffAway(state, [makeSession({ id: "s1", state: "blocked", question: null })], mine).length, 1);
});

test("same failure re-emits after the session worked again", () => {
  const state = createAwayState();
  const mine = sessionKey({ machine: "host-a", id: "mine" });
  diffAway(state, [makeSession({ id: "s1", state: "working" })], mine);

  const first = diffAway(state, [makeSession({ id: "s1", state: "idle", failure: "secret stack trace" })], mine);
  assert.equal(first.length, 1);
  assert.equal(first[0]!.kind, "failed");

  const notice = formatAwayNotice(first);
  assert.ok(notice.text.includes("api"));
  assert.ok(notice.text.includes("failed"));
  assert.ok(!notice.text.includes("secret"));

  // Same failure repeated without working in between: silent
  assert.deepEqual(diffAway(state, [makeSession({ id: "s1", state: "idle", failure: "secret stack trace" })], mine), []);
  assert.deepEqual(diffAway(state, [makeSession({ id: "s1", state: "idle", failure: undefined })], mine), []);
  assert.deepEqual(diffAway(state, [makeSession({ id: "s1", state: "idle", failure: "secret stack trace" })], mine), []);

  // Works again, then fails with the SAME message: emits again
  diffAway(state, [makeSession({ id: "s1", state: "working", failure: undefined })], mine);
  const again = diffAway(state, [makeSession({ id: "s1", state: "idle", failure: "secret stack trace" })], mine);
  assert.equal(again.length, 1);
  assert.equal(again[0]!.kind, "failed");
});

test("finished is NOT emitted by default (matches GPUI todoToasts off)", () => {
  const state = createAwayState();
  const mine = sessionKey({ machine: "host-a", id: "mine" });
  diffAway(state, [makeSession({ id: "s1", state: "working" })], mine);

  const events = diffAway(state, [makeSession({ id: "s1", state: "idle" })], mine);
  assert.deepEqual(events, []);
});

test("ignores current session and subagents", () => {
  const state = createAwayState();
  const mine = sessionKey({ machine: "host-a", id: "mine" });
  diffAway(state, [
    makeSession({ id: "mine", state: "working" }),
    makeSession({ id: "other", state: "idle", subagents: [{ id: "sub1", name: "worker", state: "error", running: false, step: "" }] as never }),
  ], mine);

  const events = diffAway(state, [
    makeSession({ id: "mine", state: "blocked", question: ask("q-mine"), failure: "boom" }),
    makeSession({ id: "other", state: "idle", subagents: [{ id: "sub1", name: "worker", state: "error", running: false, step: "" }] as never }),
  ], mine);
  assert.deepEqual(events, []);
});

test("batches multiple events into one notice with count", () => {
  const events: AwayEvent[] = [
    { key: "a", id: "q1", kind: "needs-you", name: "api" },
    { key: "b", id: "q2", kind: "needs-you", name: "web" },
  ];
  const notice = formatAwayNotice(events);
  assert.equal(notice.level, "warning");
  assert.ok(notice.text.includes("2 sessions need you"));
  assert.ok(notice.text.includes("/cc"));

  const mixed: AwayEvent[] = [
    { key: "a", id: "q1", kind: "needs-you", name: "api" },
    { key: "b", id: "f1", kind: "failed", name: "web" },
  ];
  const mixedNotice = formatAwayNotice(mixed);
  assert.equal(mixedNotice.level, "warning");
  assert.ok(mixedNotice.text.includes("2"));
  assert.ok(mixedNotice.text.includes("/cc"));
});

test("parseHerdrFocused checks both pane.focused and tab.focused", () => {
  const json = JSON.stringify({
    result: {
      snapshot: {
        panes: [
          { pane_id: "w1:p1", tab_id: "w1:t1", focused: true },
          { pane_id: "w1:p2", tab_id: "w1:t2", focused: true },
        ],
        tabs: [
          { tab_id: "w1:t1", focused: true },
          { tab_id: "w1:t2", focused: false },
        ],
      },
    },
  });
  assert.equal(parseHerdrFocused(json, "w1:p1"), true);
  assert.equal(parseHerdrFocused(json, "w1:p2"), false);
  assert.equal(parseHerdrFocused(json, "w9:p9"), false);
  assert.equal(parseHerdrFocused("not-json", "w1:p1"), false);
});

test("state lives under desktop/pi-command-center-away and old claims are pruned", () => {
  const agentDir = mkdtempSync(join(tmpdir(), "cc-away-"));
  try {
    const dir = awayStateDir(agentDir);
    assert.ok(dir.endsWith(join("desktop", "pi-command-center-away")));
    recordFocus(dir, "session-a", 1000);
    recordFocus(dir, "session-b", 2000);
    assert.equal(readFocus(dir)?.sessionId, "session-b");

    assert.equal(claimNotice(dir, "evt-1", 2000), true);
    assert.equal(claimNotice(dir, "evt-1", 2001), false);

    // Add a claim file older than 24h and verify pruneClaims removes it
    const claims = join(dir, "claims");
    const oldFile = join(claims, "old-claim");
    writeFileSync(oldFile, "0", { mode: 0o600 });
    const oldTime = new Date(Date.now() - 25 * 60 * 60_000);
    utimesSync(oldFile, oldTime, oldTime);

    pruneClaims(dir, Date.now());
    const remaining = readdirSync(claims);
    assert.ok(!remaining.includes("old-claim"));
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test("isClaimed detects already-claimed events without mutating", () => {
  const agentDir = mkdtempSync(join(tmpdir(), "cc-away-"));
  try {
    const dir = awayStateDir(agentDir);
    assert.equal(isClaimed(dir, "evt-x"), false);
    assert.equal(claimNotice(dir, "evt-x", 1000), true);
    assert.equal(isClaimed(dir, "evt-x"), true);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test("pruneOverPending drops answered questions, closed sessions, and recovered failures", () => {
  const state = createAwayState();
  const mine = sessionKey({ machine: "host-a", id: "mine" });
  const sAsk = makeSession({ id: "s1", state: "blocked", question: ask("q1", 1000) });
  const sFail = makeSession({ id: "s2", state: "idle", failure: "boom" });
  const sGone = makeSession({ id: "s3", state: "blocked", question: ask("q3", 1000) });

  diffAway(state, [], mine);
  keepPending(state, diffAway(state, [sAsk, sFail, sGone], mine), 1000);
  assert.equal(state.pending.length, 3);

  // s1 answered, s2 working again, s3 gone
  pruneOverPending(state, [
    makeSession({ id: "s1", state: "idle", question: null }),
    makeSession({ id: "s2", state: "working", failure: undefined }),
  ]);
  assert.equal(state.pending.length, 0);
});

test("two instances with real claim files: same failure after working again is told again", () => {
  const agentDir = mkdtempSync(join(tmpdir(), "cc-away-"));
  try {
    const dir = awayStateDir(agentDir);
    const mine = sessionKey({ machine: "host-a", id: "mine" });
    const a = createAwayState();
    const b = createAwayState();

    // Prime both
    diffAway(a, [makeSession({ id: "s1", state: "working", turns: 1 })], mine);
    diffAway(b, [makeSession({ id: "s1", state: "working", turns: 1 })], mine);

    // Fail 1 (turns: 2)
    const e1a = diffAway(a, [makeSession({ id: "s1", state: "idle", failure: "boom", turns: 2 })], mine);
    assert.equal(e1a.length, 1);
    assert.equal(claimNotice(dir, e1a[0]!.id, 1000), true);
    const e1b = diffAway(b, [makeSession({ id: "s1", state: "idle", failure: "boom", turns: 2 })], mine);
    assert.equal(e1b.length, 1);
    assert.equal(claimNotice(dir, e1b[0]!.id, 1001), false);

    // Works again (turns: 3)
    diffAway(a, [makeSession({ id: "s1", state: "working", failure: undefined, turns: 3 })], mine);
    diffAway(b, [makeSession({ id: "s1", state: "working", failure: undefined, turns: 3 })], mine);

    // Fail 2 with SAME text (turns: 4) -> new claim id, told once more!
    const e2a = diffAway(a, [makeSession({ id: "s1", state: "idle", failure: "boom", turns: 4 })], mine);
    assert.equal(e2a.length, 1);
    assert.equal(claimNotice(dir, e2a[0]!.id, 2000), true);
    const e2b = diffAway(b, [makeSession({ id: "s1", state: "idle", failure: "boom", turns: 4 })], mine);
    assert.equal(e2b.length, 1);
    assert.equal(claimNotice(dir, e2b[0]!.id, 2001), false);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test("two instances with real claim files: bare blocked after recovering is told again", () => {
  const agentDir = mkdtempSync(join(tmpdir(), "cc-away-"));
  try {
    const dir = awayStateDir(agentDir);
    const mine = sessionKey({ machine: "host-a", id: "mine" });
    const a = createAwayState();
    const b = createAwayState();

    diffAway(a, [makeSession({ id: "s1", state: "working", turns: 1 })], mine);
    diffAway(b, [makeSession({ id: "s1", state: "working", turns: 1 })], mine);

    const b1a = diffAway(a, [makeSession({ id: "s1", state: "blocked", question: null, turns: 1 })], mine);
    assert.equal(claimNotice(dir, b1a[0]!.id, 1000), true);
    const b1b = diffAway(b, [makeSession({ id: "s1", state: "blocked", question: null, turns: 1 })], mine);
    assert.equal(claimNotice(dir, b1b[0]!.id, 1001), false);

    diffAway(a, [makeSession({ id: "s1", state: "working", question: null, turns: 2 })], mine);
    diffAway(b, [makeSession({ id: "s1", state: "working", question: null, turns: 2 })], mine);

    const b2a = diffAway(a, [makeSession({ id: "s1", state: "blocked", question: null, turns: 2 })], mine);
    assert.equal(b2a.length, 1);
    assert.equal(claimNotice(dir, b2a[0]!.id, 2000), true);
    const b2b = diffAway(b, [makeSession({ id: "s1", state: "blocked", question: null, turns: 2 })], mine);
    assert.equal(claimNotice(dir, b2b[0]!.id, 2001), false);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test("markSeen claims visible events so hidden sessions never announce them", () => {
  const agentDir = mkdtempSync(join(tmpdir(), "cc-away-"));
  try {
    const dir = awayStateDir(agentDir);
    const state = createAwayState();
    const sAsk = makeSession({ id: "s1", state: "blocked", question: ask("q1", 1000) });
    const sFail = makeSession({ id: "s2", state: "idle", failure: "boom" });
    markSeen(state, [sAsk, sFail], null, dir);
    const k1 = sessionKey(sAsk);
    const k2 = sessionKey(sFail);
    assert.equal(isClaimed(dir, `ask:${k1}:${JSON.stringify(["q1", 1000])}`), true);
    assert.equal(isClaimed(dir, `fail:${k2}:u:boom`), true);
  } finally {
    rmSync(agentDir, { recursive: true, force: true });
  }
});

test("diffAway announces a new failure on a later turn even when the error string repeats", () => {
  const state = createAwayState();
  const s1 = makeSession({ id: "s1", turns: 1, state: "idle", failure: "rate limit" });
  markSeen(state, [s1], null);

  const s2 = makeSession({ id: "s1", turns: 2, state: "idle", failure: "rate limit" });
  const events = diffAway(state, [s2], null);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.kind, "failed");
});

test("markSeen skips the current session so its state is not suppressed in away state", () => {
  const state = createAwayState();
  const current = makeSession({ id: "cur", turns: 1, state: "idle", failure: "boom" });
  const key = sessionKey(current);
  markSeen(state, [current], key);
  assert.equal(state.seenFailed.has(key), false);
  assert.equal(state.working.has(key), false);
});

test("markSeen stores failId and not only the failure text", () => {
  const state = createAwayState();
  const s1 = makeSession({ id: "s1", turns: 1, state: "idle", failure: "rate limit" });
  markSeen(state, [s1], null);
  // Same turn and same words must stay silent.
  assert.equal(diffAway(state, [s1], null).length, 0);
  // Later turn with the same words must emit once.
  const s2 = makeSession({ id: "s1", turns: 2, state: "idle", failure: "rate limit" });
  const events = diffAway(state, [s2], null);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.kind, "failed");
});

test("diffAway stores failId and emits once per turn even when the failure text repeats", () => {
  const state = createAwayState();
  markSeen(state, [makeSession({ id: "s1", turns: 0, state: "working" })], null);
  const first = diffAway(state, [makeSession({ id: "s1", turns: 1, state: "idle", failure: "rate limit" })], null);
  const second = diffAway(state, [makeSession({ id: "s1", turns: 2, state: "idle", failure: "rate limit" })], null);
  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.equal(first[0]?.kind, "failed");
  assert.equal(second[0]?.kind, "failed");
});
