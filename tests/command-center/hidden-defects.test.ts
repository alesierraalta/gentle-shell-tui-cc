// Defects a green suite did not see. Each test quotes the promise it pins; ids refer to docs/testing/test-plan.md.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asking, KEY, open, session, subagent } from "./harness.ts";

const selectedLine = (lines: string[]) => lines.find((line) => /▸◐|┏━/.test(line)) ?? "";

test("CC-1 subagents that repeat an id never trap the selection (corrupt files never crash the UI)", () => {
  const h = open([session("s", { subagents: [subagent("x"), subagent("y"), subagent("x")] }), session("t")], { cols: 60 });
  // Pi draws before it can take a key, and the first draw sets the width of the map.
  h.screen();
  h.press(KEY.down, KEY.down, KEY.down, KEY.down, KEY.down);
  assert.match(selectedLine(h.lines()), /┏━ t /);
  // Reached only once moving works: before that, a page key looped forever.
  h.press(KEY.pageUp, KEY.pageDown);
  assert.ok(selectedLine(h.lines()));
});

test("CC-2 at 40x12 the row being chosen stays on screen after a refusal (needs at least 40 columns by 12 rows)", async () => {
  const options = ["One", "Two", "Three"].map((label) => ({ label, description: null }));
  const h = open([asking("a", { question: "Which of these three databases should the test suite use from now on?", options })], { cols: 40, rows: 12 });
  h.press("\t", KEY.enter, KEY.down, KEY.down, KEY.down);
  h.type("typed text");
  h.screen();
  h.press(KEY.enter);
  await h.settle({ status: "rejected", code: "busy", message: "The session is busy with something else and cannot take this answer until it ends its turn" });
  assert.match(h.screen(), /❯ typed text/);
});

test("CC-3 the draft of an ended session is offered to the next one even if that one was opened before (a refusal loses nothing)", () => {
  const h = open([session("a"), session("b")]);
  h.press("\t", KEY.enter);
  h.type("precious");
  h.press(KEY.esc, KEY.right, KEY.enter, KEY.esc);
  h.update([session("b")]);
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /precious/);
});

test("CC-4 two long options can be told apart in the detail (the question and its options)", () => {
  const options = ["staging", "production"].map((where) => ({ label: `Delete the rows of the old table in ${where}`, description: null }));
  const h = open([asking("a", { options })], { cols: 40, rows: 40 });
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /staging/);
  assert.match(h.screen(), /production/);
});

test("CC-4b the option about to be sent is readable in full (the question and its options)", () => {
  const options = ["staging", "production"].map((where) => ({ label: `Delete the rows of the old table in ${where}`, description: null }));
  const h = open([asking("a", { options })], { cols: 40, rows: 24 });
  h.press("\t", KEY.enter, KEY.down);
  assert.match(h.screen(), /production/);
});

test("CC-5 the help shows every key it lists, whole, at the narrowest size (press ? inside for this list)", () => {
  const h = open([session("a")], { cols: 40, rows: 60 });
  h.press("\x1bh");
  for (const key of ["up down left right", "pageUp pageDown"]) assert.ok(h.screen().includes(key), key);
});

test("CC-6 when the selected session ends, the one that took its place is selected", () => {
  const h = open([session("c")], { cols: 60 });
  h.press("\t");
  h.update([session("a"), session("b"), session("c")]);
  h.update([session("a"), session("b")]);
  assert.match(selectedLine(h.lines()), /┏━ a /);
});

test("at 40 columns there is no bottom key bar; help and close remain in alt+h help", () => {
  const h = open([asking("a")], { cols: 40 });
  assert.doesNotMatch(h.screen(), /alt\+h help/);
  h.press("\x1bh");
  assert.match(h.screen(), /Keys/);
});
