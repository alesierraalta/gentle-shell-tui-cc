// T28: a reviewed answer is sent only once drawn whole; new sessions, subagents, narrow layout, totals and fills.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ExchangeView, QuestionPart } from "../../src/protocol/index.ts";
import { machine, on } from "./fleet-fixtures.ts";
import { carriedOver, newDrafts } from "../../src/command-center/view.ts";
import { asking, KEY, open, session, subagent } from "./harness.ts";

type UI = ReturnType<typeof open>;

const part = (question: string): QuestionPart =>
  ({ question, header: null, options: [{ label: "Red", description: null }, { label: "Blue", description: null }], multi: false, custom: true });
const full = () => {
  const parts = [part("First colour?"), part("Second colour?"), part("Third colour?")];
  const s = asking("a", { parts, question: parts[0]!.question, options: parts[0]!.options, answerable: false, full: true });
  return { ...s, answersDir: "/answers", capabilities: { ...s.capabilities, answerQuestion: false, answerFull: true } };
};
const answer = (n: number) => `answer${n} ${"because of the reasons ".repeat(5)}end${n}`;

/** At a review too long for the screen, every part answered in long words. */
function review(): UI {
  const h = open([full()], { cols: 60, rows: 18 });
  h.hit("\t", KEY.enter);
  for (const n of [1, 2, 3]) {
    h.type(answer(n));
    h.hit(KEY.enter);
  }
  assert.match(h.screen(), /Review answers/);
  assert.doesNotMatch(h.screen(), /end3/);
  return h;
}

/** Pages down until the review's own send row is drawn. */
/** And the settle time before what was just drawn whole is taken. */
function read(h: UI, t: TestContext): void {
  for (let i = 0; i < 20 && !h.screen().includes("Send answers ⏎"); i++) h.hit(KEY.pageDown);
  assert.match(h.screen(), /Send answers ⏎/);
  t.mock.timers.tick(1000);
}

const enter = (h: UI) => h.hit(KEY.enter);
/** The box's own button, beside who the text is for. */
const button = (h: UI) => {
  const rows = h.lines();
  const y = rows.findIndex((line) => /a ⌄.*Answer/.test(line));
  h.clickAt(rows[y]!.lastIndexOf("Answer"), y);
  h.screen();
};

for (const [name, send] of [["Enter with an empty box", enter], ["the message box's Answer button", button]] as const) {
  test(`${name} sends a long review only once all of it was drawn, and once`, (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
    const h = review();
    send(h);
    assert.equal(h.sent.length, 0);
    assert.match(h.screen(), /Scroll to read/);
    read(h, t);
    send(h);
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0]!.request.kind, "answer_questions");
    send(h);
    assert.equal(h.sent.length, 1);
  });
}

test("the panel's Send answers row refuses a review whose middle was never drawn, and sends once it was", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = review();
  h.wheel(5, 10, 100);
  while (!h.screen().includes("Send answers ⏎")) h.wheel(5, 10, -1);
  h.click("Send answers ⏎");
  h.screen();
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /Scroll to read/);
  h.wheel(5, 10, -100);
  h.screen();
  read(h, t);
  h.click("Send answers ⏎");
  assert.equal(h.sent.length, 1);
  h.screen();
  assert.equal(h.sent.length, 1);
});

test("a changed answer must be read again before the review is sent", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = review();
  read(h, t);
  h.click("Change 3");
  h.type(`${answer(3)} and more`);
  h.hit(KEY.enter);
  assert.match(h.screen(), /Review answers/);
  enter(h);
  assert.equal(h.sent.length, 0);
});

test("after options picked by number, Page Down reads on through the review", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const long = (n: number) => part(`Question ${n}: ${"which of these shall it be, given all that was said ".repeat(3)}?`);
  const parts = [long(1), long(2)];
  const s = asking("a", { parts, question: parts[0]!.question, options: parts[0]!.options, answerable: false, full: true });
  const h = open([{ ...s, answersDir: "/answers", capabilities: { ...s.capabilities, answerQuestion: false, answerFull: true } }], { cols: 60, rows: 18 });
  h.hit("1", "1", KEY.enter, "2", KEY.enter);
  assert.match(h.screen(), /Review answers/);
  read(h, t);
  enter(h);
  assert.equal(h.sent.length, 1);
});

test("text written at the review is not sent as one answer more", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = review();
  read(h, t);
  h.type("one more thing");
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /one more thing/);
  for (let i = 0; i < 14; i++) h.hit("\x7f");
  read(h, t);
  enter(h);
  assert.equal(h.sent.length, 1);
  assert.equal((h.sent[0]!.request as { answers: unknown[] }).answers.length, 3);
});

test("+ New session asks among the known places and starts where chosen", () => {
  const h = open([session("alpha")]);
  h.click("+ New session");
  assert.match(h.screen(), /New session in here/);
  assert.match(h.screen(), /New session in alpha-repo/);
  h.hit(KEY.enter);
  h.type("go");
  h.hit(KEY.enter);
  assert.deepEqual(h.started, [{ cwd: "/work/here", text: "go" }]);
});

test("the recipient's list has one new session per known place, own folder first", () => {
  const h = open([session("alpha"), session("beta")]);
  h.click("New session in here ⌄");
  assert.match(h.screen(), /New session in here/);
  assert.match(h.screen(), /New session in alpha-repo/);
  assert.match(h.screen(), /New session in beta-repo/);
});

/** A new session that did not start, its message kept, and cc then opened in another folder. */
async function keptElsewhere(beforeItFailed: (h: UI) => void) {
  const drafts = newDrafts();
  const first = open([session("alpha")], { drafts, cwd: "/work/one" });
  first.type("fix the parser");
  first.hit(KEY.enter);
  beforeItFailed(first);
  await first.finishStart({ ok: false, unknown: false, why: "no room" });
  first.center.dispose();
  return open([session("alpha")], { drafts, cwd: "/work/two" });
}

