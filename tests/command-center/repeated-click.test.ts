import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { asking, KEY, open, session } from "./harness.ts";
import type { QuestionView } from "../../src/protocol/index.ts";

// Neither takes a typed answer, so only the question itself tells them apart.
const first: Partial<QuestionView> = { question: "Run git status?", custom: false };
const second: Partial<QuestionView> = { question: "Run rm -rf build?", custom: false, toolCallId: "call-2" };

const clock = (t: TestContext) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  return (ms: number) => t.mock.timers.tick(ms);
};

async function answeredFirst(t: TestContext) {
  const wait = clock(t);
  const h = open([asking("s1", first)], { cols: 80, rows: 24 });
  h.hit("1");
  wait(700);
  const spot = h.at("Yes");
  h.clickAt(spot.x, spot.y);
  assert.equal(h.sent.length, 1);
  await h.settle({ status: "accepted", data: {} });
  const arrive = (q = second) => { h.update([asking("s1", q)]); h.lines(); };
  return { h, wait, spot, arrive };
}

const answers = (h: ReturnType<typeof open>) => h.sent.slice(1).map((s) => (s.request as { toolCallId?: string }).toolCallId);

for (const [name, dx] of [["the same cell", 0], ["a neighbouring cell", 1], ["three cells aside", 3]] as const) {
  test(`a repeated click on ${name} does not answer the next question before it settled`, async (t) => {
    const { h, wait, spot, arrive } = await answeredFirst(t);
    wait(50);
    arrive();
    h.clickAt(spot.x + dx, spot.y);
    assert.deepEqual(answers(h), []);
    wait(700);
    h.lines();
    h.clickAt(spot.x + dx, spot.y);
    assert.deepEqual(answers(h), ["call-2"]);
  });
}

test("a question cleared briefly in between is still another question to a click", async (t) => {
  const { h, wait, spot, arrive } = await answeredFirst(t);
  h.update([session("s1")]);
  h.lines();
  wait(100);
  arrive();
  h.clickAt(spot.x, spot.y);
  assert.deepEqual(answers(h), []);
  wait(700);
  h.lines();
  h.clickAt(spot.x, spot.y);
  assert.deepEqual(answers(h), ["call-2"]);
});

// The id and the wording stay: any other difference is another question too.
test("the same call asking about other options is another question to a click", async (t) => {
  const { h, wait, spot, arrive } = await answeredFirst(t);
  arrive({ ...first, toolCallId: "call-2", options: [{ label: "Yes", description: "and delete" }, { label: "No", description: null }] });
  h.clickAt(spot.x, spot.y);
  assert.deepEqual(answers(h), []);
  wait(700);
  h.lines();
  h.clickAt(spot.x, spot.y);
  assert.deepEqual(answers(h), ["call-2"]);
});

test("a click still answers a question that is only redrawn", (t) => {
  const wait = clock(t);
  const h = open([asking("s1", first)], { cols: 80, rows: 24 });
  h.hit("1");
  wait(700);
  const spot = h.at("Yes");
  h.update([{ ...asking("s1", first), activityLabel: "Still waiting", updatedAt: 2 }]);
  h.lines();
  h.wheel(spot.x, spot.y, 1);
  h.wheel(spot.x, spot.y, -1);
  h.lines();
  h.clickAt(spot.x, spot.y);
  assert.equal(h.sent.length, 1);
});

for (const gap of [false, true]) {
  test(`a number and Enter do not answer the next question before it settled${gap ? ", after a brief clear" : ""}`, async (t) => {
    const { h, wait, arrive } = await answeredFirst(t);
    if (gap) { h.update([session("s1")]); h.lines(); wait(100); }
    arrive();
    h.hit(KEY.enter, "1", KEY.enter);
    assert.deepEqual(answers(h), []);
    wait(700);
    h.hit(KEY.enter);
    assert.deepEqual(answers(h), ["call-2"]);
  });
}

const part = (question: string) => ({ question, header: null, multi: false, custom: false, options: [{ label: "Yes", description: null }, { label: "No", description: null }] });
const both: Partial<QuestionView> = { kind: "questionnaire", custom: false, full: true, parts: [part("Run the tests?"), part("Delete the build?")] };

function secondPart(t: TestContext) {
  const wait = clock(t);
  const s = asking("s1", both);
  const h = open([{ ...s, capabilities: { ...s.capabilities, answerFull: true } }], { cols: 80, rows: 40 });
  h.hit("1");
  wait(700);
  const spot = h.at("Yes");
  return { h, wait, spot };
}

test("a repeated click does not answer the next part before it settled", (t) => {
  const { h, wait, spot } = secondPart(t);
  h.clickAt(spot.x, spot.y);
  h.lines();
  const next = h.at("Yes");
  h.clickAt(next.x, next.y);
  assert.doesNotMatch(h.screen(), /Send answers/);
  wait(700);
  h.lines();
  h.clickAt(next.x, next.y);
  assert.match(h.screen(), /Send answers/);
});

// A part answered by key is only noted: the review is what sends, and it waits.
test("keys that run through the parts send nothing before the review settled", (t) => {
  const { h, wait } = secondPart(t);
  h.hit("1", KEY.enter);
  h.hit("1", KEY.enter);
  assert.match(h.screen(), /Send answers/);
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
  wait(700);
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
});

test("the next session's question is not answered by a number and Enter before it settled", async (t) => {
  const wait = clock(t);
  const h = open([asking("s1", first), asking("s2", second)], { cols: 80, rows: 24 });
  h.hit("1");
  wait(700);
  h.hit("1", KEY.enter);
  assert.equal(h.sent.length, 1);
  await h.settle({ status: "accepted", data: {} });
  h.lines();
  assert.match(h.screen(), /Run rm -rf build\?/);
  h.hit("1", KEY.enter);
  assert.equal(h.sent.length, 1);
  wait(700);
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 2);
});
