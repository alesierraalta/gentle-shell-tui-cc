// GPUI main d1859146, map side (T50): exchanges, activation, the held notice line, the minimal view and growing curves.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ExchangeView, NoticeView, SessionView } from "../../src/protocol/types.ts";
import { titleOf } from "../../src/command-center/fleet.ts";
import { loadMachines, loadMinimal, saveMinimal } from "../../src/remote/config.ts";
import { KEY, open, session, subagent } from "./harness.ts";
import { machine, on } from "./fleet-fixtures.ts";

const START = 1_800_000_000_000;
const WIDE = { cols: 170, rows: 60 };
const note = (from: string, to: string, n: number, text: string): ExchangeView =>
  ({ from: { sessionId: from, label: null }, to: { sessionId: to, label: null }, text, at: START + n });

/** Chooses a card and lets its curves grow whole. */
const chosen = (t: TestContext, sessions: SessionView[]) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START + 1000 });
  const ui = open(sessions, WIDE);
  ui.screen();
  ui.card("─ aaa ");
  ui.screen();
  t.mock.timers.tick(400);
  return ui;
};

/** What the map drew, without the panel beside it. */
const mapOf = (ui: ReturnType<typeof open>) => {
  const all = ui.screen().split("\n");
  const wide = all[0]?.length ?? 0;
  const width = wide >= 116 ? wide - Math.min(64, Math.max(46, Math.floor(wide * 0.32))) - 1 : wide;
  return all.map((line) => line.slice(0, width)).join("\n");
};

/** The head of a curve going into the card right of `aaa`. */
const INTO_BBB = /▸│ bbb-repo/;

test("a chosen session has curves only for its last exchange, begun by what its user wrote", (t) => {
  const ui = chosen(t, [
    session("aaa", { recent: { asked: "next", askedAt: START + 10 } }),
    session("bbb", { messages: [note("aaa", "bbb", 1, "oldwork")] }),
    session("ccc", { messages: [note("aaa", "ccc", 20, "newwork")] }),
  ]);
  assert.match(mapOf(ui), /→ ccc: newwork/);
  assert.doesNotMatch(mapOf(ui), INTO_BBB);
});

test("a message of another one that answers nothing begins an exchange; an answer does not", (t) => {
  const ui = chosen(t, [
    session("aaa", { messages: [note("ccc", "aaa", 2, "fresh")] }),
    session("bbb", { messages: [note("aaa", "bbb", 1, "oldwork")] }),
    session("ccc"),
  ]);
  assert.match(mapOf(ui), /← ccc: fresh/);
  assert.doesNotMatch(mapOf(ui), INTO_BBB);
  t.mock.timers.reset();
  const answered = chosen(t, [
    session("aaa", { messages: [note("bbb", "aaa", 2, "answer")] }),
    session("bbb", { messages: [note("aaa", "bbb", 1, "asking")] }),
    session("ccc", { messages: [note("aaa", "ccc", 3, "another")] }),
  ]);
  assert.match(mapOf(answered), /→ ccc: another/);
  assert.match(mapOf(answered), /┃◂─+│ bbb-repo/);
});

const MACHINES = [machine("pc"), machine("laptop")];
const away = (activation: string): ExchangeView =>
  ({ from: { sessionId: "aaa", label: null, machine: "pc" }, to: { sessionId: `laptop/${activation}`, label: "laptop / bbb", host: "laptop", activation }, text: "across", at: START, id: "m1", sent: true });
const narrow = (sessions: SessionView[]) => open(sessions, { machines: MACHINES, cols: 60, rows: 60 });

test("a message to another machine goes to the session with that activation, as soon as the sender tells it", () => {
  const ui = narrow([
    on("pc", "aaa", { messages: [away("act-1")] }),
    on("laptop", "bbb", { activation: "act-1" }),
    on("laptop", "ccc", { name: "bbb" }),
  ]);
  assert.match(ui.screen(), /← aaa: across/);
  assert.match(ui.screen(), /→ bbb( · [^:]*)?: across/);
});

