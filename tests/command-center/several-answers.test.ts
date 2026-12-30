// A question that takes several answers, and the waits before a press is taken, through the drawn screen.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { QuestionPart } from "../../src/protocol/index.ts";
import { asking, KEY, open } from "./harness.ts";

const START = 1_800_000_000_000;
const SIZES = [[80, 24], [160, 45]] as const;
const long = (name: string) => `${name} ${"keeps every record and explains why it matters ".repeat(5)}`.trim();

const question = (part: Partial<QuestionPart>) => {
  const whole: QuestionPart = {
    question: "Which of these?", header: null, custom: true, multi: true,
    options: ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"].map((name) => ({ label: long(name), description: long(name) })),
    ...part,
  };
  const s = asking("a", { kind: "choice", parts: [whole], question: whole.question, options: whole.options, multi: whole.multi, custom: whole.custom, answerable: false, full: true });
  return { ...s, answersDir: "/answers", capabilities: { ...s.capabilities, answerQuestion: false, answerFull: true } };
};

const inPanel = (t: TestContext, cols: number, rows: number, part: Partial<QuestionPart> = {}) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const h = open([question(part)], { cols, rows });
  h.press("\t", KEY.enter);
  h.screen();
  t.mock.timers.tick(1000);
  return h;
};

/** Pages down until the text is on screen, the clock standing still. */
const pageTo = (h: ReturnType<typeof open>, text: string) => {
  for (let i = 0; i < 60 && !h.screen().includes(text); i++) h.press(KEY.pageDown);
  assert.ok(h.screen().includes(text), h.screen());
};

const mark = (t: TestContext, h: ReturnType<typeof open>, ...numbers: string[]) => {
  for (const number of numbers) {
    h.press(number);
    h.screen();
    t.mock.timers.tick(1000);
    h.press(KEY.enter);
    h.screen();
    t.mock.timers.tick(1000);
  }
};

const answered = (h: ReturnType<typeof open>) => (h.sent.at(-1)!.request as { answers?: Array<{ options?: number[] }> }).answers;

for (const [cols, rows] of SIZES) {
  test(`${cols}x${rows}: the marks are told beside the button, and a click sends them`, (t) => {
    const h = inPanel(t, cols, rows);
    mark(t, h, "1", "2");
    pageTo(h, "Answer these");
    t.mock.timers.tick(1000);
    const before = h.screen();
    h.click("Answer these");
    assert.equal(h.sent.length, 1, h.screen());
    assert.match(before, /Answer these: 1 Alpha.*2 Bravo/s);
    assert.deepEqual(answered(h)![0]!.options, [0, 1]);
  });

  test(`${cols}x${rows}: Tab reaches the button and Space sends what it tells`, (t) => {
    const h = inPanel(t, cols, rows);
    mark(t, h, "1", "2");
    pageTo(h, "Answer these");
    for (let i = 0; i < 40; i++) {
      h.press("\t");
      if (/\x1b\[7mAnswer these/.test(h.center.render(cols).join("\n"))) break;
    }
    t.mock.timers.tick(1000);
    assert.match(h.screen(), /Answer these: 1 Alpha.*2 Bravo/s);
    h.press(" ");
    assert.equal(h.sent.length, 1, h.screen());
  });

  test(`${cols}x${rows}: the wait starts when the button first appears, and says so`, (t) => {
    const h = inPanel(t, cols, rows);
    mark(t, h, "1");
    if (h.screen().includes("Answer these")) return;
    pageTo(h, "Answer these");
    h.click("Answer these");
    assert.equal(h.sent.length, 0);
    assert.match(h.screen(), /only just appeared/);
    t.mock.timers.tick(1000);
    h.click("Answer these");
    assert.equal(h.sent.length, 1, h.screen());
  });

  test(`${cols}x${rows}: the wait starts when an answer first appears`, (t) => {
    const options = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"].map((name) => ({ label: name, description: `${long(name)} END-${name}` }));
    const h = inPanel(t, cols, rows, { multi: false, options });
    if (h.screen().includes("END-Foxtrot")) return;
    for (let i = 0; i < 90 && !h.screen().includes("END-Foxtrot"); i++) h.wheel(cols - 10, 12, 1);
    h.click("END-Foxtrot");
    assert.equal(h.sent.length, 0);
    assert.match(h.screen(), /only just appeared/);
    t.mock.timers.tick(1000);
    h.click("END-Foxtrot");
    assert.equal(h.sent.length, 1, h.screen());
  });
}

test("80x24: typed words take the marks only with the button on the last frame", (t) => {
  const h = inPanel(t, 80, 24);
  mark(t, h, "1");
  h.press("o", "k");
  h.screen();
  t.mock.timers.tick(1000);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /Scroll to “Answer these” to see what it sends/);
  pageTo(h, "Answer these: 1");
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
  t.mock.timers.tick(1000);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 1, h.screen());
  assert.deepEqual(answered(h)![0]!.options, [0]);
});

test("80x24: the line asking to scroll goes once all has been read", (t) => {
  const h = inPanel(t, 80, 24, { multi: false, question: "Is this right? ".repeat(120).trim() });
  h.press("y");
  h.screen();
  t.mock.timers.tick(1000);
  h.press(KEY.enter);
  assert.match(h.screen(), /Scroll to read the whole question/);
  for (let i = 0; i < 30; i++) { h.press(KEY.pageDown); h.screen(); }
  assert.doesNotMatch(h.screen(), /Scroll to read/);
});

test("80x24: an Enter that comes before the number is drawn says nothing was sent", (t) => {
  const h = inPanel(t, 80, 24, { multi: false, options: [{ label: "Yes", description: null }, { label: "No", description: null }] });
  h.press("1", KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /Nothing was sent.*Press again/);
});
