import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { needsYou } from "../../src/command-center/fleet.ts";
import { readSessions } from "../../src/protocol/index.ts";
import { receivedRead } from "../../src/protocol/received.ts";
import { feedName } from "../../src/protocol/wire.ts";
import { fakeInboxOwner, tempDir } from "../protocol/fixtures.ts";
import { KEY, open, session } from "./harness.ts";

const rejected = (code: string, message: string) => ({ status: "rejected", code, message }) as const;

function emptyScreenPrompt(now: number) {
  return {
    kind: "prompt",
    tool: null,
    toolCallId: null,
    question: "",
    header: null,
    options: [],
    multi: false,
    custom: false,
    context: null,
    questions: [{ question: "", header: null, options: [], multi: false, custom: false, context: null }],
    promptKind: "custom",
    terminalOnly: true,
    openedAt: new Date(now).toISOString(),
  };
}

function readSnapshot(id: string, pendingQuestion: unknown, state = "blocked") {
  const dir = tempDir();
  const sessionsDir = join(dir, "desktop", "sessions");
  mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
  const now = Date.now();
  const snap = {
    schema: "gentle-shell.desktop-feed/v1",
    updatedAt: new Date(now).toISOString(),
    identity: { sessionId: id, sessionName: "chat-a", pid: process.pid, mode: "interactive", herdr: { paneId: "w1:p1", env: true } },
    project: { cwd: "/work/repo", branch: "main", dirty: 0 },
    activity: { state, label: "Waiting" },
    pendingQuestion,
  };
  writeFileSync(join(sessionsDir, `${feedName(id)}.json`), JSON.stringify(snap), { mode: 0o600 });
  const owner = fakeInboxOwner(dir, id, () => ({ ok: true, data: {} }));
  const read = readSessions(dir, { machine: "pc", now, processGone: () => false });
  owner.close();
  rmSync(dir, { recursive: true, force: true });
  return read.sessions[0]!;
}

for (const [cols, rows] of [[80, 24], [160, 45]] as const) {
  test(`empty custom prompt is a screen, not a question (${cols}x${rows})`, () => {
    const s = readSnapshot("screen-sess", emptyScreenPrompt(Date.now()), "blocked");
    assert.equal(s.question, null);
    assert.equal(needsYou(s), false);
    assert.equal(s.state, "idle");
    assert.equal(s.capabilities.sendMessage, true);

    const ui = open([s], { cols, rows });
    const screen = ui.screen();
    assert.doesNotMatch(screen, /\b1 needs you\b/);
    assert.doesNotMatch(screen, /■ needs you/);
    assert.doesNotMatch(screen, /\(1\)/);
  });

  test(`send refused with question_open while no question is shown explains the screen (${cols}x${rows})`, async () => {
    const s = session("chat-a", { name: "chat-a", herdr: { paneId: "w1:p1" } });
    const ui = open([s], { cols, rows });
    ui.card("chat-a");
    ui.type("hello world");
    ui.hit(KEY.enter);
    assert.deepEqual(ui.sent.map((x) => x.request), [{ kind: "send_prompt", text: "hello world" }]);

    await ui.settle(rejected("question_open", "Answer the open question first."));
    const screen = ui.screen();
    const flat = screen.replace(/\s+/g, " ");
    assert.match(flat, /Not sent: “chat-a” has something open in its own chat: a question, a menu or another screen\. Close or answer it there and send again\./);
    assert.doesNotMatch(flat, /Answer the open question first/);
    assert.match(screen, /hello world/);
    assert.match(screen, /Open session/);

    // Never resent by itself, and never turned into an answer.
    assert.equal(ui.sent.length, 1);
  });
}

test("empty custom prompt keeps working state when published as working", () => {
  const s = readSnapshot("working-screen", emptyScreenPrompt(Date.now()), "working");
  assert.equal(s.question, null);
  assert.equal(needsYou(s), false);
  assert.equal(s.state, "working");
  assert.equal(s.capabilities.sendMessage, true);
});

