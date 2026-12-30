// RED/GREEN tests for the 8 findings verified on installed commit 11694d2 (T27).
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHerdr } from "../../src/herdr/index.ts";
import { createReachable } from "../../src/intercom/reachable.ts";
import { readSessions, sendAction } from "../../src/protocol/index.ts";
import { receivedRead } from "../../src/protocol/received.ts";
import { feedName } from "../../src/protocol/wire.ts";
import { fakeInboxOwner, tempDir } from "../protocol/fixtures.ts";
import { asking, KEY, open, question, session } from "./harness.ts";

const accepted = { status: "accepted", data: {} } as const;
const rejected = (code: string, message: string) => ({ status: "rejected", code, message }) as const;

// ---- Fault 1A & 1B: failed send must keep its original target/question and never auto-rebind ----

test("Fault 1A: failed message returned after question_open keeps message intent; one more Enter sends nothing", async () => {
  const ui = open([session("alpha")], { cols: 140, rows: 35 });
  ui.screen();
  ui.card("alpha-repo");
  ui.type("delete the old logs");
  ui.hit(KEY.enter);
  assert.deepEqual(ui.sent.map((s) => s.request), [{ kind: "send_prompt", text: "delete the old logs" }]);

  // Question opens before send is rejected with question_open.
  const dangerous = asking("alpha", {
    toolCallId: "q-drop",
    question: "Drop the production database?",
    options: [{ label: "Yes, drop it", description: null }, { label: "No", description: null }],
  });
  ui.update([dangerous]);
  await ui.settle(rejected("question_open", "Answer the open question first."));

  const screen = ui.screen();
  assert.match(screen, /delete the old logs/);
  assert.match(screen, /It has a question for you now\./);

  // One more Enter must NOT send the returned message as answer_question!
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 1, `Expected no second send, got: ${JSON.stringify(ui.sent.map((s) => s.request))}`);
});

test("Fault 1B: failed answer returned after question changed keeps original question; one more Enter sends nothing", async () => {
  const first = asking("alpha", {
    toolCallId: "q-staging",
    question: "Push to staging?",
    options: [{ label: "Yes", description: null }, { label: "No", description: null }],
  });
  const ui = open([first], { cols: 140, rows: 35 });
  ui.hit("1");
  ui.type("yes go ahead");
  ui.hit(KEY.enter);
  assert.deepEqual(ui.sent.map((s) => s.request), [{ kind: "answer_question", toolCallId: "q-staging", text: "yes go ahead" }]);

  // Question changes before answer is rejected with not_open.
  const second = asking("alpha", {
    toolCallId: "q-backups",
    question: "Delete the backups?",
    options: [{ label: "Yes", description: null }, { label: "No", description: null }],
  });
  ui.update([second]);
  await ui.settle(rejected("not_open", "That question is no longer open."));

  const screen = ui.screen();
  assert.match(screen, /yes go ahead/);
  assert.match(screen, /This question is no longer waiting: it asks something else now\./);

  // One more Enter must NOT answer the new question!
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 1, `Expected no second send, got: ${JSON.stringify(ui.sent.map((s) => s.request))}`);
});

// ---- Fault 2: permission / extension dialogs must not be answerable remotely or locally ----

