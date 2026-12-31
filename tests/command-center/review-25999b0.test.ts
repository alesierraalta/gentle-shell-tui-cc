// T38: what the review of 25999b0 found, each following the report's steps.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { carriedOver, newDrafts } from "../../src/command-center/view.ts";
import type { QuestionPart, QuestionView, SessionView } from "../../src/protocol/index.ts";
import { machine, on } from "./fleet-fixtures.ts";
import { asking, KEY, open, session, busy } from "./harness.ts";

type UI = ReturnType<typeof open>;
const BIG = { cols: 140, rows: 40 };
const START = 1_800_000_000_000;
const clock = (t: TestContext) => { t.mock.timers.enable({ apis: ["Date"], now: START }); return (ms = 1000) => t.mock.timers.tick(ms); };
const q = (id: string, toolCallId: string, question: string) => asking(id, { toolCallId, question });
const chosen = (h: UI) => h.screen().split("\n").slice(0, 8).join("\n");

const part = (question: string, more: Partial<QuestionPart> = {}): QuestionPart =>
  ({ question, header: null, options: [{ label: "Red", description: null }, { label: "Blue", description: null }], multi: false, custom: true, ...more });
function full(id: string, parts: QuestionPart[], toolCallId = "call-1"): SessionView {
  const s = asking(id, { ...parts[0]!, parts, toolCallId, answerable: false, full: true } as Partial<QuestionView>);
  return { ...s, answersDir: "/answers", capabilities: { ...s.capabilities, answerQuestion: false, answerFull: true } };
}
const two = (id: string, toolCallId = `${id}-call`) => full(id, [part(`${id} first?`), part(`${id} second?`)], toolCallId);

// 1. A text keeps what it was written for, however the user comes back to it.

const comeBack: Array<[string, (h: UI, tick: () => void) => void]> = [
  ["Escape and its card", (h, tick) => { h.hit(KEY.esc); tick(); h.card("alpha-repo"); }],
  ["its card twice", (h, tick) => { h.card("alpha-repo"); h.screen(); tick(); h.card("alpha-repo"); }],
  ["Escape and alt+e", (h, tick) => { h.hit(KEY.esc); tick(); h.hit("\x1be"); }],
  ["another card and back", (h, tick) => { h.card("bravo-repo"); h.screen(); tick(); h.card("alpha-repo"); }],
];

for (const [name, back] of comeBack) {
  test(`a rejected message is not an answer after ${name}`, async (t) => {
    const tick = clock(t);
    const h = open([session("alpha"), session("bravo")], BIG);
    h.card("alpha-repo");
    h.screen();
    h.type("yes, delete the old logs");
    tick();
    h.hit(KEY.enter);
    h.update([q("alpha", "q-drop", "Drop the production database?"), session("bravo")]);
    await h.settle({ status: "rejected", code: "question_open", message: "open" });
    h.screen();
    tick();
    back(h, tick);
    h.screen();
    tick();
    h.hit(KEY.enter);
    tick();
    h.hit(KEY.enter);
    assert.equal(h.sent.length, 1);
    assert.match(h.screen(), /Nothing was sent/);
    assert.match(h.screen(), /See what it asks now/);
  });

  test(`an unsent answer is not another question's after ${name}`, (t) => {
    const tick = clock(t);
    const h = open([q("alpha", "q1", "Push to staging?"), session("bravo")], BIG);
    h.card("alpha-repo");
    h.screen();
    h.type("yes go ahead");
    h.update([q("alpha", "q2", "Delete the backups?"), session("bravo")]);
    tick();
    back(h, tick);
    h.screen();
    tick();
    h.hit(KEY.enter);
    assert.equal(h.sent.length, 0);
    assert.match(h.screen(), /See what it asks now/);
  });
}

