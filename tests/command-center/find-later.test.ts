// Rows C7, C9, C10, C11 and C15 of docs/parity.md: search, subagent messages, "Later", number keys, wait time.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { newDrafts } from "../../src/command-center/view.ts";
import { asking, KEY, open, session, subagent } from "./harness.ts";

const minutesAgo = (n: number) => Date.now() - n * 60_000;
const fleet = () => [
  session("alpha", { name: "Migración", project: { cwd: "/work/billing", branch: null, dirty: null } }),
  asking("beta", { question: "Deploy to staging?" }),
  session("gamma", { subagents: [subagent("scout")], capabilities: { sendMessage: true, answerQuestion: false, cancelSubagent: true, abortTurn: true } }),
];
/** Three waiting sessions, the oldest question first: c, a, b. */
const waiting = () => [asking("a", { openedAt: minutesAgo(5), toolCallId: "ca" }), asking("b", { openedAt: minutesAgo(1), toolCallId: "cb" }), asking("c", { openedAt: minutesAgo(9), toolCallId: "cc" })];
/** The number on the corner of a session's card. */
const badge = (screen: string, name: string) => screen.match(new RegExp(`[╭┏][─━] ${name} [─━]*\\s\\((\\d)\\)`))?.[1];
const numbers = (screen: string) => ["a", "b", "c"].map((name) => badge(screen, name)).join("");
/** The map alone: the list of those that wait is not narrowed by a search, as in GPUI. */
const map = (screen: string) => screen.slice(screen.indexOf("╭─ This computer "));

test("C7 / finds by name whatever its case and accents", () => {
  const h = open(fleet());
  h.press("\t", "/");
  h.type("MIGRACION");
  assert.match(map(h.screen()), /Migración/);
  assert.doesNotMatch(map(h.screen()), /beta|gamma/);
});

test("C7 the search looks at project, question and subagent too", () => {
  for (const [query, found, hidden] of [["billing", "Migración", /gamma/], ["staging", "beta", /gamma/], ["scout", "gamma", /beta/]] as const) {
    const h = open(fleet());
    h.press("\t", "/");
    h.type(query);
    assert.ok(h.screen().includes(found), query);
    assert.doesNotMatch(map(h.screen()), hidden, query);
  }
});

test("C7 nothing found says so, and escape brings every session back", () => {
  const h = open(fleet());
  h.press("\t", "/");
  h.type("zzz");
  assert.match(h.screen(), /Nothing matches “zzz”/);
  h.press(KEY.esc);
  assert.match(h.screen(), /Migración/);
  assert.equal(h.state.closed, 0);
});

test("C7 keys typed in the search act on nothing, and enter chooses what was found by its subagent", () => {
  const h = open(fleet());
  h.press("\t", "/");
  h.type("scout");
  assert.equal(h.sent.length, 0);
  h.press(KEY.enter, KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /Subagent of/);
  assert.doesNotMatch(map(h.screen()), /beta/);
});

test("C7 a kept search is cleared by escape before the screen closes", () => {
  for (const key of [KEY.esc]) {
    const h = open(fleet());
    h.press("\t", "/");
    h.type("staging");
    h.press(KEY.enter);
    assert.match(h.screen(), /⌕ staging/);
    h.press(key);
    assert.equal(h.state.closed, 0);
    assert.match(h.screen(), /Migración/);
    h.press(key);
    assert.equal(h.state.closed, 0, "the session the search chose is left first");
    h.press(key);
    assert.equal(h.state.closed, 1);
  }
});

test("C9 a message written about a chosen subagent names it, to the reader and to the session", () => {
  const h = open([session("gamma", { subagents: [subagent("scout")] })]);
  h.press(KEY.down, KEY.down, KEY.enter);
  assert.match(h.screen(), /Tell “gamma” something about this subagent/);
  h.type("hurry");
  assert.match(h.screen(), /gamma · Scout ⌄/);
  h.press(KEY.enter);
  assert.deepEqual(h.sent[0]!.request, { kind: "send_prompt", text: "About your subagent scout: hurry" });
});

test("C9 a text moved from a subagent to its session no longer names the subagent", () => {
  const h = open([session("gamma", { subagents: [subagent("scout")] })]);
  h.press(KEY.down, KEY.enter);
  h.type("about it");
  // With text written the arrows edit it; Tab gives them to the map.
  h.press(KEY.esc, "\t", KEY.up, KEY.enter);
  assert.match(h.screen(), /❯ about it/);
  assert.doesNotMatch(h.screen(), /· Scout ⌄/);
  h.type("!");
  h.press(KEY.enter);
  assert.deepEqual(h.sent[0]!.request, { kind: "send_prompt", text: "about it!" });
});

test("C10 l puts the question at the end of the queue and sends nothing", () => {
  const h = open(waiting(), { cols: 120 });
  assert.equal(numbers(h.screen()), "231");
  h.press("1", "\x1br");
  assert.equal(numbers(h.screen()), "123");
  assert.match(h.screen(), /“c” waits for later\./);
  assert.equal(h.sent.length, 0);
});

test("C10 u gives the question its place back", () => {
  const h = open(waiting(), { cols: 120 });
  h.press("1", "\x1br", "\x1bj");
  assert.equal(numbers(h.screen()), "231");
});

