import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stage } from "../../src/attach/stage.ts";
import { canAnswer, sessionPanel } from "../../src/command-center/detail.ts";
import { sendAction, type QuestionView } from "../../src/protocol/index.ts";
import { questionView, withAnswers } from "../../src/protocol/reader.ts";
import { feedName, sessionsDir } from "../../src/protocol/wire.ts";
import { fakeInboxOwner, tempDir } from "../protocol/fixtures.ts";
import { KEY, open, sendToCard, session } from "./harness.ts";

const plain = { fg: (_color: string, text: string) => text, bold: (text: string) => text };

const permQuestion = (overrides: Partial<QuestionView> = {}): QuestionView => ({
  kind: "prompt",
  toolCallId: "dialog-1",
  question: "Allow bash command?",
  header: "Permission",
  options: [
    { label: "Allow once", description: null },
    { label: "Allow for this session", description: null },
    { label: "Deny", description: null },
  ],
  multi: false,
  custom: false,
  promptKind: "select",
  parts: [{
    question: "Allow bash command?",
    header: "Permission",
    options: [
      { label: "Allow once", description: null },
      { label: "Allow for this session", description: null },
      { label: "Deny", description: null },
    ],
    multi: false,
    custom: false,
  }],
  answerable: true,
  openedAt: 1,
  remoteKind: "tool_permission",
  actionText: "git status && npm test",
  digest: "sha256:perm-1",
  allowedOptions: [0, 2],
  ...overrides,
});

test("T41a detail renders full actionText without ellipsis and only exposes allowedOptions as marks", () => {
  const longCmd = Array.from({ length: 40 }, (_, i) => `step-${i}=echo_long_command_${"x".repeat(40)}`).join("\n");
  const s = session("s1", {
    state: "blocked",
    question: permQuestion({ actionText: longCmd }),
    capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: false },
  });
  const panel = sessionPanel(s, [s], {
    paint: plain,
    width: 50,
    room: 20,
    machine: "pc",
    queue: [s],
    buttons: [],
    option: null,
    step: 0,
    marks: [],
    finished: false,
    all: new Set(),
  });
  const text = panel.lines.join("\n");
  assert.ok(text.includes("step-0="), "first line of actionText must appear");
  assert.ok(text.includes("step-39="), "last line of actionText must appear");
  assert.ok(!text.includes("…"), "actionText must never be ellipsized");
  const optionMarks = panel.marks.filter((m) => m.id.startsWith("option:")).map((m) => m.id);
  assert.ok(optionMarks.includes("option:0"));
  assert.ok(optionMarks.includes("option:2"));
  assert.ok(!optionMarks.includes("option:1"), "blocked option must not be clickable");
  assert.ok(!text.includes("Allow for this session"), "blocked option should be omitted");
});

test("T41a view echoes digest when confirming an allowed tool_permission option", async () => {
  const s = session("s1", {
    state: "blocked",
    question: permQuestion(),
    capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: false },
  });
  const h = open([s], { cols: 120, rows: 30 });
  h.click("s1");
  h.screen();
  h.click("Allow once");
  await h.tick();
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0]!.request, {
    kind: "answer_question",
    toolCallId: "dialog-1",
    option: 0,
    digest: "sha256:perm-1",
  });
  h.center.dispose();
});

test("T41a view allows selecting allowedOptions by number key (skipping blocked indices)", async () => {
  const s = session("s1", {
    state: "blocked",
    question: permQuestion(),
    capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: false },
  });
  const h = open([s], { cols: 120, rows: 30 });
  h.hit("1"); // opens s1 with focus on panel
  h.screen();
  h.hit("2"); // second ALLOWED option is index 2 ("Deny"), skipping blocked index 1
  await new Promise((r) => setTimeout(r, 650));
  h.hit(KEY.enter);
  await h.tick();
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0]!.request, {
    kind: "answer_question",
    toolCallId: "dialog-1",
    option: 2,
    digest: "sha256:perm-1",
  });
  h.center.dispose();
});

