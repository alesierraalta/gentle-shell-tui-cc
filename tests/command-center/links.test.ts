// Messages between sessions, also between machines, as GPUI draws them (S10).
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { ExchangeView } from "../../src/protocol/index.ts";
import { KEY, open, session, subagent } from "./harness.ts";
import { linkMessages } from "../../src/command-center/links.ts";
import { machine, on } from "./fleet-fixtures.ts";

const START = 1_800_000_000_000;
const note = (from: string, to: string, text: string, extra: Partial<ExchangeView> = {}): ExchangeView =>
  ({ from: { sessionId: from, label: null }, to: { sessionId: to, label: null }, text, at: START, ...extra });
const trio = (messages: ExchangeView[] = []) => [session("aaa", { messages }), session("bbb"), session("ccc")];
const map = (lines: string[]) => lines.map((line) => line.split("┆")[0]!);
/** What is not on a card or a box: the dots and lines of the ways. */
const dots = (lines: string[]) => map(lines).join("\n").match(/●(?! working| From| task| idle)/g) ?? [];
const WIDE = { cols: 180, rows: 45 };
/** A chosen session's curves take 320 ms to grow. */
const clock = (t: TestContext) => t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
const grow = (h: ReturnType<typeof open>, t: TestContext) => { h.lines(); t.mock.timers.tick(400); };
const COLUMN = { cols: 100, rows: 45 };

test("with nobody chosen the map has no lines between sessions, and no message text on the cards", () => {
  const h = open(trio([note("bbb", "aaa", "rows moved")]), WIDE);
  const screen = map(h.lines()).join("\n");
  assert.doesNotMatch(screen, /▸[╭│┃╰┏┗]|← bbb:|→ aaa:/);
  assert.match(h.screen(), /bbb → aaa +rows moved/);
});

test("a chosen session has a curve to each it exchanged with, its head on who got the last one", (t) => {
  clock(t);
  const h = open(trio([note("bbb", "aaa", "rows moved")]), WIDE);
  const before = map(h.lines());
  h.press("\t", KEY.enter);
  grow(h, t);
  const after = map(h.lines());
  const heads = after.join("\n").match(/[▸◂▲▼]/g) ?? [];
  assert.equal(heads.length, 1, after.join("\n"));
  // Behind the cards: what was on them is still there.
  for (const word of ["aaa-repo", "bbb-repo", "ccc-repo"]) assert.equal(after.some((line) => line.includes(word)), before.some((line) => line.includes(word)));
  assert.ok(after.every((line) => visibleWidth(line) <= 180));
  h.press(KEY.esc);
  assert.doesNotMatch(map(h.lines()).join("\n"), /[▸◂▲▼]/);
});

test("a chosen session keeps a curve to all of its last exchange, past the six pairs kept with nobody chosen", (t) => {
  clock(t);
  const names = ["b", "c", "d", "e", "f", "g", "h"];
  const messages = names.map((name, i) => note("aaa", name, "hi", { at: START + i }));
  const h = open([session("aaa", { messages }), ...names.map((name) => session(name))], { cols: 180, rows: 80 });
  h.press("\t", KEY.enter);
  grow(h, t);
  assert.equal((map(h.lines()).join("\n").match(/[▸◂▲▼]/g) ?? []).length, 7, h.screen());
});

test("a new message travels from who writes to who gets it, then the receiver says from whom and what", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
  const h = open(trio(), COLUMN);
  h.lines();
  h.update(trio([note("ccc", "aaa", "ready now", { at: START + 1 })]));
  t.mock.timers.tick(300);
  h.center.invalidate();
  assert.ok(dots(h.lines()).length >= 1, h.screen());
  assert.doesNotMatch(map(h.lines()).join("\n"), /from ccc/);
  t.mock.timers.tick(500);
  assert.match(map(h.lines()).join("\n"), /▌From ccc[^\n]*\n[^\n]*▌ready now/);
  t.mock.timers.tick(7000);
  assert.doesNotMatch(map(h.lines()).join("\n"), /from ccc|●[╭│]/);
  h.center.dispose();
});

test("what the user sent leaves from the message box once the session has it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
  const h = open(trio(), WIDE);
  h.press("\t", KEY.enter);
  h.type("go on");
  h.lines();
  h.press(KEY.enter);
  await h.settle({ status: "accepted", data: {} });
  t.mock.timers.tick(800);
  assert.match(map(h.lines()).join("\n"), /▌From you[^\n]*\n[^\n]*▌go on/);
  h.center.dispose();
});

test("in one column the card says who wrote to whom, and there is no curve", () => {
  const h = open([session("aaa", { messages: [note("bbb", "aaa", "rows moved")] }), session("bbb")], { cols: 60, rows: 60 });
  assert.match(h.screen(), /← bbb: rows moved/);
  assert.match(h.screen(), /→ aaa: rows moved/);
  h.press(KEY.enter);
  assert.doesNotMatch(h.screen(), /▸[│┃]/);
});

const MACHINES = [machine("pc"), machine("laptop")];
const remote = (from: ExchangeView["from"], to: ExchangeView["to"], extra: Partial<ExchangeView> = {}): ExchangeView => ({ from, to, text: "across", at: START, id: "m1", ...extra });
const sent = remote({ sessionId: "aaa", label: null, machine: "pc" }, { sessionId: "bbb", label: null, host: "Laptop" }, { sent: true });
const got = remote({ sessionId: null, label: "agent on pc", host: "pc" }, { sessionId: "bbb", label: null, machine: "laptop" });