test("an unsent answer asks for its destination again after passing by bravo, and goes only once taken", (t) => {
  const tick = clock(t);
  const h = open([q("alpha", "q1", "Push to staging?"), session("bravo")], BIG);
  h.card("alpha-repo");
  h.screen();
  h.type("yes go ahead");
  h.card("bravo-repo");
  assert.match(chosen(h), /This was written for “[^”]*alpha[^”]*”, not for “[^”]*bravo/);
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
  h.update([q("alpha", "q2", "Delete the backups?"), session("bravo")]);
  h.card("alpha-repo");
  h.screen();
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
  h.click("See what it asks now");
  h.screen();
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
  assert.equal((h.sent[0]!.request as { toolCallId?: string }).toolCallId, "q2");
});

// A free text, never sent and no question's answer, goes with the recipient the user chooses.

const sentTo = (h: UI) => h.sent.map((s) => [s.target.id, s.request.kind]);
/** Writes where `from` says, then lets the settle time pass after `pick`. */
function written(tick: () => void, from: string | null, pick: (h: UI) => void, sessions: SessionView[] = [session("alpha"), session("bravo")]): UI {
  const h = open(sessions, { ...BIG, herdr: true });
  if (from) h.card(`${from}-repo`);
  h.screen();
  h.type("rename it");
  tick();
  pick(h);
  h.screen();
  return h;
}

test("a text written for a new session goes to the card the user then chooses, with one Enter", (t) => {
  const tick = clock(t);
  const h = written(tick, null, (h) => h.card("alpha-repo"));
  assert.match(h.screen(), /alpha ⌄/);
  assert.doesNotMatch(h.screen(), /Nothing was sent/);
  tick();
  h.hit(KEY.enter);
  assert.deepEqual(sentTo(h), [["alpha", "send_prompt"]]);
  assert.equal(h.started.length, 0);
});

test("a message text goes to the one chosen after, and the one it was written for gets nothing", (t) => {
  const tick = clock(t);
  const h = written(tick, "alpha", (h) => h.card("bravo-repo"));
  tick();
  h.hit(KEY.enter);
  assert.deepEqual(sentTo(h), [["bravo", "send_prompt"]]);
});

const picks: Array<[string, (h: UI) => void, string]> = [
  ["the recipient list", (h) => { h.hit("\x1bw", KEY.down, KEY.down, KEY.enter); }, "bravo"],
  ["the search", (h) => { h.click("⌕ Find a session"); h.type("bravo"); h.hit(KEY.enter); }, "bravo"],
];
for (const [name, pick, to] of picks) {
  test(`a message text follows a recipient chosen by ${name}`, (t) => {
    const tick = clock(t);
    const h = written(tick, "alpha", pick);
    tick();
    h.hit(KEY.enter);
    assert.deepEqual(sentTo(h), [[to, "send_prompt"]]);
  });
}

test("a message text follows alt+e to the session that needs the user", (t) => {
  const tick = clock(t);
  const waits = asking("bravo", { custom: false });
  const h = written(tick, "alpha", (h) => h.hit("\x1be"), [session("alpha"), waits]);
  tick();
  h.hit(KEY.enter);
  assert.deepEqual(sentTo(h), [["bravo", "send_prompt"]]);
});

const leaves: Array<[string, (h: UI) => void]> = [
  ["Escape", (h) => h.hit(KEY.esc)],
  ["its card pressed again", (h) => h.card("alpha-repo")],
];
for (const [name, leave] of leaves) {
  // As in GPUI: nobody chosen is a new session, and what is written stays.
  test(`a message text becomes a new session's first message after ${name}`, (t) => {
    const tick = clock(t);
    const h = written(tick, "alpha", leave);
    h.hit(KEY.enter);
    assert.equal(h.started.length, 0);
    tick();
    h.hit(KEY.enter);
    assert.equal(h.started.length, 1);
    assert.equal(h.sent.length, 0);
  });
}

test("a message text becomes a new session's first message with + New session", (t) => {
  const tick = clock(t);
  const h = written(tick, "alpha", (h) => { h.click("+ New session"); h.hit(KEY.enter); });
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.deepEqual(h.started, [{ cwd: h.started[0]?.cwd, text: "rename it" }]);
});