test("T41a view refuses to confirm long actionText until the whole text has been drawn", async () => {
  const longCmd = Array.from({ length: 40 }, (_, i) => `cmd_line_${String(i).padStart(2, "0")}_payload`).join("\n");
  const s = session("s1", {
    state: "blocked",
    question: permQuestion({ actionText: longCmd }),
    capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: false },
  });
  const h = open([s], { cols: 120, rows: 20 });
  h.hit("1"); // opens s1 with focus on panel
  h.screen();
  // Select option 1 (Allow once) and press Enter before scrolling through the entire actionText.
  h.hit("1");
  await new Promise((r) => setTimeout(r, 650));
  h.hit(KEY.enter);
  await h.tick();
  assert.equal(h.sent.length, 0, "must refuse Enter while full actionText is unread");

  // Now scroll through the entire panel until everything has been drawn.
  for (let i = 0; i < 10; i++) {
    h.wheel(90, 10, -5);
    h.screen();
  }
  for (let i = 0; i < 10; i++) {
    h.wheel(90, 10, 5);
    h.screen();
  }
  // Select Allow once again and press Enter after scrolling back to see option + actionText.
  h.hit("1");
  await new Promise((r) => setTimeout(r, 650));
  h.hit(KEY.enter);
  await h.tick();
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0]!.request, {
    kind: "answer_question",
    toolCallId: "dialog-1",
    option: 0,
    digest: "sha256:perm-1",
  });
  h.center.dispose();
});

test("T41a view sends typed text as send_prompt instead of free-text answer on tool_permission", async () => {
  const s = session("s1", {
    state: "blocked",
    question: permQuestion({ custom: true }),
    capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: false },
  });
  const h = open([s], { cols: 120, rows: 30 });
  h.click("s1");
  h.screen();
  h.type("explain why");
  h.hit(KEY.enter);
  await h.tick();
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0]!.request, {
    kind: "send_prompt",
    text: "explain why",
  });
  h.center.dispose();
});

test("T41a finding 1: invisible actionText and digest fail closed in reader and canAnswer", () => {
  const base = {
    kind: "prompt",
    toolCallId: "dialog-1",
    question: "Allow?",
    options: [{ label: "Allow once" }, { label: "Deny" }],
    terminalOnly: false,
    remoteKind: "tool_permission",
    allowedOptions: [0, 1],
  };
  for (const invisible of ["\u200b", "\u2800", "\u200c\u200d"]) {
    const q1 = questionView({ ...base, actionText: invisible, digest: "sha256:ok" });
    assert.equal(q1?.answerable, false);
    assert.equal(q1?.actionText, undefined);
    const q2 = questionView({ ...base, actionText: "ls", digest: invisible });
    assert.equal(q2?.answerable, false);
    assert.equal(q2?.digest, undefined);
  }
  const s = session("s1", {
    state: "blocked",
    question: permQuestion({ actionText: "\u200b" }),
    capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: false },
  });
  assert.equal(canAnswer(s), false);
});