test("a message kept from an attempt does not start a session in another folder unasked", async () => {
  const h = await keptElsewhere(() => {});
  h.hit(KEY.enter);
  assert.deepEqual(h.started, []);
  assert.match(h.screen(), /written for a new session in one\b/);
  assert.match(h.screen(), /fix the parser/);
});

test("one set aside and put back brings its own folder back", async () => {
  const h = await keptElsewhere((first) => first.center.dispose());
  h.click("Put it back");
  assert.match(h.screen(), /New session in one\b/);
  h.hit(KEY.enter);
  assert.deepEqual(h.started, []);
});

const RESOURCEFUL = {
  state: "working" as const, files: ["src/x.ts"],
  subagents: [subagent("worker", { step: "reading the parser" })], activeSubagents: 1,
};

test("a chosen session lists its subagents and resources though it does not need the user", () => {
  const h = open([session("alpha", RESOURCEFUL)], { cols: 150, rows: 50 });
  h.card("alpha-repo");
  for (const words of ["SUBAGENTS", "Worker", "reading the parser", "working", "RESOURCES", "src/x.ts"]) assert.ok(h.screen().includes(words), words);
  h.click("reading the parser");
  assert.match(h.screen(), /Subagent of/);
});

const START = 1_800_000_000_000;
const told = (from: string, n: number): ExchangeView =>
  ({ from: { sessionId: from, label: null, machine: "pc" }, to: { sessionId: "b", label: null, machine: "laptop" }, text: "hi", at: START + n });
/** Three machines, curves between their sessions, and a chosen session with more to read than the screen holds. */
const crowded = () => [
  on("pc", "a"),
  on("laptop", "b", {
    messages: [told("a", 0), told("c", 1)], said: { text: "word ".repeat(60), at: START },
    tasks: { items: Array.from({ length: 5 }, (_, n) => ({ id: n, title: `step ${n}`, state: "pending" as const, note: null })), done: 0, total: 5, open: 5, current: null },
  }),
  on("pc", "c"),
];
const MACHINES = [machine("pc"), machine("laptop")];

test("at 80x24 a chosen session's panel starts at its name, state and buttons, over the map", () => {
  const h = open(crowded(), { cols: 80, rows: 24, machines: MACHINES });
  h.screen();
  h.card("b-repo");
  const screen = h.screen();
  const panel = screen.slice(0, screen.indexOf("┄┄┄"));
  for (const words of ["b-repo", "working", "Open session"]) assert.ok(panel.includes(words), `${words}\n${screen}`);
  assert.match(screen.slice(panel.length), /b-repo/, screen);
});

test("with a session chosen by the keys the hint stands in place of the totals, cut where the line is short", () => {
  const fleet = [session("alpha"), asking("b")];
  for (const cols of [160, 80]) {
    const h = open(fleet, { cols, rows: 45 });
    h.screen();
    h.card("alpha-repo");
    assert.match(h.screen(), /1 needs you · 1 working/);
    h.hit("\t");
    const line = h.lines().find((row) => row.startsWith("+ New session"))!;
    assert.doesNotMatch(line, /working/);
    assert.match(line, /Start typing to write to/);
  }
});

test("a card has a fill that its machine's box does not", () => {
  const theme = {
    fg: (_color: string, text: string) => text, bold: (text: string) => text,
    bg: (color: string, text: string) => `\x1b[48;5;${color === "selectedBg" ? 24 : 236}m${text}\x1b[49m`,
    getBgAnsi: (color: string) => `\x1b[48;5;${color === "selectedBg" ? 24 : 236}m`,
  };
  const h = open([on("pc", "a"), on("laptop", "b")], { cols: 120, rows: 40, machines: MACHINES, theme });
  const rows = h.center.render(120);
  const top = rows.find((row) => /╭─.*laptop/.test(row))!;
  const card = rows.find((row) => row.includes("b-repo"))!;
  assert.doesNotMatch(top, /\x1b\[48;5;236m/);
  assert.match(card, /\x1b\[48;5;236m/);
});

test("what the installed version kept for another folder comes back for that folder, never cc's", () => {
  const input = (value: string) => ({ getValue: () => value });
  const bound = { to: null, as: "new" };
  const composer = (folder?: string) => ({ composers: new Map([["text:1", { kind: "new", sessionId: "", name: "a new session", ...(folder ? { folder } : {}), bound, input: input("fix it"), sending: false }]]) });
  const field = { field: input("fix it"), folder: "/work/other", bound };
  for (const kept of [composer("/work/other"), field]) {
    const h = open([session("alpha")], { drafts: carriedOver(kept as never, "pc") });
    assert.match(h.screen(), /New session in other/);
    h.hit(KEY.enter);
    assert.deepEqual(h.started, [{ cwd: "/work/other", text: "fix it" }]);
  }
  const here = open([session("alpha")], { drafts: carriedOver(composer() as never, "pc") });
  here.hit(KEY.enter);
  assert.deepEqual(here.started, [{ cwd: "/work/here", text: "fix it" }]);
});

test("Enter on a review too long for the screen never scrolls it", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = review();
  const rows = () => h.screen().split("\n").filter((line) => /reasons|end\d/.test(line)).join("\n");
  t.mock.timers.tick(1000);
  const before = rows();
  for (let i = 0; i < 20; i++) { h.hit(KEY.enter); t.mock.timers.tick(1000); }
  assert.equal(rows(), before);
  assert.equal(h.sent.length, 0);
});
