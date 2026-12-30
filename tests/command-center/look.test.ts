// The one-screen look of docs/parity.md "Visual layout of the GPUI screen": what is on screen at which width.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asking, KEY, open, question, session, subagent } from "./harness.ts";

const minutesAgo = (n: number) => Date.now() - n * 60_000;
const waiting = () => [
  asking("a", { question: "Second oldest?", openedAt: minutesAgo(5) }),
  asking("b", { question: "Newest?", openedAt: minutesAgo(1) }),
  asking("c", { question: "Oldest one?", openedAt: minutesAgo(9) }),
];
const at = (lines: string[], text: string | RegExp) => lines.findIndex((l) => (typeof text === "string" ? l.includes(text) : text.test(l)));
/** What stands in the right-hand panel beside the map (starts after the 2-space gutter, no divider). */
const panel = (lines: string[]) => {
  const cols = Math.max(0, ...lines.map((l) => l.length));
  const side = Math.min(64, Math.max(46, Math.floor(cols * 0.32)));
  const start = cols >= 116 ? cols - side + 1 : 0;
  return lines.map((l) => (start > 0 ? l.slice(start) : l)).join("\n");
};

test("wide: the map and the needs-you list are both on screen, numbered, oldest first", () => {
  const h = open(waiting(), { cols: 140 });
  const side = panel(h.lines());
  assert.match(side, /3 sessions need you/);
  assert.match(side, /1 +Oldest one\?[\s\S]*c · c-repo +9 min[\s\S]*2 +Second oldest\?[\s\S]*a · a-repo +5 min[\s\S]*3 +Newest\?/);
  assert.match(h.screen(), /╭─ This computer /);
});

test("wide: a chosen session takes the panel, with the map still there; escape brings the list back", () => {
  const h = open([session("web"), asking("api", {
    question: "Which one?", parts: [{ ...question().parts[0]!, question: "Which one?", context: { happening: "two ways", done: null, risk: null, recommendation: null, ifUnanswered: null } }],
  })], { cols: 140, rows: 50 });
  h.press("1");
  const side = panel(h.lines());
  assert.match(side, /1 of 1 for you/);
  assert.match(side, /WHAT IS HAPPENING[\s\S]*two ways[\s\S]*Yes[\s\S]*No/);
  assert.match(h.screen(), /╭─ This computer /);
  h.press(KEY.esc);
  assert.match(panel(h.lines()), /1 session needs you/);
});

test("the chosen session tells its question, then last said, to-do and subagents", () => {
  const h = open([asking("api")].map((s) => ({
    ...s, messages: [{ from: "agent" as const, to: null, text: "Tests pass.", at: 1 }],
    tasks: { items: [{ id: 1, title: "Read hub", state: "done", note: null }, { id: 2, title: "Gone", state: "dropped", note: null }], done: 1, total: 1, open: 0, current: null },
    subagents: [subagent("scout")],
  })), { cols: 140, rows: 60 });
  h.press("\t", KEY.enter);
  const side = panel(h.lines());
  const order = ["Proceed?", "WHAT IT LAST SAID", "ITS TO-DO", "SUBAGENTS"].map((text) => side.indexOf(text));
  assert.ok(!order.includes(-1), side);
  assert.deepEqual([...order].sort((x, y) => x - y), order);
  assert.doesNotMatch(side, /Gone/);
});

test("wide: the question is in the panel beside the map, and the box answers it", () => {
  const h = open([asking("api")], { cols: 140 });
  h.press("\t", KEY.enter);
  assert.match(panel(h.lines()), /Proceed\?[\s\S]*Yes +\[1\][\s\S]*Or answer above/);
  assert.match(h.screen(), /Answer “api” in your own words/);
  assert.match(h.screen(), /╭─ This computer /);
});

test("narrow: one column, the panel before the map, down to 40x12", () => {
  for (const [cols, rows] of [[100, 36], [80, 24], [40, 12]] as const) {
    const h = open(waiting(), { cols, rows });
    const lines = h.lines();
    assert.ok(at(lines, "3 sessions need you") >= 0 && at(lines, "3 sessions need you") < at(lines, "╭─ This computer "), `${cols}x${rows}\n${lines.join("\n")}`);
    h.press("1");
    assert.match(h.screen(), /1 of 3 for you/, `${cols}x${rows}`);
    assert.match(h.screen(), /Oldest one\?[\s\S]*Yes +\[1\]/, `${cols}x${rows}`);
  }
});

test("the message box is at the top, the totals under it", () => {
  const h = open([...waiting(), session("w"), session("i", { state: "idle", messages: [{ from: "agent", to: null, text: "bye", at: 1 }] })], { cols: 140, rows: 40 });
  const lines = h.lines();
  const box = at(lines, /write its first message/);
  assert.ok(box >= 0 && box < at(lines, "3 need you · 1 working · 1 idle"), lines.join("\n"));
  assert.equal(at(lines, "Last message"), -1);
  assert.match(h.screen(), /5 sessions(?! · \d+ machine)/);
  h.press("\t", KEY.enter);
  h.type("hello");
  assert.ok(at(h.lines(), /❯ hello/) < 4);
});