test("no session of the activation, or two, and the message is nobody's by its title", () => {
  const nobody = narrow([on("pc", "aaa", { messages: [away("act-9")] }), on("laptop", "bbb", { activation: "act-1" })]);
  assert.doesNotMatch(nobody.screen(), /← aaa: across/);
  const two = narrow([on("pc", "aaa", { messages: [away("act-1")] }), on("laptop", "bbb", { activation: "act-1" }), on("laptop", "ccc", { activation: "act-1" })]);
  assert.doesNotMatch(two.screen(), /← aaa: across/);
});

test("a message from another machine comes from the session with the activation that answers it", () => {
  const got: ExchangeView = { from: { sessionId: null, label: "agent on pc", host: "pc", activation: "act-a" }, to: { sessionId: "bbb", label: null, machine: "laptop" }, text: "across", at: START, id: "m1" };
  const ui = narrow([on("pc", "aaa", { activation: "act-a" }), on("laptop", "bbb", { messages: [got] })]);
  assert.match(ui.screen(), /← aaa: across/);
  assert.match(ui.screen(), /→ bbb: across/);
});

const failed = (call: string): NoticeView => ({ calls: [call], recipients: ["x", "y"].map((address) => ({ address, label: null, text: "Green", state: "failed" as const })) });
const LINE = /2 failed/;

test("the notice line of a chosen card stays until the choice leaves it", () => {
  const ui = open([session("aaa", { told: failed("c1") }), session("bbb")], WIDE);
  assert.match(mapOf(ui), LINE);
  ui.card("─ aaa ");
  assert.match(mapOf(ui), LINE);
  assert.match(mapOf(ui), LINE);
  ui.card("─ bbb ");
  assert.doesNotMatch(mapOf(ui), LINE);
});

test("a chosen card without the line does not gain it while chosen", () => {
  const ui = open([session("aaa"), session("bbb")], WIDE);
  ui.screen();
  ui.card("─ aaa ");
  ui.screen();
  ui.update([session("aaa", { told: failed("c1") }), session("bbb")]);
  assert.doesNotMatch(mapOf(ui), LINE);
  ui.card("─ bbb ");
  assert.doesNotMatch(mapOf(ui), LINE);
});

const full = () => [
  session("aaa", { tasks: { items: [{ id: "1", title: "Check it", status: "in_progress" }] as never, done: 0, total: 1, open: 1, current: "Check it" }, subagents: [subagent("a", { name: "Explorer" })], activeSubagents: 1 }),
  session("bbb", { told: failed("c1") }),
];

test("the minimal view leaves each card its head only, and the normal view comes back", () => {
  const saved: boolean[] = [];
  const ui = open(full(), { ...WIDE, saveMinimal: (on) => saved.push(on) });
  const before = mapOf(ui);
  assert.match(before, /\[ Minimal view\]/);
  for (const part of [/Explorer/, /0 of 1/, LINE]) assert.match(before, part);
  ui.click("Minimal view");
  const minimal = mapOf(ui);
  assert.match(minimal, /\[✓Minimal view\]/);
  for (const part of [/Explorer/, /0 of 1/, /Check it/, LINE]) assert.doesNotMatch(minimal, part);
  assert.match(minimal, /─ aaa /);
  assert.doesNotMatch(minimal, /┬/);
  ui.click("Minimal view");
  assert.equal(mapOf(ui), before);
  assert.deepEqual(saved, [true, false]);
});

test("in the minimal view minus folds nothing, the arrows find cards only and a search still finds a subagent", () => {
  const ui = open(full(), { ...WIDE, minimal: true });
  assert.doesNotMatch(mapOf(ui), /Explorer/);
  ui.hit("\t", "-", KEY.down, KEY.down, KEY.up);
  assert.doesNotMatch(mapOf(ui), /Explorer/);
  ui.click("Minimal view");
  assert.match(mapOf(ui), /Explorer/);
  ui.click("Minimal view");
  ui.click("Find a session");
  ui.type("Explorer");
  ui.hit(KEY.enter);
  assert.match(ui.screen(), /aaa · Explorer ⌄/);
  assert.doesNotMatch(mapOf(ui), /[╰├].*Explorer/);
});

