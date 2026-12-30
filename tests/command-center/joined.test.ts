// What joining the one box with the curves and whole answers has to keep true.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ExchangeView, QuestionPart } from "../../src/protocol/index.ts";
import { asking, KEY, open, session } from "./harness.ts";

const START = 1_800_000_000_000;
const note = (from: string, to: string, text: string): ExchangeView =>
  ({ from: { sessionId: from, label: null }, to: { sessionId: to, label: null }, text, at: START + 1 });
const tasks = { items: Array.from({ length: 14 }, (_, i) => ({ id: i + 1, title: `Step ${i + 1}`, state: "pending" as const, note: null })), done: 0, total: 14, open: 14, current: null };
const trio = (messages: ExchangeView[] = [], aaa = {}) => [session("aaa", { messages, state: "idle", ...aaa }), session("bbb", { state: "idle" }), session("ccc", { state: "idle" })];
/** The dots on their way: not those that tell a session's state. */
const dots = (lines: string[]) => lines.join("\n").match(/●(?! working| From| task| idle)/g) ?? [];

test("one light moves at a time on a line, and the one that waited leaves after it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
  const h = open(trio(), { cols: 180, rows: 45 });
  h.lines();
  h.update(trio([note("aaa", "bbb", "one"), note("bbb", "aaa", "two")]));
  t.mock.timers.tick(200);
  assert.equal(dots(h.lines()).length, 1, h.screen());
  t.mock.timers.tick(900);
  assert.equal(dots(h.lines()).length, 1, h.screen());
  for (let spent = 0; spent < 10_000; spent += 100) { t.mock.timers.tick(100); h.lines(); }
  const before = h.state.renders;
  t.mock.timers.tick(10_000);
  assert.equal(h.state.renders, before);
});

for (const [name, choose] of [["a click", (h: ReturnType<typeof open>) => h.card("aaa-repo")], ["the keyboard", (h: ReturnType<typeof open>) => h.press("\t", KEY.enter)]] as const) {
  test(`at 80 columns a card chosen with ${name} stays in sight with its curve`, (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
    const h = open(trio([note("bbb", "aaa", "rows moved")], { tasks }), { cols: 80, rows: 24 });
    h.lines();
    choose(h);
    h.screen();
    t.mock.timers.tick(400);
    assert.match(h.screen(), /[▸◂▲▼]/);
    assert.match(h.screen(), /┃.*aaa-repo/);
  });
}

const part = (question: string, overrides: Partial<QuestionPart> = {}): QuestionPart =>
  ({ question, header: null, options: [{ label: "Red", description: null }, { label: "Blue", description: null }], multi: false, custom: true, ...overrides });
const whole = () => {
  const parts = [part("Colour?"), part("Sizes?", { multi: true, options: [{ label: "Small", description: null }, { label: "Large", description: null }] })];
  const s = asking("a", { parts, question: "Colour?", options: parts[0]!.options, answerable: false, full: true });
  return { ...s, answersDir: "/answers", capabilities: { ...s.capabilities, answerQuestion: false, answerFull: true } };
};
/** Ends at the review, after the settle time a confirmation asks for. */
const answerBoth = (h: ReturnType<typeof open>, t: TestContext) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  h.press("\t", KEY.enter, "2");
  h.screen();
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0, "nothing goes before the last part");
  h.press("1");
  h.screen();
  h.press(KEY.enter, "2");
  h.screen();
  h.press(KEY.enter);
  h.screen();
  t.mock.timers.tick(1000);
  h.click("these");
  h.screen();
  t.mock.timers.tick(1000);
};

test("a whole question is reviewed and answered once, after its last part, several choices where it takes them", (t) => {
  const h = open([whole()]);
  answerBoth(h, t);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /Review answers/);
  h.click("Send answers ⏎");
  assert.deepEqual(h.sent.map((s) => s.request), [{ kind: "answer_questions", toolCallId: "call-1", answers: [{ options: [1] }, { options: [0, 1] }] }]);
  assert.equal(h.sent[0]!.target.answersDir, "/answers");
});

for (const [outcome, words] of [
  [{ status: "rejected", code: "not_attributable", message: "x" }, /own answers.*[Aa]nswer it in its own session/],
  [{ status: "timeout", retracted: false }, /no answer in time; it may have arrived/],
  [{ status: "timeout", retracted: true }, /no answer in time.*will not run/],
] as const) {
  test(`a whole answer that ends ${outcome.status} ${"code" in outcome ? outcome.code : outcome.retracted} says so plainly`, async (t) => {
    const h = open([whole()], { cols: 180 });
    answerBoth(h, t);
    h.click("Send answers ⏎");
    await h.settle(outcome);
    assert.match(h.screen().replace(/\s+/g, " "), words);
    assert.match(h.screen(), /Open session/);
    assert.doesNotMatch(h.screen(), /Not sent to/);
  });
}

test("a part that takes several choices is finished with the keyboard too, never by the key that marked", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const h = open([whole()]);
  h.press("\t", KEY.enter, "2");
  h.screen();
  h.press(KEY.enter);
  for (const key of ["1", KEY.enter]) { h.press(key); h.screen(); }
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0, "a repeated Enter only marked");
  t.mock.timers.tick(1000);
  h.screen();
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0, "shows review before sending");
  assert.match(h.screen(), /Review answers/);
  t.mock.timers.tick(1000);
  h.click("Send answers ⏎");
  assert.deepEqual(h.sent.map((s) => s.request), [{ kind: "answer_questions", toolCallId: "call-1", answers: [{ options: [1] }, { options: [0] }] }]);
});