test("subagents hang from their card with a state word, three at first, those that matter first", () => {
  const done = (id: string) => subagent(id, { state: "completed", running: false });
  const h = open([session("s", { subagents: [done("one"), done("two"), done("three"), subagent("gentle-ai-worker"), subagent("bad", { state: "failed", running: false })] })], { rows: 60 });
  const names = () => h.screen();
  assert.match(names(), /Bad +failed/);
  assert.match(names(), /Worker +working/);
  assert.match(names(), /Three +finished/);
  assert.doesNotMatch(names(), /One|Two/);
  assert.match(names(), /2 more subagents/);
  // The row that shows the rest is reached with the arrows, and Enter presses it.
  h.press(KEY.down, KEY.down, KEY.down, KEY.down, KEY.enter);
  assert.match(names(), /Two +finished[\s\S]*One +finished[\s\S]*Show fewer/);
});

test("subagents that share a name are numbered", () => {
  const h = open([session("s", { subagents: [subagent("x", { name: "worker" }), subagent("y", { name: "worker" })] })]);
  assert.match(h.screen(), /Worker 2[\s\S]*Worker 1/);
});

test("a chosen subagent has its own panel", () => {
  const h = open([session("s", { subagents: [subagent("scout", { step: "reading the hub" })] })], { cols: 140 });
  h.press(KEY.down, KEY.down, KEY.enter);
  const side = panel(h.lines());
  assert.match(side, /Scout[\s\S]*working[\s\S]*reading the hub[\s\S]*only listens to “s”/);
});

test("a card says who the session last wrote to or heard from, and choosing one does not change what another card says", () => {
  const to = (from: string, target: string, text: string, when: number) => ({ from: { sessionId: from, label: null }, to: { sessionId: target, label: null }, text, at: when });
  const fleet = [
    session("api", { messages: [to("web", "api", "rows moved", 2)] }),
    session("web", { messages: [to("doc", "web", "newer words", 3)] }),
    session("doc"),
  ];
  // One column: the only layout where GPUI writes it on the card.
  const h = open(fleet, { cols: 60, rows: 60 });
  assert.match(h.screen(), /← web: rows moved/);
  assert.match(h.screen(), /← doc: newer words/);
  assert.doesNotMatch(h.screen().replace(/Last message.*/, ""), /→ api: rows moved/);
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /← doc: newer words/);
  assert.doesNotMatch(h.screen().replace(/Last message.*/, ""), /→ api: rows moved/);
});

test("an answered question opens the next waiting session in the panel, with nothing chosen in it", async () => {
  const h = open(waiting(), { cols: 140 });
  h.press("1", "1");
  h.screen();
  h.press(KEY.enter);
  await h.settle({ status: "accepted", result: null } as never);
  assert.match(panel(h.lines()), /for you/);
  assert.doesNotMatch(h.screen(), /› /);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 1);
});

test("the panel shows the start of a long context, and all of it on demand", () => {
  const happening = `${"word ".repeat(30)}theend`;
  const h = open([asking("a", { parts: [{ ...question().parts[0]!, context: { happening, done: null, risk: null, recommendation: null, ifUnanswered: null } }] })], { cols: 140, rows: 40 });
  h.press("\t", KEY.enter);
  assert.doesNotMatch(panel(h.lines()), /theend/);
  h.click("Show more");
  assert.match(panel(h.lines()), /theend/);
});

test("40x12: the chosen card's state is on screen, not only its top edge", () => {
  const h = open(waiting(), { cols: 40, rows: 12 });
  assert.match(h.screen(), /sessions need you/);
  // With the keyboard on the map, the card it is at is whole on screen.
  h.press("\t");
  assert.match(h.screen(), /┃ .*■ needs you/);
});

test("an open answer keeps the question unelided and brings the chosen row into view", () => {
  const long = (label: string) => ({ label, description: "word ".repeat(60).trim() });
  const asked = `STARTS here. ${"and on ".repeat(120)}ENDS?`;
  for (const [cols, rows] of [[40, 12], [80, 24], [116, 12], [140, 20]] as const) {
    const h = open([asking("a", { question: asked, header: "Head", options: [long("Apply"), long("Keep")] })], { cols, rows });
    h.press("\t", KEY.enter, "2");
    const screen = h.screen();
    assert.match(screen, /Keep +\[2\]/, `${cols}x${rows}\n${screen}`);
    assert.doesNotMatch(screen, /…/, `${cols}x${rows}`);
  }
});