test("Fault 2: prompt and unknown question kinds are not answerable in reader, receivedRead, panel, or sendAction", async () => {
  const dir = tempDir();
  const id = "perm-sess";
  const sessionsDir = join(dir, "desktop", "sessions");
  mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
  const snap = {
    schema: "gentle-shell.desktop-feed/v1",
    updatedAt: new Date().toISOString(),
    identity: { sessionId: id, sessionName: "perm", pid: process.pid, mode: "interactive" },
    project: { cwd: "/work/repo", branch: "main", dirty: 0 },
    activity: { state: "blocked", label: "Permission" },
    pendingQuestion: {
      kind: "prompt",
      promptKind: "select",
      toolCallId: "dialog-7",
      question: "Allow guarded git push?",
      header: null,
      options: [{ label: "Allow once", description: null }, { label: "Always allow", description: null }, { label: "Deny", description: null }],
      multi: false,
      custom: false,
      terminalOnly: false,
      questions: [],
      openedAt: new Date().toISOString(),
    },
  };
  writeFileSync(join(sessionsDir, `${feedName(id)}.json`), JSON.stringify(snap), { mode: 0o600 });
  const owner = fakeInboxOwner(dir, id, () => ({ ok: true, data: {} }));
  const read = readSessions(dir, { machine: "pc", processGone: () => false });
  assert.equal(read.sessions.length, 1);
  const s = read.sessions[0]!;
  assert.equal(s.question?.answerable, false);
  assert.equal(s.capabilities.answerQuestion, false);

  // Remote copy must also be unanswerable.
  const remote = receivedRead({ sessions: [{ ...s, capabilities: { ...s.capabilities, answerQuestion: true }, question: { ...s.question!, answerable: true } }], skipped: [] }, "laptop", (t) => t);
  assert.equal(remote.sessions[0]!.question?.answerable, false);
  assert.equal(remote.sessions[0]!.capabilities.answerQuestion, false);

  // UI shows text + Open session, NO numbered options [1]/[2]/[3].
  const ui = open([s], { cols: 140, rows: 35 });
  ui.hit("1");
  const screen = ui.screen();
  assert.match(screen, /Allow guarded git push\?/);
  assert.match(screen, /Open session/);
  assert.doesNotMatch(screen, /\[1\]/);
  assert.doesNotMatch(screen, /\[2\]/);
  assert.doesNotMatch(screen, /\[3\]/);

  // Action path refuses dialog-* and non-ask-question kinds without writing to inbox.
  const outcome = await sendAction({ id, agentDir: dir }, { kind: "answer_question", toolCallId: "dialog-7", option: 0 }, { timeoutMs: 200, pollMs: 5 });
  assert.equal(outcome.status, "rejected");
  assert.equal((outcome as { code: string }).code, "answer_in_terminal");
  assert.equal(owner.seen.length, 0);
  owner.close();
});

// ---- Fault 3: marked choices + own words must send both when part allows it ----

test("Fault 3: multi-select with marked choice and typed own words sends both", () => {
  const full = {
    ...question({
      kind: "questionnaire",
      toolCallId: "call-multi",
      question: "Which checks?",
      multi: true,
      custom: true,
      full: true,
      options: [{ label: "Lint", description: null }, { label: "Tests", description: null }],
    }),
  };
  const s = session("alpha", {
    state: "blocked",
    answersDir: "/a",
    question: full,
    capabilities: { sendMessage: true, answerQuestion: false, answerFull: true, cancelSubagent: false, abortTurn: true },
  });
  const ui = open([s], { cols: 140, rows: 35 });
  ui.hit("1"); // open session panel
  ui.click("Lint"); // mark option 0
  assert.match(ui.screen(), /chosen/);
  ui.type("and typecheck");
  ui.hit(KEY.enter);
  assert.deepEqual(ui.sent.map((x) => x.request), [
    { kind: "answer_questions", toolCallId: "call-multi", answers: [{ options: [0], text: "and typecheck" }] },
  ]);
});

// ---- Fault 4: text typed while an answer is travelling must not disappear ----

test("Fault 4: text typed while an answer is in flight is kept in the box and says why", async () => {
  const ui = open([asking("alpha")], { cols: 140, rows: 35 });
  ui.hit("1");
  ui.click("Yes"); // sends option 0, stays in flight
  assert.equal(ui.sent.length, 1);

  ui.type("wait actually no");
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 1, "must not send a second answer while first is in flight");
  const screen = ui.screen();
  assert.match(screen, /wait actually no/);
  assert.match(screen, /already on its way|travelling|in flight/i);
  await ui.settle(accepted);
});

// ---- Fault 5: long question/message cannot be sent without having been shown whole ----

test("Fault 5: long message cut in the box shows indicator and requires scrolling to see all before Enter sends", () => {
  const lines = Array.from({ length: 13 }, (_, i) => `line-${String(i + 1).padStart(2, "0")} details here`);
  const message = lines.join("\n");
  const ui = open([session("alpha")], { cols: 120, rows: 35 });
  ui.screen();
  ui.card("alpha-repo");
  ui.type(message);

  // At 120x35, 13 lines do not all fit in the box at once.
  const first = ui.screen();
  assert.match(first, /more above|↑|scroll/i);
  assert.equal(first.includes("line-01 details here"), false);

  // Enter must NOT send while part of the message has never been drawn!
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 0);
});

