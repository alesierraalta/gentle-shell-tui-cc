// Parity rows C22, C23, C33, C35, C36, C43 and C44: the mouse, longer messages and what a message can turn into.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asking, KEY, open, session, subagent, busy } from "./harness.ts";

const HOME = "\x1b[H";
const END = "\x1b[F";
const NEWLINE = "\x1b[13;2u";
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const accepted = { status: "accepted" as const, data: {} };


test("C23: a click on a card, a subagent and the line past the first three", () => {
  const agents = ["one", "two", "three", "four"].map((id) => subagent(id, { running: false, state: "completed" }));
  const h = open([session("api"), session("web", { subagents: agents })], { cols: 160, rows: 45 });
  h.click("1 more subagent");
  assert.match(h.screen(), /Show fewer/);
  h.click("Four");
  assert.match(h.screen(), /Tell “web” something about this subagent/);
  assert.match(h.screen(), /web · Four ⌄/);
  h.press(KEY.esc);
  h.card("web-repo");
  assert.match(h.screen(), /web ⌄/);
});

test("C23: a click on the fold line unfolds it, and a second click there folds it", () => {
  const idle = Array.from({ length: 15 }, (_, i) => session(`s${String(i).padStart(2, "0")}`, { state: "idle" }));
  const h = open(idle, { cols: 160, rows: 80 });
  h.click("3 idle");
  assert.match(h.screen(), /3 idle  Fold/);
  h.click("3 idle");
  assert.match(h.screen(), /3 idle  Show/);
});

test("C23: a click on an option answers it once, however often it is clicked again", () => {
  const h = open([asking("api")], { cols: 140, rows: 40 });
  h.click("■ needs you");
  const { x, y } = h.at("stop here");
  h.clickAt(x, y);
  h.screen();
  h.clickAt(x, y);
  h.clickAt(x, y, 2);
  h.screen();
  h.clickAt(x, y);
  assert.deepEqual(h.sent.map((s) => s.request), [{ kind: "answer_question", toolCallId: "call-1", option: 1 }]);
});


test("C23: a second click where the question was opened sends nothing", () => {
  const h = open([asking("api")], { cols: 100, rows: 40 });
  const { x, y } = h.at("■ needs you");
  h.clickAt(x, y);
  h.clickAt(x, y, 2);
  h.screen();
  h.clickAt(x, y);
  assert.equal(h.sent.length, 0);
});


test("C23: a click never confirms a close where the previous click was", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = open([busy("api")]);
  h.press("\t", KEY.enter);
  const { x, y } = h.at("Close session");
  h.clickAt(x, y);
  await h.tick();
  assert.match(h.screen(), /Close “api”\?/);
  h.clickAt(x, y);
  h.clickAt(x, y, 2);
  h.click("api-repo");
  assert.match(h.screen(), /Close “api”\?/);
  assert.doesNotMatch(h.screen(), /Closed “api”/);
  t.mock.timers.tick(1000);
  h.click("y Close session");
  await h.tick();
  assert.match(h.screen(), /Closed “api”/);
});


test("C23: a click on a frame the fleet has since replaced does nothing", async () => {
  const h = open([busy("api")]);
  h.press("\t", KEY.enter);
  const { x, y } = h.at("Close session");
  h.update([busy("api", { activityLabel: "Reading" })]);
  h.clickAt(x, y);
  await h.tick();
  assert.doesNotMatch(h.screen(), /Close “api”\?/);
});


test("C23: the wheel scrolls the map and leaves the selection where it is", () => {
  const many = Array.from({ length: 12 }, (_, i) => session(`s${String(i).padStart(2, "0")}`));
  const h = open(many, { cols: 80, rows: 24 });
  const before = h.screen();
  h.wheel(10, 12, 6);
  assert.notEqual(h.screen(), before);
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /Write to “s00”/);
});

test("C33: a pasted message keeps its lines and is sent with them", () => {
  const h = open([session("api")]);
  h.press("\t", KEY.enter);
  h.press(paste("first\nsecond"));
  h.press(NEWLINE);
  h.type("third");
  assert.match(h.screen(), /first[^\n]*\n[^\n]*second[^\n]*\n[^\n]*third/);
  h.press(KEY.enter);
  assert.deepEqual(h.sent[0]!.request, { kind: "send_prompt", text: "first\nsecond\nthird" });
});

test("C23: in a narrow detail view the wheel scrolls the page, also over the map", () => {
  const h = open([session("api", { said: { text: "one\n\ntwo\n\nthree\n\nfour\n\nfive", at: 1 } }), session("web")], { cols: 80, rows: 24 });
  h.press("\t", KEY.enter);
  const before = h.screen();
  h.wheel(10, 14, 8);
  assert.notEqual(h.screen(), before);
});

test("C33: a paste long enough to show as a marker requires scrolling to see whole before sending", () => {
  const h = open([session("api")]);
  const text = Array.from({ length: 30 }, (_, i) => `row ${i}`).join("\n");
  h.press("\t", KEY.enter, paste(text));
  assert.match(h.screen(), /row 29/);
  assert.match(h.screen(), /more above/);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
  // Scroll up through the pasted text until all rows have been drawn.
  for (let i = 0; i < 12; i++) { h.press(KEY.pageUp); h.screen(); }
  h.press(KEY.enter);
  assert.deepEqual(h.sent[0]!.request, { kind: "send_prompt", text });
});