test("Enter right after choosing waits for the settle time", (t) => {
  const tick = clock(t);
  const h = written(tick, "alpha", (h) => h.card("bravo-repo"));
  t.mock.timers.tick(5);
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
  tick();
  h.hit(KEY.enter);
  assert.deepEqual(sentTo(h), [["bravo", "send_prompt"]]);
});

test("a free text never becomes an answer without its button", (t) => {
  const tick = clock(t);
  const h = written(tick, "alpha", (h) => h.card("bravo-repo"), [session("alpha"), q("bravo", "q1", "Delete the backups?")]);
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
  h.click("Answer “bravo” with it");
  h.screen();
  tick();
  h.hit(KEY.enter);
  assert.deepEqual(sentTo(h), [["bravo", "answer_question"]]);
});

test("a question that appears in the chosen session after the text was written needs the button too", (t) => {
  const tick = clock(t);
  const h = written(tick, "alpha", (h) => h.card("bravo-repo"));
  h.update([session("alpha"), q("bravo", "q1", "Delete the backups?")]);
  h.screen();
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /See what it asks now/);
});

test("a text does not follow when the screen leaves its session without a choice of recipient", (t) => {
  const tick = clock(t);
  const h = written(tick, "alpha", (h) => h.hit("\x1br"), [q("alpha", "q1", "Push?"), session("bravo")].map((s) => ({ ...s, question: null, state: "blocked" as const })));
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.equal(h.started.length, 0);
});

// What keeps its button however the recipient is chosen.

async function returned(tick: () => void, outcome: Parameters<UI["settle"]>[0]): Promise<UI> {
  const h = written(tick, "alpha", () => {});
  h.hit(KEY.enter);
  await h.settle(outcome);
  h.screen();
  return h;
}

test("a returned text does not follow the user's choice", async (t) => {
  const tick = clock(t);
  const h = await returned(tick, { status: "rejected", code: "busy", message: "Busy" });
  tick();
  h.card("bravo-repo");
  h.screen();
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
  assert.match(h.screen(), /written for “alpha”/);
});

test("a text that may have arrived does not follow the user's choice, also once taken to another by its button", async (t) => {
  const tick = clock(t);
  const h = await returned(tick, { status: "timeout", retracted: false });
  h.hit("\x1bi");
  h.card("bravo-repo");
  h.screen();
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
  h.click("Send it to");
  h.card("alpha-repo");
  h.screen();
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
});

test("a text written as an answer stays held once it is taken as a message", (t) => {
  const tick = clock(t);
  const h = written(tick, "alpha", () => {}, [q("alpha", "q1", "Push?"), session("bravo"), session("charlie")]);
  h.update([session("alpha"), session("bravo"), session("charlie")]);
  h.hit(KEY.enter);
  h.click("Send it as a message");
  h.card("bravo-repo");
  h.screen();
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
});

test("a message text kept by an older version does not follow the user's choice", (t) => {
  const tick = clock(t);
  const to = { key: JSON.stringify(["pc", "alpha"]), name: "alpha" };
  const kept = { ...newDrafts(), to, bound: { to: to.key, as: "message" } };
  delete kept.rules;
  kept.field.setText("rename it");
  const h = open([session("alpha"), session("bravo")], { ...BIG, drafts: carriedOver(kept, "pc") });
  h.card("bravo-repo");
  h.screen();
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
});

test("an older version's answer kept without its question does not follow the user's choice", (t) => {
  const tick = clock(t);
  const kept = { composers: new Map([["answer:alpha", { kind: "answer" as const, sessionId: "alpha", name: "alpha", input: { getValue: () => "yes go ahead" }, sending: false }]]) };
  const h = open([session("alpha"), session("bravo")], { ...BIG, drafts: carriedOver(kept as never, "pc") });
  h.card("bravo-repo");
  h.screen();
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
});

