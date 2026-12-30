// Focused regression tests for verification findings of da0b608.
import assert from "node:assert/strict";
import { test } from "node:test";
import { canAnswer } from "../../src/command-center/detail.ts";
import type { QuestionPart } from "../../src/protocol/index.ts";
import { asking, KEY, open, session, subagent, busy } from "./harness.ts";

const START = 1_800_000_000_000;
const part = (question: string, overrides: Partial<QuestionPart> = {}): QuestionPart => ({
  question,
  header: null,
  options: [{ label: "Alpha", description: null }, { label: "Beta", description: null }],
  multi: false,
  custom: true,
  ...overrides,
});

const fullSession = (parts: QuestionPart[], overrides: Partial<Parameters<typeof session>[1]> = {}) => {
  const first = parts[0]!;
  const s = asking("a", {
    kind: parts.length > 1 ? "questionnaire" : "choice",
    parts,
    question: first.question,
    header: first.header,
    options: first.options,
    multi: first.multi,
    custom: first.custom,
    answerable: false,
    full: true,
  });
  return {
    ...s,
    answersDir: "/answers",
    capabilities: { ...s.capabilities, answerQuestion: false, answerFull: true },
    ...overrides,
  };
};

test("HIGH-1a: canAnswer validates the active part, not only part 0", () => {
  const blankPart2 = fullSession([
    part("Part one?"),
    part("\u200b", { options: [{ label: "Yes", description: null }], custom: true }),
  ]);
  assert.equal(canAnswer(blankPart2, 0), true);
  assert.equal(canAnswer(blankPart2, 1), false);

  const emptyPart2 = fullSession([
    part("Part one?"),
    part("Part two?", { options: [], custom: false }),
  ]);
  assert.equal(canAnswer(emptyPart2, 0), true);
  assert.equal(canAnswer(emptyPart2, 1), false);

  // Walking onto an unanswerable part 2 disables answering and treats typed input as a message.
  const h = open([blankPart2], { cols: 120, rows: 30 });
  h.press("\t", KEY.enter, "1");
  h.screen();
  h.press(KEY.enter);
  assert.match(h.screen(), /Only its own tab can take this answer\./);
  // Clicking the option on an unanswerable part 2 does not answer.
  h.click("Yes");
  assert.equal(h.sent.length, 0);
  h.type("hello");
  h.press(KEY.enter);
  assert.deepEqual(h.sent.map((s) => s.request.kind), ["send_prompt"]);
});

test("HIGH-1b: sessionPanel pins the active part in panel.head without duplicating it", () => {
  const long = (label: string) => ({ label, description: "detail ".repeat(35).trim() });
  const s = fullSession([
    part("Part one question?", { header: "StepOne" }),
    part("DELETE second step?", { header: "StepTwo", options: [long("Confirm"), long("Abort")] }),
  ]);
  const h = open([s], { cols: 40, rows: 12 });
  h.press("\t", KEY.enter, "1");
  h.screen();
  h.press(KEY.enter);
  // Now on part 2: active part is pinned even when scrolling down options on 40x12.
  h.press("1");
  for (const _ of [0, 1]) {
    const scr = h.screen();
    assert.match(scr, /StepTwo: DELETE second step\?/, scr);
    assert.doesNotMatch(scr, /Part one question\?/, scr);
    h.press(KEY.down);
  }
  // On a tall screen, part 2's question appears once (pinned in head), not duplicated below buttons.
  const tall = open([s], { cols: 120, rows: 40 });
  tall.press("\t", KEY.enter, "1");
  tall.screen();
  tall.press(KEY.enter);
  const tallScreen = tall.screen();
  assert.equal((tallScreen.match(/DELETE second step\?/g) ?? []).length, 1, tallScreen);
  assert.doesNotMatch(tallScreen, /Part one question\?/, tallScreen);
});

test("HIGH-1c: draft written for part 1 cannot silently send as part 2", () => {
  const s = fullSession([
    part("Which database?"),
    part("Delete production?"),
  ]);
  const h = open([s], { cols: 120, rows: 35 });
  h.press("\t", KEY.enter);
  h.type("yes definitely");
  // Advance part 1 by clicking its option while the draft stays in the field.
  h.click("Alpha");
  const scr = h.screen();
  assert.match(scr, /Delete production\?/);
  // Pressing Enter must NOT silently send the part-1 draft as part 2's answer.
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen().replace(/\s+/g, " "), /asks something else now/);
});