test("prompt with text, option, toolCallId, consent, or permission stays a question", () => {
  const now = Date.now();
  const base = emptyScreenPrompt(now);

  const withText = readSnapshot("p-text", { ...base, question: "Pick one", questions: [{ ...base.questions[0]!, question: "Pick one" }] });
  assert.equal(needsYou(withText), true);

  const withOption = readSnapshot("p-opt", { ...base, options: [{ label: "Yes", description: null }], questions: [{ ...base.questions[0]!, options: [{ label: "Yes", description: null }] }] });
  assert.equal(needsYou(withOption), true);

  const withId = readSnapshot("p-id", { ...base, toolCallId: "dialog-9" });
  assert.equal(needsYou(withId), true);

  const consent = readSnapshot("p-consent", { ...base, kind: "consent" });
  assert.equal(needsYou(consent), true);
});

test("remote session with empty custom prompt is treated as a screen, not a question", () => {
  const local = readSnapshot("remote-screen", emptyScreenPrompt(Date.now()), "blocked");
  const raw = {
    ...local,
    state: "blocked",
    question: {
      kind: "prompt",
      toolCallId: null,
      question: "",
      header: null,
      options: [],
      multi: false,
      custom: false,
      promptKind: "custom",
      parts: [{ question: "", header: null, options: [], multi: false, custom: false }],
      answerable: false,
      openedAt: Date.now(),
    },
  };
  const remote = receivedRead({ sessions: [raw], skipped: [] }, "laptop", (t) => t);
  const s = remote.sessions[0]!;
  assert.equal(s.question, null);
  assert.equal(needsYou(s), false);
  assert.equal(s.state, "idle");
});

test("message with images refused with question_open while no question is shown uses screen message", async () => {
  const s = session("chat-img", { name: "chat-img", herdr: { paneId: "w1:p2" }, capabilities: { sendMessage: true, answerQuestion: false, cancelSubagent: false, abortTurn: true, sendImages: true } });
  const ui = open([s], { cols: 160, rows: 45 });
  ui.card("chat-img");
  ui.type("check this");
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 1);
  await ui.settle(rejected("question_open", "Answer the open question first."));
  const screen = ui.screen();
  assert.match(screen, /has something open in its own chat: a question, a menu or another screen/);
  assert.doesNotMatch(screen, /Answer the open question first/);
  assert.match(screen, /check this/);
});

test("untitled select, confirm, input, and editor stay questions (local and remote)", () => {
  const now = Date.now();
  const base = emptyScreenPrompt(now);
  for (const promptKind of ["select", "confirm", "input", "editor"] as const) {
    const local = readSnapshot(`p-${promptKind}`, { ...base, promptKind });
    assert.equal(needsYou(local), true, `local ${promptKind} must stay a question`);
    assert.notEqual(local.question, null);

    const remote = receivedRead({
      sessions: [{
        ...local,
        state: "blocked",
        question: { ...local.question!, promptKind },
      }],
      skipped: [],
    }, "laptop", (t) => t);
    assert.equal(needsYou(remote.sessions[0]!), true, `remote ${promptKind} must stay a question`);
    assert.notEqual(remote.sessions[0]!.question, null);
  }
});

test("question arriving after question_open refusal replaces the screen message with today's rule", async () => {
  const s = session("chat-late", { name: "chat-late", herdr: { paneId: "w1:p3" } });
  const ui = open([s], { cols: 160, rows: 45 });
  ui.card("chat-late");
  ui.type("do the thing");
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 1);

  await ui.settle(rejected("question_open", "Answer the open question first."));
  assert.match(ui.screen(), /has something open in its own chat/);

  ui.update([session("chat-late", {
    name: "chat-late",
    herdr: { paneId: "w1:p3" },
    state: "blocked",
    question: {
      kind: "choice",
      toolCallId: "q-late",
      question: "Proceed?",
      header: null,
      options: [{ label: "Yes", description: null }, { label: "No", description: null }],
      multi: false,
      custom: false,
      promptKind: null,
      parts: [{ question: "Proceed?", header: null, options: [{ label: "Yes", description: null }, { label: "No", description: null }], multi: false, custom: false }],
      answerable: true,
      openedAt: Date.now(),
    },
  })]);
  const after = ui.screen();
  assert.doesNotMatch(after, /has something open in its own chat/);
  assert.match(after, /It has a question for you now\./);
  assert.match(after, /do the thing/);
  // Text is neither lost nor sent as an answer.
  assert.equal(ui.sent.length, 1);
});