test("a text written for a new session in another folder is not free", (t) => {
  const tick = clock(t);
  const drafts = newDrafts();
  const first = open([session("alpha")], { ...BIG, drafts, cwd: "/work/one" });
  first.type("start on the docs");
  first.center.dispose();
  const h = open([session("alpha")], { ...BIG, drafts, cwd: "/work/two" });
  h.card("alpha-repo");
  h.screen();
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
});

// 2. No confirmation is taken in the same breath as what brought it.

/** At the review of alpha's two parts, both written; the last Enter has just been pressed. */
function atReview(tick: (ms?: number) => void, answers: "typed" | "numbers" = "typed"): UI {
  const h = open([two("alpha")], BIG);
  h.card("alpha-repo");
  h.screen();
  if (answers === "numbers") h.hit(KEY.esc, "1");
  for (const n of [1, 2]) {
    tick();
    if (answers === "typed") h.type(`answer ${n}`);
    else h.hit("1");
    h.hit(KEY.enter);
  }
  assert.match(h.screen(), /Review answers/);
  return h;
}

for (const ms of [5, 30, 100, 300]) {
  for (const answers of ["typed", "numbers"] as const) {
    test(`a second Enter ${ms} ms after the last part (${answers}) does not send the review; a later one does`, (t) => {
      const tick = clock(t);
      const h = atReview(tick, answers);
      tick(ms);
      h.hit(KEY.enter);
      assert.equal(h.sent.length, 0);
      tick();
      h.hit(KEY.enter);
      assert.equal(h.sent.length, 1);
    });
  }
}

test("Enter right after it may have arrived does not send again, nor does one plain Enter later", async (t) => {
  const tick = clock(t);
  const h = atReview(tick);
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
  await h.settle({ status: "timeout", retracted: false });
  h.screen();
  tick(5);
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
  assert.match(h.screen(), /may (already )?have arrived/);
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 2);
});

test("marks whose answer may have arrived are not sent again by one plain Enter", async (t) => {
  const tick = clock(t);
  const h = open([full("alpha", [part("Which?", { multi: true })])], BIG);
  h.hit("1");
  h.hit("1");
  tick();
  h.hit(KEY.enter);
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
  await h.settle({ status: "timeout", retracted: false });
  h.screen();
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 2);
});

test("Enter right after the screen moved to another session's review does not send it", async (t) => {
  const tick = clock(t);
  const h = open([two("alpha"), two("bravo")], BIG);
  for (const id of ["bravo", "alpha"]) {
    h.card(`${id}-repo`);
    h.screen();
    for (const n of [1, 2]) {
      tick();
      h.type(`${id} ${n}`);
      h.hit(KEY.enter);
    }
  }
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
  await h.settle({ status: "accepted", data: {} });
  h.screen();
  tick(5);
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[1]!.target.id, "bravo");
});

test("a yes pressed with the close it confirms is not taken", async (t) => {
  const tick = clock(t);
  const h = open([busy("alpha")], BIG);
  h.card("alpha-repo");
  h.click("Close session");
  await h.tick();
  tick(5);
  h.hit("y");
  await h.tick();
  assert.doesNotMatch(h.screen(), /Closed “alpha”/);
  tick();
  h.hit("y");
  await h.tick();
  assert.match(h.screen(), /Closed “alpha”/);
});

// 3 and 4. A question taller than the panel.

const words = Array.from({ length: 600 }, (_, i) => `w${i}`);
const LONG = `${words.join(" ")}?`;
const seenWords = (frames: string) => words.filter((word) => !new RegExp(`\\b${word}\\b`).test(frames));

/** Chooses alpha by its number; its question does not fit 80x24. */
function tall(): { h: UI; frames: () => string; look: () => void } {
  const h = open([asking("alpha", { question: LONG })], { cols: 80, rows: 24 });
  let frames = "";
  const look = () => { frames += `\n${h.screen()}`; };
  h.hit("1");
  look();
  return { h, frames: () => frames, look };
}