test("C10 a new question takes its session out of the put off ones, and closing the screen does not", () => {
  const drafts = newDrafts();
  const first = waiting();
  const h = open(first, { cols: 120, drafts });
  h.press("1", "\x1br");
  assert.equal(numbers(open(first, { cols: 120, drafts }).screen()), "123");
  h.update([first[0]!, first[1]!, asking("c", { openedAt: minutesAgo(9), toolCallId: "new" })]);
  assert.equal(numbers(h.screen()), "231");
});

test("C10 the session after an accepted answer is the next in the queue, put off ones last", async () => {
  const h = open(waiting(), { cols: 120 });
  h.press("2", "\x1br", "1", "1");
  h.screen();
  h.press(KEY.enter);
  assert.equal(h.sent[0]!.target.id, "c");
  await h.settle({ status: "accepted", data: {} });
  assert.match(h.screen(), /b ⌄/);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 1);
});

test("C11 a number on the map opens that waiting session, oldest question first", () => {
  const h = open(waiting());
  h.press("2");
  assert.match(h.screen(), /\ba ⌄/);
  assert.equal(h.sent.length, 0);
  h.press(KEY.esc, "7");
  assert.match(h.screen(), /New session in here ⌄/);
});

test("C11 a number in an open session only focuses that option; enter then sends it", () => {
  const h = open(waiting());
  h.press("1", "2", "2");
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /› No +\[2\]/);
  h.press(KEY.enter);
  assert.deepEqual(h.sent[0]!.request, { kind: "answer_question", toolCallId: "cc", option: 1 });
});

test("C11 numbers move between options in the answer box, and are text in the typed answer", () => {
  const h = open(waiting());
  h.press("1", "2");
  assert.match(h.screen(), /› No +\[2\]/);
  h.press("1");
  assert.match(h.screen(), /› Yes +\[1\]/);
  // Back in the box, digits are text. Tab now goes on to the panel's controls, so the box is clicked.
  h.click("Answer “");
  h.type("12");
  h.screen();
  h.press(KEY.enter);
  assert.deepEqual(h.sent[0]!.request, { kind: "answer_question", toolCallId: "cc", text: "12" });
});

test("C11 a number chooses nothing in a question that changed under a kept answer", () => {
  const h = open([asking("a")]);
  h.press("1", "1", KEY.esc);
  h.update([asking("a", { question: "Drop it all?" })]);
  h.press("1", KEY.enter);
  assert.match(h.screen(), /Drop it all\?/);
  assert.doesNotMatch(h.screen(), /› /);
  assert.equal(h.sent.length, 0);
});

test("C11 a number reaches a session the search hides", () => {
  const h = open(waiting());
  h.press("\t", "/");
  h.type("a-repo");
  h.press(KEY.down, "1");
  assert.match(h.screen(), /\bc ⌄/);
});

test("C15 the card and the detail tell how long a question has waited", () => {
  for (const [minutes, words] of [[5, "5 min"], [125, "2 h"], [3000, "2 d"]] as const) {
    const h = open([asking("a", { openedAt: minutesAgo(minutes) })]);
    assert.ok(h.screen().includes(`a-repo · ■ needs you ${words}`), words);
    h.press("1");
    assert.match(h.screen(), new RegExp(`1 of 1 for you · ${words}`), words);
  }
  assert.match(open([asking("a", { openedAt: Date.now() - 20_000 })]).screen(), /a-repo · ■ needs you +[│┃]/);
});

test("C15 the wait moves on while nothing else changes", () => {
  mock.timers.enable({ apis: ["Date"], now: 10_000_000 });
  try {
    const sessions = [asking("a", { openedAt: 10_000_000 - 60_000 })];
    const h = open(sessions);
    assert.match(h.screen(), /needs you 1 min/);
    mock.timers.tick(60_000);
    h.update(sessions);
    assert.match(h.screen(), /needs you 2 min/);
  } finally { mock.timers.reset(); }
});

test("the help lists the new keys, and every line fits from 40 to 200 columns", () => {
  const h = open(fleet(), { rows: 60 });
  h.press("\x1bh");
  for (const words of [/\/ +with the keyboard on the map: find a session/, /1-9 +with nothing written/, /alt\+r +later/, /alt\+j +undo/]) assert.match(h.screen(), words);
  for (const cols of [40, 80, 200]) {
    const s = open([...waiting(), ...fleet()], { cols });
    const fits = () => assert.ok(s.center.render(cols).every((line) => visibleWidth(line) <= cols), String(cols));
    s.press("\t", "/"); s.type("a very long search that matches nothing at all anywhere"); fits();
    s.press(KEY.esc, "1", "\t", KEY.enter); fits();
    s.press(KEY.esc, KEY.esc, "\x1br"); fits();
  }
});

test("C11 a number does not move the choice of an answer on its way", () => {
  const h = open(waiting());
  h.press("1", "1");
  h.screen();
  h.press(KEY.enter);
  h.screen();
  h.press("2", KEY.enter);
  assert.equal(h.sent.length, 1);
});

test("C9 a text about a subagent that finished is not sent until the user chooses its session", () => {
  const h = open([session("gamma", { subagents: [subagent("scout")] })]);
  h.press(KEY.down, KEY.enter);
  h.type("hurry");
  h.press(KEY.esc);
  h.update([session("gamma")]);
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /❯ hurry/);
  assert.doesNotMatch(h.screen(), /· Scout ⌄/);
  assert.equal(h.sent.length, 0);
});

test("C7 n during a search says it looked only at what was found", () => {
  const h = open(fleet());
  h.press("\t", "/");
  h.type("gamma");
  h.press(KEY.enter, "\x1be");
  assert.match(h.screen(), /No session the search finds needs you/);
});
