// Findings of the independent verification of ded3262. Each test quotes the promise it pins.
import assert from "node:assert/strict";
import { test } from "node:test";
import { newDrafts } from "../../src/command-center/view.ts";
import { asking, KEY, open, session } from "./harness.ts";

const long = (label: string, words: number) => ({ label, description: "word ".repeat(words).trim() });

test("F1 what is asked stays on screen while it is answered, whatever the header and the options take", () => {
  for (const [cols, rows] of [[40, 12], [40, 20], [60, 15], [80, 13], [100, 12]] as const) {
    const h = open([asking("s", { header: "Deploy", question: "DESTROY which?", options: [long("Apply", 100), long("Keep", 100)] })], { cols, rows });
    h.press("\t", KEY.enter, "1");
    for (const row of [0, 1, 2]) {
      assert.match(h.screen(), /DESTROY which\?/, `${cols}x${rows}, row ${row}`);
      h.press(KEY.down);
    }
  }
});

test("F1b a replaced question is on screen before an answer to it can be sent", () => {
  const options = [long("Apply", 20), long("Skip", 20)];
  const h = open([asking("s", { header: "Deploy", question: "Which one?", options })], { cols: 40, rows: 12 });
  h.press("\t", KEY.enter, "1");
  h.update([asking("s", { header: "Deploy", question: "DESTROY which?", options })]);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /DESTROY which\?/);
});

test("F2 reopening on a replaced question chooses nothing for the user and says it changed", () => {
  const h = open([asking("s", { question: "Which name?" })]);
  h.press("\t", KEY.enter);
  h.type("yes, ship it");
  h.press(KEY.esc);
  h.update([asking("s", { toolCallId: "call-2", question: "Delete production?", options: [{ label: "Delete", description: null }] })]);
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /asks something else\s+now/);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
});

test("F3 enter shows the new question even with nothing typed, as the hint says", () => {
  const h = open([asking("s", { question: "Old one?", options: [] })]);
  h.press("\t", KEY.enter);
  h.update([asking("s", { question: "New one?", options: [] })]);
  assert.match(h.screen(), /New one\?/);
  h.press(KEY.enter);
  assert.doesNotMatch(h.screen(), /Old one\?/);
  assert.equal(h.sent.length, 0);
});

test("F5 the card after the ended one is selected even when others appear at the same time", () => {
  const h = open([session("m"), session("n"), session("o")], { cols: 60 });
  h.press(KEY.right);
  assert.match(h.screen(), /┏━ n /);
  h.update([session("a"), session("b"), session("m"), session("o")]);
  assert.match(h.screen(), /┏━ o /);
});

test("F7 a refusal says nothing was sent however long the session's name is", () => {
  const h = open([session("a", { name: "name ".repeat(100).trim() })], { cols: 40 });
  h.press("\t", KEY.enter, "x");
  h.publishQuietly([]);
  h.press(KEY.enter);
  assert.match(h.screen().replace(/\s+/g, " "), /Nothing was sent/);
});

test("F1c the words of a question are on screen whatever blank lines surround them", () => {
  for (const [cols, rows] of [[40, 12], [80, 13], [200, 50]] as const) {
    const h = open([asking("s", { question: "\n\nDELETE the production database?\n\n" })], { cols, rows });
    h.press("\t", KEY.enter);
    assert.match(h.screen(), /DELETE the production/, `${cols}x${rows}`);
  }
});

test("F1d a question shows whole where it fits, and stays scrollable where it does not", () => {
  const story = Array.from({ length: 6 }, (_, i) => `Line ${i} of the story.`);
  const ask = [...story, "DELETE the database?"].join("\n\n");
  const roomy = open([asking("s", { question: ask })], { cols: 80, rows: 30 });
  roomy.press("\t", KEY.enter);
  const box = roomy.screen();
  for (const line of [...story, "DELETE the database?"]) assert.ok(box.includes(line), line);
  const small = open([asking("s", { question: ask })], { cols: 40, rows: 12 });
  small.press("\t", KEY.enter);
  assert.match(small.screen(), /Line 0 of the story\./);
  assert.doesNotMatch(small.screen(), /story\.…/);
});

test("F7b nothing sent is said however long the name is, also when an answer is no longer possible", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const name = "name ".repeat(100).trim();
  const answer = open([asking("a", {})].map((s) => ({ ...s, name })), { cols: 40, rows: 12 });
  answer.press("\t", KEY.enter, "1");
  answer.publishQuietly(answer.state.sessions.map((s) => ({ ...s, capabilities: { ...s.capabilities, answerQuestion: false } })));
  answer.press(KEY.enter);
  assert.match(answer.screen().replace(/\s+/g, " "), /Nothing was sent/);
});

test("F8 a message closed on its way does not claim it waited: it says it may still run", async () => {
  const drafts = newDrafts();
  const h = open([session("a")], { drafts });
  h.press("\t", KEY.enter);
  h.type("x");
  h.press(KEY.enter);
  h.center.dispose();
  await h.settle({ status: "timeout", retracted: false });
  const again = open([session("a")], { drafts });
  const screen = again.screen().replace(/\s+/g, " ");
  assert.doesNotMatch(screen, /in time/);
  assert.match(screen, /May have arrived at a: “x”/);
  assert.doesNotMatch(screen, /Not sent/);
});

test("N1 lines that only look empty never take the place of the question", () => {
  for (const blank of ["\u200b", "\u2800", "\u3000", "\u2060\u00ad", "\u3164"]) {
    const h = open([asking("s", { question: [blank, blank, "DELETE the database?", blank, blank].join("\n"), options: [long("Apply", 20), long("Skip", 0)] })], { cols: 40, rows: 12 });
    h.press("\t", KEY.enter);
    assert.match(h.screen(), /DELETE the database\?/, JSON.stringify(blank));
  }
});

test("N2 a question with nothing to read cannot be answered from here", () => {
  for (const question of ["", " \n\n ", "\u200b", "\u2800\n\u3164"]) {
    const h = open([asking("s", { question })]);
    h.press("\t", KEY.enter);
    assert.match(h.screen(), /Only its own tab can take this answer\./);
    h.press("\t", KEY.enter);
    assert.equal(h.sent.length, 0, JSON.stringify(question));
    // What is written is a message to it, never an answer.
    h.type("yes");
    h.press(KEY.enter);
    assert.deepEqual(h.sent.map((s) => s.request.kind), ["send_prompt"], JSON.stringify(question));
  }
});

test("N3 a cut question keeps its full text unelided so it can be scrolled before answering", () => {
  const h = open([asking("s", { question: `Delete ${"a".repeat(30)} the\nfiles\nin production now ${"b".repeat(21)} ?`, options: [{ label: "Apply", description: "word ".repeat(40).trim() }] })], { cols: 40, rows: 12 });
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /Delete/);
  assert.doesNotMatch(h.screen().replace(/.*Start typing.*/, ""), /…/);
});