test("an option is not sent by keyboard while part of the question was never drawn", (t) => {
  const tick = clock(t);
  const { h, frames, look } = tall();
  h.hit("1");
  look();
  tick();
  h.hit(KEY.enter);
  look();
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /Scroll to read the whole question/);
  for (let i = 0; i < 40; i++) h.hit(KEY.pageUp);
  look();
  for (let i = 0; i < 40 && seenWords(frames()).length; i++) { h.hit(KEY.pageDown); look(); }
  tick();
  h.hit(KEY.enter);
  // The option with the keyboard may be off screen by now: the next press brings it back.
  tick();
  if (!h.sent.length) h.hit(KEY.enter);
  look();
  assert.equal(h.sent.length, 1);
  assert.deepEqual(seenWords(frames()), []);
});

test("an option is not sent by a click while part of the question was never drawn", (t) => {
  const tick = clock(t);
  const { h } = tall();
  h.wheel(5, 15, 100);
  h.screen();
  tick();
  h.click("No");
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /Scroll to read the whole question/);
});

test("a question taller than the panel is answered in one's own words once all of it was drawn", (t) => {
  const tick = clock(t);
  const { h, frames, look } = tall();
  h.type("go ahead");
  look();
  tick();
  h.hit(KEY.enter);
  look();
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /Scroll to read the whole question/);
  for (let i = 0; i < 40; i++) h.hit(KEY.pageUp);
  look();
  for (let i = 0; i < 40 && seenWords(frames()).length; i++) { h.hit(KEY.pageDown); look(); }
  tick();
  h.hit(KEY.enter);
  // The option with the keyboard may be off screen by now: the next press brings it back.
  tick();
  if (!h.sent.length) h.hit(KEY.enter);
  look();
  assert.equal(h.sent.length, 1);
  assert.deepEqual(seenWords(frames()), []);
});

// 5. Progress belongs to one session.

test("two sessions asking the same with the same id keep their own parts", (t) => {
  const tick = clock(t);
  const same = (id: string) => full(id, [part("First?"), part("Second?")], "call_0");
  const h = open([same("alpha"), same("bravo")], BIG);
  h.card("alpha-repo");
  h.screen();
  h.type("for-a");
  tick();
  h.hit(KEY.enter);
  assert.match(h.screen(), /Second\?/);
  h.card("bravo-repo");
  assert.match(h.screen(), /First\?/);
  assert.doesNotMatch(h.screen(), /Second\?/);
});

// 6. Marks are seen over several frames.

test("marks that do not fit one frame together can be sent", (t) => {
  const tick = clock(t);
  const options = Array.from({ length: 9 }, (_, i) => ({ label: `Opt${i}`, description: `what option ${i} means, told in one ordinary sentence of the usual length, no more than that` }));
  const h = open([full("alpha", [part("Which?", { multi: true, options })])], { cols: 80, rows: 24 });
  h.hit("1");
  h.hit("1");
  tick();
  h.hit(KEY.enter);
  tick();
  h.hit("9");
  tick();
  h.hit(KEY.enter);
  tick();
  for (let i = 0; i < 10 && !h.screen().includes("Answer these: 1 Opt0 · 9 Opt8"); i++) h.hit(KEY.pageDown);
  tick();
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1, h.screen());
  assert.deepEqual((h.sent[0]!.request as { answers: unknown }).answers, [{ options: [0, 8] }]);
});

// 7. An older version may have tied an answer to the wrong question.

for (const [name, keep] of [
  ["in its box", (s: SessionView) => ({ ...newDrafts(), rules: undefined, to: { key: JSON.stringify(["pc", "alpha"]), name: "alpha" }, bound: { to: JSON.stringify(["pc", "alpha"]), as: `answer ${JSON.stringify({ ...s.question, openedAt: null })}#0` } })],
  ["set aside", (s: SessionView) => ({ composers: new Map([["answer:alpha", { kind: "answer", sessionId: "alpha", name: "alpha", question: s.question, input: { getValue: () => "yes go ahead" }, sending: false }]]) })],
] as const) {
  test(`an answer kept by an older version, ${name}, asks for its destination again`, (t) => {
    const tick = clock(t);
    const now = q("alpha", "q2", "Delete the backups?");
    const kept = keep(now) as Record<string, any>;
    delete kept.rules;
    if (kept.field) kept.field.setText("yes go ahead");
    const h = open([now], { ...BIG, drafts: carriedOver(kept, "pc") });
    h.screen();
    tick();
    h.hit(KEY.enter);
    assert.equal(h.sent.length, 0);
    assert.match(h.screen(), /older version/);
  });
}