test("T41a finding 2: non-dialog tool_permission enforces toolCallId and fails closed with digest when snapshot missing", async () => {
  const dir = tempDir();
  const owner = fakeInboxOwner(dir, "s1", () => ({ ok: true, data: {} }));
  try {
    // Missing snapshot with digest fails closed
    const missing = await sendAction(
      { id: "s1", agentDir: dir, hubDir: null },
      { kind: "answer_question", toolCallId: "perm-A", option: 0, digest: "sha256:dA" },
    );
    assert.equal(missing.status, "rejected");
    assert.equal(missing.code, "answer_in_terminal");
    // Snapshot with toolCallId "perm-A" rejects "perm-DIFFERENT" even with matching digest
    const sessions = sessionsDir(dir);
    mkdirSync(sessions, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(sessions, `${feedName("s1")}.json`),
      JSON.stringify({
        pendingQuestion: {
          kind: "prompt",
          toolCallId: "perm-A",
          question: "Allow?",
          options: [{ label: "Allow once" }, { label: "Deny" }],
          terminalOnly: false,
          remoteKind: "tool_permission",
          actionText: "git status",
          digest: "sha256:dA",
          allowedOptions: [0, 1],
        },
      }),
      { mode: 0o600 },
    );
    const mismatch = await sendAction(
      { id: "s1", agentDir: dir, hubDir: null },
      { kind: "answer_question", toolCallId: "perm-DIFFERENT", option: 0, digest: "sha256:dA" },
    );
    assert.equal(mismatch.status, "rejected");
    assert.equal(mismatch.code, "question_changed");
  } finally {
    owner.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("T41a finding 3: canAnswer rejects prompt with answerable:false and full:true; withAnswers skips prompt/consent", () => {
  const s = session("s1", {
    state: "blocked",
    question: permQuestion({ answerable: false, full: true }),
    capabilities: { sendMessage: true, answerQuestion: false, answerFull: true, cancelSubagent: false, abortTurn: false },
  });
  assert.equal(canAnswer(s), false);
  const unchanged = withAnswers(s, tmpdir());
  assert.equal(unchanged, s);
});

test("T41a finding 4: defense-in-depth rejects blocked promptKind and blocked option labels", () => {
  const base = {
    kind: "prompt",
    toolCallId: "dialog-1",
    question: "Allow?",
    options: [{ label: "Allow once" }, { label: "Allow for this session" }, { label: "Always allow" }, { label: "Deny" }],
    terminalOnly: false,
    remoteKind: "tool_permission",
    actionText: "git status",
    digest: "sha256:ok",
  };
  for (const blockedKind of ["consent", "trust", "token", "mode_elevation", "input"]) {
    const q = questionView({ ...base, promptKind: blockedKind, allowedOptions: [0, 3] });
    assert.equal(q?.answerable, false, `promptKind=${blockedKind} must fail closed`);
    assert.equal(q?.remoteKind, undefined);
  }
  assert.equal(questionView({ ...base, promptKind: "select", allowedOptions: [0, 1] })?.answerable, false);
  assert.equal(questionView({ ...base, promptKind: "select", allowedOptions: [2, 3] })?.answerable, false);
  assert.equal(questionView({ ...base, promptKind: "select", allowedOptions: [0, 3] })?.answerable, true);
});

test("T41a finding 5: rejecting remote stage() clears sending and restores draft", async () => {
  const s = session("s1", {
    machine: "remote-box",
    state: "idle",
    capabilities: { sendMessage: true, answerQuestion: false, cancelSubagent: false, abortTurn: false },
  });
  let staged = 0;
  const h = open([s], { cols: 120, rows: 30, stage: () => { staged += 1; return Promise.reject(new Error("boom")); } });
  sendToCard(h, "s1", "a".repeat(5000), true);
  await h.tick();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(staged, 1);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /couldn't be saved to a file\. It is still here/);
  assert.match(h.screen(), /aaaaaaaaaa/);
  h.center.dispose();
});

test("T41a finding 6: actionText preserves consecutive spaces inside commands", () => {
  const cmd = 'rm -rf /tmp/"a   b"';
  const s = session("s1", {
    state: "blocked",
    question: permQuestion({ actionText: cmd }),
    capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: false },
  });
  const panel = sessionPanel(s, [s], {
    paint: plain,
    width: 60,
    room: 20,
    machine: "pc",
    queue: [s],
    buttons: [],
    option: null,
    step: 0,
    marks: [],
    finished: false,
    all: new Set(),
  });
  assert.ok(panel.lines.join("\n").includes('"a···b"'), "triple space must be preserved, each one marked");
});

test("T41a finding 7: local stage() sanitizes error words from hostile TMPDIR", () => {
  const prev = process.env.TMPDIR;
  process.env.TMPDIR = "/tmp/bad-\x1b]0;pwn\x07-dir";
  try {
    const res = stage("hello world");
    assert.equal(res.ok, false);
    if (!res.ok) assert.ok(!res.words.includes("\x1b"), "ESC must be stripped from error words");
  } finally {
    if (prev === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prev;
  }
});

const askedFor = (over: Record<string, unknown>) => questionView({
  kind: "prompt", toolCallId: "dialog-1", question: "Allow?", options: [{ label: "Allow once" }, { label: "Deny" }],
  terminalOnly: false, remoteKind: "tool_permission", actionText: "git status", digest: "sha256:ok", allowedOptions: [0, 1], ...over,
});

test("a command that cannot be shown exactly as it is stays in its own terminal", () => {
  const hidden = [
    "echo hello \u001b]0;t ; HIDDEN-CMD", "echo a \u001b]0;HIDDEN-CMD\u0007 b", "echo hello \u001bPq HIDDEN-CMD", "echo hello \u001b_ HIDDEN-CMD",
    "echo hello \u009d0; HIDDEN-CMD\nmore", "echo safe\rHIDDEN-CMD", "echo \u202eDMC", "cat build\u200b/keep", "cat \u3164x", "cat a\u2800b", "cat a\u00a0b",
    `ls x${"\u{1f3fb}".repeat(80)} ok ; HIDDEN`, "ls x\u0d4e", "ls \u3248", "ls \u0e33", "ls caf\u0065\u0301", "ls \u0430", "ls \u4e16", "a \u2014 b",
  ];
  for (const actionText of hidden) {
    const q = askedFor({ actionText });
    assert.equal(q?.answerable, false, JSON.stringify(actionText));
    assert.equal(q?.actionText, undefined, JSON.stringify(actionText));
  }
  for (const actionText of ["git status", "cd /tmp\n\tls  -la", "echo ¿ñandú, Ünïcode?"]) {
    const q = askedFor({ actionText });
    assert.equal(q?.answerable, true, JSON.stringify(actionText));
    assert.equal(q?.actionText, actionText);
  }
});

test("only Allow once and Deny can be picked, however another option is spelled", () => {
  for (const label of ["Always  allow", "Always\u200b allow", "Allow for  this session", "Allow always", "Allow for the session", "\u0410lways allow", "Yes, and don't ask again"]) {
    assert.equal(askedFor({ options: [{ label: "Allow once" }, { label }], allowedOptions: [0, 1] })?.answerable, false, JSON.stringify(label));
  }
});

test("a new permission that reuses the id of an answered one can be answered", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const waiting = (digest: string) => session("s1", {
    state: "blocked", question: permQuestion({ digest }),
    capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: false },
  });
  const h = open([waiting("sha256:one")], { cols: 160, rows: 45 });
  h.click("s1");
  const pick = (label: string) => { h.lines(); t.mock.timers.tick(700); h.lines(); const spot = h.at(label); h.clickAt(spot.x, spot.y); };
  pick("Allow once");
  await h.settle({ status: "accepted", data: {} });
  h.update([waiting("sha256:two")]);
  h.lines();
  t.mock.timers.tick(900);
  pick("Deny");
  assert.deepEqual(h.sent.map((s) => (s.request as { digest?: string }).digest), ["sha256:one", "sha256:two"]);
});

const answering = { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: false };
const blocked = (id: string, question: QuestionView) => session(id, { state: "blocked", question, capabilities: answering });
const ways = {
  click: (h: ReturnType<typeof open>) => { h.lines(); const spot = h.at("[1]"); h.clickAt(spot.x, spot.y); },
  "number key and Enter": (h: ReturnType<typeof open>) => h.hit("1", KEY.enter),
};

for (const [way, press] of Object.entries(ways)) {
  test(`a permission that takes the place of the one just answered waits 1500 ms from when it is drawn: ${way}`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
    const h = open([blocked("s1", permQuestion({ digest: "sha256:one" }))], { cols: 160, rows: 45 });
    h.hit("1");
    h.lines();
    t.mock.timers.tick(700);
    press(h);
    await h.settle({ status: "accepted", data: {} });
    h.update([blocked("s1", permQuestion({ toolCallId: "dialog-2", digest: "sha256:two" }))]);
    h.lines();
    for (const wait of [700, 750]) {
      t.mock.timers.tick(wait);
      press(h);
      assert.equal(h.sent.length, 1, "a second press meant for the first one approves nothing");
    }
    t.mock.timers.tick(650);
    press(h);
    assert.equal(h.sent.length, 2);
    h.center.dispose();
  });
}