test("HIGH-2a: mouse click on a multi-select option sets markedAt so immediate Enter does not submit", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const s = fullSession([
    part("Pick many?", { multi: true, options: [{ label: "One", description: null }, { label: "Two", description: null }] }),
  ]);
  const h = open([s], { cols: 120, rows: 30 });
  // Open from the needs-you queue so focus is on the panel (Enter calls submit).
  h.press("1");
  h.click("One");
  h.screen();
  // Immediate Enter right after clicking a mark must wait for SETTLE.
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
  t.mock.timers.tick(700);
  h.screen();
  h.press(KEY.enter);
  assert.deepEqual(h.sent.map((x) => x.request), [{ kind: "answer_questions", toolCallId: "call-1", answers: [{ options: [0] }] }]);
});

test("HIGH-2b: undrawn multi-select mark cannot be submitted before it is rendered", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const s = fullSession([
    part("Pick many?", { multi: true, options: [{ label: "One", description: null }, { label: "Two", description: null }] }),
  ]);
  const h = open([s], { cols: 120, rows: 30 });
  h.press("\t", KEY.enter, "1");
  h.screen();
  // Toggle mark 0 with Enter, advance clock past SETTLE WITHOUT rendering the new mark, then press Enter.
  h.press(KEY.enter);
  t.mock.timers.tick(1000);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
});

test("HIGH-2c: a scrolled-off multi-select mark is told on the button that sends it", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const longDesc = "explanation ".repeat(20).trim();
  const s = fullSession([
    part("Pick many?", {
      multi: true,
      options: [
        { label: "FirstOpt", description: longDesc },
        { label: "SecondOpt", description: longDesc },
        { label: "ThirdOpt", description: longDesc },
      ],
    }),
  ]);
  const h = open([s], { cols: 40, rows: 14 });
  h.press("\t", KEY.enter, "1");
  h.screen();
  // Mark FirstOpt (option 0).
  h.press(KEY.enter);
  h.screen();
  // Scroll down to the button; the marked option is off the screen.
  for (let i = 0; i < 30 && !h.screen().includes("Answer these"); i++) h.wheel(5, 5, 2);
  assert.match(h.screen(), /Answer these: 1 FirstOpt/);
  t.mock.timers.tick(1000);
  h.click("Answer these");
  assert.equal(h.sent.length, 1, h.screen());
});

test("HIGH-3a: an open close question suppresses returned draft notes on 40x12", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = open([busy("api"), session("web")], { cols: 40, rows: 12 });
  // Create two returned drafts in notes.
  h.press("\t", KEY.enter);
  h.type("draft one");
  h.press(KEY.enter, KEY.esc, KEY.right, KEY.enter);
  h.type("draft two");
  h.press(KEY.enter, KEY.esc);
  await h.settle({ status: "rejected", code: "busy", message: "Busy" }, 0);
  await h.settle({ status: "rejected", code: "busy", message: "Busy" }, 1);
  // Open api and ask to close it.
  h.press("\t", KEY.enter);
  h.hit("\t", "\t", "\t", KEY.enter);
  await h.tick();
  const scr = h.screen();
  assert.doesNotMatch(scr, /Not sent to/, scr);
  assert.match(scr, /Close “api”\?/, scr);
  assert.match(scr, /y Close session/, scr);
  t.mock.timers.tick(1000);
  h.press("y");
  await h.tick();
  assert.match(h.screen(), /Closed “api”/);
});

test("HIGH-3b: clipped confirmation on 40x12 does not set drawn.stop and refuses y", () => {
  const crowded = open([
    session("api", {
      name: "very-long-session-name-that-wraps",
      machine: "remote-workstation-box",
      subagents: [subagent("w1", { name: "very-long-subagent-name-here", running: true })],
      capabilities: { sendMessage: true, answerQuestion: false, cancelSubagent: true, abortTurn: true },
    }),
  ], { cols: 40, rows: 12 });
  crowded.press("\t", KEY.enter);
  crowded.type("line1");
  crowded.press("\x1b[13;2u");
  crowded.type("line2");
  crowded.press("\x1b[13;2u");
  crowded.type("line3");
  // Trigger a 2-line status so head + body + stop confirmation exceed 12 rows.
  crowded.press("\x1br");
  crowded.press("\x1bx");
  const scr = crowded.screen();
  assert.doesNotMatch(scr, /y stop it/, `expected action bar to be clipped:\n${scr}`);
  crowded.press("y");
  assert.equal(crowded.sent.length, 0);
});

test("MEDIUM-2: a remote close question includes the machine name", async () => {
  const h = open([busy("api", { machine: "laptop" })], { cols: 120, rows: 30 });
  h.press("\t", KEY.enter);
  h.click("Close session");
  await h.tick();
  assert.match(h.screen(), /Close “api · laptop”\?/);
});