test("a message between machines that both ends recorded shows once, with both ends named", () => {
  const h = open([on("pc", "aaa", { messages: [sent] }), on("laptop", "bbb", { messages: [got] })], { machines: MACHINES, cols: 60, rows: 60 });
  assert.match(h.screen(), /→ bbb: across/);
  assert.match(h.screen(), /← aaa: across/);
});

test("the sender's record stands where the recipient's is not there", () => {
  const h = open([on("pc", "aaa", { messages: [sent] }), on("laptop", "bbb")], { machines: MACHINES, cols: 60, rows: 60 });
  assert.match(h.screen(), /← aaa: across/);
});

test("an end that cannot be identified is named as told, and never taken for a session of another machine", () => {
  const h = open([on("pc", "aaa"), on("laptop", "bbb", { messages: [got] })], { machines: MACHINES, cols: 60, rows: 60 });
  assert.match(h.screen(), /← agent on pc: across/);
  assert.doesNotMatch(h.screen(), /→ bbb: across/);
  const twin = { ...sent, to: { sessionId: "bbb", label: null, host: "elsewhere" }, id: "m2" };
  const other = open([on("pc", "aaa", { messages: [twin] }), on("laptop", "bbb")], { machines: MACHINES, cols: 60, rows: 60 });
  assert.match(other.screen(), /→ session bbb on elsewhere: across/);
  assert.doesNotMatch(other.screen(), /← aaa: across/);
});

test("the same id on two machines: only the machine told is joined", () => {
  const h = open([on("pc", "bbb", { name: "here" }), on("pc", "aaa", { messages: [sent] }), on("laptop", "bbb", { name: "there" })], { machines: MACHINES, cols: 60, rows: 60 });
  assert.match(h.screen(), /← aaa: across/);
  assert.match(h.screen(), /→ there: across/);
  assert.doesNotMatch(h.screen(), /→ here: across/);
});

test("a message only one end told, from a known machine, is lit from its box", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
  const fleet = [on("pc", "aaa"), on("laptop", "bbb")];
  const h = open(fleet, { machines: MACHINES, ...COLUMN });
  h.lines();
  h.update([on("pc", "aaa"), on("laptop", "bbb", { messages: [{ ...got, at: START + 1 }] })]);
  t.mock.timers.tick(300);
  h.center.invalidate();
  assert.ok(dots(h.lines()).length >= 1, h.screen());
  t.mock.timers.tick(500);
  assert.match(h.screen(), /▌From agent on pc[^\n]*\n[^\n]*▌across/);
  h.center.dispose();
});

test("a chosen session has a curve to the session of another machine, and to a box only one end told", (t) => {
  clock(t);
  for (const [from, held] of [[sent, got], [undefined, got]] as const) {
    const h = open([on("pc", "aaa", from ? { messages: [from] } : {}), on("laptop", "bbb", { messages: [held] })], { machines: MACHINES, ...WIDE });
    h.press(KEY.down, KEY.down);
    h.press(KEY.enter);
    grow(h, t);
    assert.equal((map(h.lines()).join("\n").match(/[▸◂▲▼]/g) ?? []).length, 1, h.screen());
    // Only the line says it, not a card as well.
    assert.equal((map(h.lines()).join("\n").match(/← (aaa|pc):/g) ?? []).length, 1, h.screen());
  }
});

test("a subagent's letter runs along its line", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
  const fleet = (messages: ExchangeView[]) => [session("aaa", { subagents: [subagent("t1", { name: "explore" })], messages })];
  const h = open(fleet([]), COLUMN);
  h.lines();
  h.update(fleet([{ from: { sessionId: "aaa", label: null }, to: { sessionId: null, label: "explore" }, text: "look", at: START + 1, subagent: { kind: "task", direction: "to", taskId: "t1" } }]));
  t.mock.timers.tick(400);
  h.center.invalidate();
  assert.ok(dots(h.lines()).length >= 1, h.screen());
  t.mock.timers.tick(400);
  assert.match(h.screen(), /▌task to Explore[^\n]*\n[^\n]*▌look/);
  h.center.dispose();
});

test("forty thousand messages that share one id are linked at once, and only a bounded number of each session", () => {
  const copies = (sessionId: string, extra: Partial<ExchangeView>) => Array.from({ length: 20_000 }, (_, i) => ({ ...got, ...extra, to: { sessionId, label: null }, at: START + i }));
  const fleet = [on("pc", "aaa", { messages: Array.from({ length: 20_000 }, () => ({ ...sent })) }), on("laptop", "bbb", { messages: copies("bbb", {}) })];
  const started = performance.now();
  const linked = linkMessages(fleet, ["pc", "laptop"], "pc");
  assert.ok(performance.now() - started < 1000, `${performance.now() - started} ms`);
  assert.ok(linked.flatMap((s) => s.messages).length <= 500);
});

test("a record of a chat copied to two machines is one message with one link", () => {
  const record = { ...got, id: "msg-1", from: { sessionId: "aaa", label: null, host: "pc" }, to: { sessionId: "bbb", label: null } };
  const fleet = [on("laptop", "bbb", { messages: [record] }), on("server-b", "bbb", { messages: [record] })];
  const all = (sessions = fleet) => linkMessages(sessions, ["pc", "laptop", "server-b"], "pc").flatMap((s) => s.messages as ExchangeView[]);
  assert.equal(all().length, 1);
  // The sender's record says which of the two copies got it.
  const own = { ...sent, id: "msg-1", to: { sessionId: "bbb", label: null, host: "server-b" } };
  assert.deepEqual(all([on("pc", "aaa", { messages: [own] }), ...fleet]).map((m) => m.to.machine), ["server-b"]);
  // Also where only the copies of the sender's chat are there.
  assert.equal(all([on("laptop", "aaa", { messages: [own] }), on("server-b", "aaa", { messages: [own] })]).length, 1);
});