test("Tab goes from the search to the button, and from it to the map; space presses it", () => {
  const ui = open(full(), WIDE);
  ui.hit("\t", "/", "\t", " ");
  assert.match(mapOf(ui), /›✓Minimal view\]/);
  ui.hit("\t", " ");
  assert.match(mapOf(ui), /\[✓Minimal view\]/);
});

test("the view is kept in the package's settings file, beside what it already holds", () => {
  const path = join(mkdtempSync(join(tmpdir(), "cc-minimal-")), "pi-command-center.json");
  assert.equal(loadMinimal(path), false);
  saveMinimal(path, true);
  assert.equal(loadMinimal(path), true);
  assert.deepEqual(loadMachines(path), { machines: [], warnings: [] });
  writeFileSync(path, JSON.stringify({ reachable: true, machines: [] }));
  saveMinimal(path, true);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { reachable: true, machines: [], commandCenterMinimal: true });
  writeFileSync(path, "{ damaged");
  saveMinimal(path, true);
  assert.equal(readFileSync(path, "utf8"), "{ damaged");
  writeFileSync(path, JSON.stringify({ commandCenterMinimal: "yes" }));
  assert.equal(loadMinimal(path), false);
});

test("the curves of a chosen session grow from who wrote to who got it in 320 ms", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START + 1000 });
  const marked = { fg: (color: string, text: string) => (color === "mdLink" ? `\x1b[34m${text}\x1b[39m` : text), bold: (text: string) => text };
  const ui = open([session("aaa"), session("bbb", { messages: [note("aaa", "bbb", 1, "hi")] })], { ...WIDE, theme: marked });
  const painted = () => ui.center.render(WIDE.cols).join("\n").split("\x1b[34m").length;
  ui.screen();
  ui.card("─ aaa ");
  const first = painted();
  const renders = ui.state.renders;
  t.mock.timers.tick(200);
  assert.ok(ui.state.renders > renders, "a frame is asked for while it grows");
  const middle = painted();
  for (let i = 0; i < 6; i++) { painted(); t.mock.timers.tick(100); }
  const whole = painted();
  assert.ok(first < middle && middle <= whole, `${first} ${middle} ${whole}`);
  const settled = ui.state.renders;
  t.mock.timers.tick(2000);
  assert.ok(ui.state.renders - settled <= 2, "and none once it is whole");
});

test("space chooses the card the keyboard is on", () => {
  const ui = open([session("aaa"), session("bbb")], WIDE);
  ui.hit("\t", " ");
  assert.match(ui.screen(), /Message aaa|To aaa|aaa ⌄/);
});

test("a card's message line says who and what, and nothing else", () => {
  const letter: ExchangeView = { ...note("aaa", "bbb", 2, "done it"), subagent: { kind: "result", direction: "from", taskId: "t", agent: "explore" } as never };
  const ui = open([session("aaa", { messages: [letter] }), session("bbb", { messages: [note("aaa", "bbb", 1, "take it")] })], { cols: 60, rows: 60 });
  assert.match(ui.screen(), /← aaa: take it/);
  assert.doesNotMatch(ui.screen(), /result [←→]/);
});

test("down from Find goes to the first row, and Enter chooses the first card found", () => {
  const ui = open([session("aaa"), session("bbb")], WIDE);
  ui.hit("\t", "/", KEY.down);
  ui.hit(KEY.enter);
  assert.match(ui.screen(), /aaa ⌄/);
  ui.click("Find a session");
  ui.type("bbb");
  ui.hit(KEY.enter);
  assert.match(ui.screen(), /bbb ⌄/);
});

test("two sessions of one title are told apart by where each is", () => {
  const at = (id: string, cwd: string, machineName: string) => session(id, { name: "twin", machine: machineName, project: { cwd } as never });
  const all = [at("one", "/w/web", "pc"), at("two", "/w/api", "laptop")];
  assert.equal(titleOf(all[0]!, all, 24, "pc"), "twin · web");
  assert.equal(titleOf(all[1]!, all, 24, "pc"), "twin · laptop · api");
});

test("a click elsewhere takes the keyboard off the button", () => {
  const ui = open(full(), WIDE);
  ui.hit("\t", "/", "\t");
  ui.card("─ bbb ");
  ui.hit(" ");
  assert.match(mapOf(ui), /\[ Minimal view\]/);
});