test("C33: the message box grows to six lines and no more, at any width", () => {
  for (const [cols, rows] of [[40, 12], [80, 40], [200, 50]] as const) {
    const h = open([session("api")], { cols, rows });
    h.press("\t", KEY.enter);
    h.press(paste(Array.from({ length: 9 }, (_, i) => `line${i}`).join("\n")));
    const lines = h.lines();
    assert.equal(lines.length, rows);
    const body = lines.filter((line) => (/line\d/.test(line) || /more above/.test(line)) && !line.includes("Last message"));
    assert.equal(body.length, rows < 24 ? Math.floor(rows / 4) : 6, `${cols}x${rows}`);
    assert.match(lines.filter((line) => /line\d/.test(line)).at(-1)!, /line8/);
    assert.doesNotMatch(h.screen(), /enter send/);
  }
});

test("C33: newlines pasted into an answer become spaces", () => {
  const h = open([asking("api")]);
  h.press("\t", KEY.enter);
  h.press(paste("not\nyet"));
  h.screen();
  h.press(KEY.enter);
  assert.deepEqual(h.sent[0]!.request, { kind: "answer_question", toolCallId: "call-1", text: "not yet" });
});

test("C35: after a message, a session that still asks says so and can be answered", async () => {
  // Its question takes only its options, so what is written is a message.
  const h = open([asking("api", { custom: false })], { cols: 120, rows: 40 });
  h.press("\t", KEY.enter);
  h.type("hello");
  h.press(KEY.enter);
  await h.settle(accepted);
  assert.match(h.screen().replace(/\s+/g, " "), /Its question still waits for your answer\./);
  assert.match(h.screen(), /No +\[2\]/);
  assert.equal(h.sent.length, 1);
});


test("C36: what was typed for a question that is gone can be sent as a message after explicitly choosing it", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const h = open([asking("api")]);
  h.press("\t", KEY.enter);
  h.type("use postgres");
  h.update([session("api")]);
  assert.match(h.screen().replace(/\s+/g, " "), /no longer waiting for an answer/);
  assert.match(h.screen(), /Send it as a message/);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
  h.click("Send it as a message");
  t.mock.timers.tick(1000);
  h.screen();
  h.press(KEY.enter);
  assert.deepEqual(h.sent[0]!.request, { kind: "send_prompt", text: "use postgres" });
});


test("C36: a changed question is seen before the text can answer it", () => {
  const h = open([asking("api")]);
  h.press("\t", KEY.enter);
  h.type("use postgres");
  h.update([asking("api", { toolCallId: "call-2", question: "Which port?" })]);
  assert.match(h.screen().replace(/\s+/g, " "), /asks something else now/);
  // mod.rs:1262-1263: the question read stays; the one asked since waits to be gone to.
  assert.doesNotMatch(h.screen(), /Which port\?/);
  assert.match(h.screen(), /See what it asks now/);
  h.press(KEY.enter);
  assert.match(h.screen(), /❯ use postgres/);
  assert.equal(h.sent.length, 0);
});


test("C43: a message that failed while another was being written can be put back", async () => {
  const h = open([session("api"), session("web")]);
  h.press("\t", KEY.enter);
  h.type("deploy it");
  h.press(KEY.enter, KEY.esc, KEY.right, KEY.enter);
  h.type("other");
  await h.settle({ status: "rejected", code: "busy", message: "Busy" });
  assert.match(h.screen(), /api: .*Busy.*\n“deploy it” +Put it back/);
  h.press(KEY.esc, "\x1bi");
  assert.match(h.screen(), /❯ deploy it/);
  assert.match(h.screen(), /api ⌄/);
  assert.doesNotMatch(h.screen(), /“deploy it” +Put it back/);
  // What was in the box took its place in the list.
  assert.match(h.screen(), /Not sent to a new session in here: “other”/);
  assert.equal(h.sent.length, 1);
});


test("C44: Home and End go to the first and last of the map", () => {
  const h = open([session("a1"), session("b2"), session("c3")], { cols: 80, rows: 40 });
  h.press(END, KEY.enter);
  assert.match(h.screen(), /c3 ⌄/);
  h.press(KEY.esc, HOME, KEY.enter);
  assert.match(h.screen(), /a1 ⌄/);
});

test("C44: Right unfolds the folded line and Left folds it", () => {
  const idle = Array.from({ length: 15 }, (_, i) => session(`s${String(i).padStart(2, "0")}`, { state: "idle" }));
  const h = open(idle, { cols: 80, rows: 80 });
  h.press(END, KEY.left);
  assert.match(h.screen(), /3 idle  Show/);
  h.press(KEY.right);
  assert.match(h.screen(), /3 idle  Fold/);
  h.press(KEY.right);
  assert.match(h.screen(), /3 idle  Fold/);
  h.press(KEY.left);
  assert.match(h.screen(), /3 idle  Show/);
});