// The rules the review found no test for.

const HUGE = "it means a great deal more than this line can hold ".repeat(40);

test("an option that was never drawn whole is not sent", (t) => {
  const tick = clock(t);
  const h = open([asking("alpha", { options: [{ label: "Rewrite", description: HUGE }, { label: "Stop", description: null }] })], { cols: 80, rows: 24 });
  h.hit("1");
  h.screen();
  tick();
  h.click("Rewrite");
  assert.equal(h.sent.length, 0);
});

test("a click on an option of a question that has changed since it was drawn sends nothing", (t) => {
  const tick = clock(t);
  const ask = (id: string, question: string) => asking("alpha", { toolCallId: id, question, custom: false });
  const h = open([ask("q1", "Push?")], BIG);
  h.hit("1");
  const { x, y } = h.at("Yes");
  tick();
  h.publishQuietly([ask("q2", "Delete?")]);
  h.clickAt(x, y);
  assert.equal(h.sent.length, 0);
});

test("Answer these sends no marks of a question that is no longer all drawn", (t) => {
  const tick = clock(t);
  const h = open([full("alpha", [part(`${words.slice(0, 200).join(" ")}?`, { multi: true })]), session("bravo")], { cols: 160, rows: 45 });
  h.card("alpha-repo");
  h.hit(KEY.esc, "1", "1", KEY.enter);
  assert.match(h.screen(), /chosen/);
  h.state.cols = 60;
  h.state.rows = 18;
  h.screen();
  h.wheel(5, 12, 100);
  for (let i = 0; i < 20 && !h.screen().includes("Answer these"); i++) h.wheel(5, 12, -1);
  tick();
  h.click("Answer these");
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /Scroll to read the whole question/);
});

test("a review drawn for one session is not sent as another's", (t) => {
  const tick = clock(t);
  const h = open([two("alpha"), two("bravo")], BIG);
  for (const id of ["bravo", "alpha"]) {
    h.card(`${id}-repo`);
    h.screen();
    for (const n of [1, 2]) {
      tick();
      h.type(`${id} ${n}`);
      h.hit(KEY.enter);
    }
  }
  tick();
  h.card("bravo-repo");
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
});

test("a click where a machine has just put another card chooses nothing", (t) => {
  const tick = clock(t);
  const machines = [machine("pc"), machine("laptop")];
  const h = open([on("laptop", "first"), on("laptop", "second")], { machines, cols: 80, rows: 40 });
  const { x, y } = h.at("first-repo");
  h.update([on("laptop", "second")]);
  assert.match(h.lines()[y]!, /second-repo/);
  h.clickAt(x, y);
  assert.doesNotMatch(h.screen(), /second · laptop ⌄/);
  tick();
  h.clickAt(x, y);
  assert.match(h.screen(), /second · laptop ⌄/);
});

test("a text for a new session, reopened in another folder with nobody chosen, is not started there unasked", (t) => {
  const tick = clock(t);
  const drafts = newDrafts();
  const first = open([session("alpha")], { ...BIG, drafts, cwd: "/work/one", herdr: true });
  first.type("start on the docs");
  first.center.dispose();
  const h = open([session("alpha")], { ...BIG, drafts, cwd: "/work/two", herdr: true });
  tick();
  h.hit(KEY.enter);
  assert.equal(h.started.length, 0);
  assert.match(h.screen(), /written for a new session in one; here it would start in two/);
});