test("the longer wait also holds when the session showed no question in between", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const h = open([blocked("s1", permQuestion({ digest: "sha256:one" }))], { cols: 160, rows: 45 });
  h.hit("1");
  h.lines();
  t.mock.timers.tick(700);
  ways.click(h);
  await h.settle({ status: "accepted", data: {} });
  h.update([session("s1", { state: "working", capabilities: answering })]);
  h.lines();
  h.update([blocked("s1", permQuestion({ toolCallId: "dialog-2", digest: "sha256:two" }))]);
  h.lines();
  t.mock.timers.tick(700);
  ways.click(h);
  assert.equal(h.sent.length, 1);
  t.mock.timers.tick(900);
  ways.click(h);
  assert.equal(h.sent.length, 2);
  h.center.dispose();
});

test("an ordinary question that takes another's place still waits 600 ms", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const asks = (toolCallId: string) => blocked("s1", questionView({ kind: "choice", toolCallId, terminalOnly: false, question: `Which ${toolCallId}?`, options: [{ label: "Red" }, { label: "Blue" }] })!);
  const h = open([asks("a")], { cols: 160, rows: 45 });
  h.hit("1");
  const red = () => { h.lines(); const spot = h.at("[1]"); h.clickAt(spot.x, spot.y); };
  h.lines();
  t.mock.timers.tick(700);
  red();
  await h.settle({ status: "accepted", data: {} });
  h.update([asks("b")]);
  h.lines();
  t.mock.timers.tick(700);
  red();
  assert.equal(h.sent.length, 2);
  h.center.dispose();
});

