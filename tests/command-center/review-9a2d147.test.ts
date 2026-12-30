// What the review of 9a2d147 found, each following the report's steps.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { QuestionPart, QuestionView, SessionView } from "../../src/protocol/index.ts";
import { asking, KEY, open, session } from "./harness.ts";

const BIG = { cols: 140, rows: 40 };
const clock = (t: TestContext) => { t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 }); return (ms = 1000) => t.mock.timers.tick(ms); };
const part = (question: string): QuestionPart =>
  ({ question, header: null, options: [{ label: "Red", description: null }, { label: "Blue", description: null }], multi: false, custom: true });
function twoParts(id: string): SessionView {
  const parts = [part("First?"), part("Second?")];
  const s = asking(id, { ...parts[0]!, parts, toolCallId: "call-1", answerable: false, full: true } as Partial<QuestionView>);
  return { ...s, answersDir: "/answers", capabilities: { ...s.capabilities, answerQuestion: false, answerFull: true } };
}

test("the next part is answered with the mouse where the last one was, after a moment", (t) => {
  const tick = clock(t);
  const h = open([twoParts("alpha")], BIG);
  h.card("alpha-repo");
  tick();
  const { x, y } = h.at("Red");
  h.clickAt(x, y);
  assert.match(h.screen(), /Second\?/);
  const again = h.at("Red");
  // The click aimed at what was there before is still not taken, nor one that repeats it.
  tick(300);
  h.clickAt(again.x, again.y);
  tick(400);
  h.clickAt(again.x, again.y);
  assert.match(h.screen(), /Question 2 of 2/);
  tick();
  h.clickAt(again.x, again.y);
  assert.match(h.screen(), /Review answers/);
});

test("Enter held on an option of a long question doesn't answer as its last rows come up", (t) => {
  const tick = clock(t);
  const question = `${Array.from({ length: 600 }, (_, i) => `w${i}`).join(" ")}?`;
  const h = open([asking("alpha", { toolCallId: "q", question })], { cols: 80, rows: 24 });
  h.hit("1");
  h.screen();
  tick();
  h.hit("1");
  h.screen();
  tick();
  for (let n = 0; n < 40; n++) h.hit(KEY.pageUp);
  for (let n = 0; n < 40; n++) { h.hit(KEY.pageDown, KEY.enter); tick(5); }
  assert.equal(h.sent.length, 0);
  for (let n = 0; n < 5 && !h.sent.length; n++) { tick(); h.hit(KEY.enter); h.screen(); }
  assert.equal(h.sent.length, 1);
});

test("Enter right after a text is put back doesn't send it again", async (t) => {
  const tick = clock(t);
  const h = open([session("alpha")], BIG);
  h.card("alpha-repo");
  h.type("rename it");
  tick();
  h.hit(KEY.enter);
  await h.settle({ status: "timeout", retracted: false } as never);
  tick();
  h.hit("\x1bi");
  tick(5);
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 2);
});

test("Enter right after Later doesn't start the session a text was written for", (t) => {
  const tick = clock(t);
  const h = open([asking("alpha", { toolCallId: "q", question: "Push?" })], { ...BIG, herdr: true });
  h.type("a goal");
  h.card("alpha-repo");
  tick();
  h.hit("\x1br");
  tick(5);
  h.hit(KEY.enter);
  assert.equal(h.started.length, 0);
  tick();
  h.hit(KEY.enter);
  assert.equal(h.started.length, 1);
});