// ---- Fault 6: multi-part question review + progress kept across leaving/returning ----

test("Fault 6: multi-part question keeps progress when leaving and shows review before final send", () => {
  const q = question({
    kind: "questionnaire",
    toolCallId: "call-2p",
    full: true,
    parts: [
      { question: "First choice?", header: "Part 1", options: [{ label: "Alpha", description: null }, { label: "Beta", description: null }], multi: false, custom: true },
      { question: "Second choice?", header: "Part 2", options: [{ label: "One", description: null }, { label: "Two", description: null }], multi: false, custom: true },
    ],
  });
  const a = session("alpha", {
    state: "blocked",
    answersDir: "/a",
    question: q,
    capabilities: { sendMessage: true, answerQuestion: false, answerFull: true, cancelSubagent: false, abortTurn: true },
  });
  const b = session("beta");
  const ui = open([a, b], { cols: 140, rows: 35 });
  ui.hit("1");
  ui.click("Alpha"); // answer part 1
  assert.match(ui.screen(), /Second choice\?/);

  // Leave for beta and come back to alpha: must still be on Part 2!
  ui.card("beta-repo");
  ui.card("alpha-repo");
  assert.match(ui.screen(), /Second choice\?/);

  // Answering part 2 must show a review of BOTH parts before sending!
  ui.click("Two");
  assert.equal(ui.sent.length, 0, "must show review before sending final multi-part answer");
  const review = ui.screen();
  assert.match(review, /Alpha/);
  assert.match(review, /Two/);
  assert.match(review, /First choice\?/);
  assert.match(review, /Second choice\?/);
});

// ---- Fault 7: goal starting with / must not run as a command ----

test("Fault 7: leading slash in goal is prefixed with a space so Pi does not run it as a command", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pcc-herdr-slash-"));
  for (const name of ["pi", "gentle-shell"]) {
    writeFileSync(join(dir, name), "#!/bin/sh\n");
    chmodSync(join(dir, name), 0o755);
  }
  const requests: any[] = [];
  const socket = join(dir, "s.sock");
  const server = createServer((c) => c.on("data", (data) => {
    const req = JSON.parse(String(data));
    requests.push(req);
    c.end(`${JSON.stringify({ id: req.id, result: { layout: { tab_id: "w1:t2" } } })}\n`);
  })).on("error", () => {});
  await new Promise<void>((done) => server.listen(socket, done));
  t.after(() => server.close());

  const env = { PATH: dir, HERDR_ENV: "1", HERDR_SOCKET_PATH: socket, HERDR_WORKSPACE_ID: "w1" };
  await createHerdr(env)!.start(dir, "/marker text");
  assert.equal(requests[0].params.root.command.at(-1), " /marker text");
});

// ---- Fault 8: reachable must not swallow permission-prompts-off notice ----

test("Fault 8: reachable forwards permission-prompts-off notice once per session", async () => {
  const notices: Array<{ msg: string; level?: string }> = [];
  const handlers = new Map<string, (payload: any) => void>();
  handlers.set("gentle:desktop:session-intercom/v1", ({ context, action, respond }) => {
    if (action.action === "state") {
      respond(Promise.resolve({ state: { on: false } }));
    } else if (action.action === "on") {
      context.ui.notify("Permission prompts are off in this session (yolo): messages from linked machines are untrusted text.", "warning");
      respond(Promise.resolve({ state: { on: true } }));
    }
  });
  const pi = {
    events: { emit: (channel: string, payload: unknown) => handlers.get(channel)?.(payload) },
    getSessionName: () => "demo",
  } as any;
  const ctx = {
    cwd: "/work/demo",
    sessionManager: { getSessionId: () => "sess-yolo" },
    ui: { notify: (msg: string, level?: string) => notices.push({ msg, level }) },
  } as any;
  const reachable = createReachable(pi, { delays: [5, 5], watchMs: 1000 });
  reachable.start(ctx);
  await new Promise((r) => setTimeout(r, 40));
  reachable.stop();
  assert.equal(notices.length, 1);
  assert.match(notices[0]!.msg, /Permission prompts are off/i);
});