for (const promptKind of ["select", "confirm"]) {
  test(`a permission only its own tab can take lists no options (${promptKind})`, () => {
    const question = questionView({ kind: "prompt", toolCallId: "dialog-1", terminalOnly: true, promptKind, question: "Allow bash command?", header: "rm -r build",
      options: [{ label: "Allow once" }, { label: "Allow for this session" }, { label: "Deny" }] })!;
    const h = open([blocked("s1", question)], { cols: 120, rows: 40 });
    h.hit("1");
    const screen = h.lines().join("\n");
    assert.match(screen, /rm -r build: Allow bash command\?/);
    assert.match(screen, /Only its own tab can take this answer/);
    assert.doesNotMatch(screen, /Allow once|Allow for this session|Deny/);
    h.center.dispose();
  });
}

test("the longer wait also holds for another session's permission that cc moves on to by itself", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const both = [blocked("s1", permQuestion({ digest: "sha256:one" })), blocked("s2", permQuestion({ toolCallId: "dialog-2", digest: "sha256:two" }))];
  const h = open(both, { cols: 160, rows: 45 });
  h.hit("1");
  h.lines();
  t.mock.timers.tick(700);
  ways.click(h);
  await h.settle({ status: "accepted", data: {} });
  h.lines();
  t.mock.timers.tick(700);
  ways.click(h);
  assert.equal(h.sent.length, 1);
  t.mock.timers.tick(900);
  ways.click(h);
  assert.deepEqual(h.sent.map((s) => (s.request as { digest?: string }).digest), ["sha256:one", "sha256:two"]);
  h.center.dispose();
});
