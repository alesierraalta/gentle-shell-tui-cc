// T23: GPUI's visual chrome: clean buttons and totals, the visible Find a session box, the Last message line,
// the dot grid and the bare screen of an empty fleet (docs/contract.md; GPUI main view.rs V:472/668/688, map.rs Mp:132/1087/1120, traffic.rs D:318).
import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { ExchangeView } from "../../src/protocol/index.ts";
import { machine, on } from "./fleet-fixtures.ts";
import { asking, KEY, open, session, subagent } from "./harness.ts";

const SIZES = [[140, 40], [100, 30], [80, 24], [60, 16], [40, 12]] as const;
const caps = { sendMessage: true, answerQuestion: false, cancelSubagent: true, abortTurn: true, applyProfile: true };
const profiles = { active: "balanced", default: null, items: [{ name: "balanced", about: "usual" }, { name: "deep", about: "slow" }], truncated: false };
const note = (from: string, to: string, text: string, extra: Partial<ExchangeView> = {}): ExchangeView =>
  ({ from: { sessionId: from, label: null }, to: { sessionId: to, label: null }, text, at: 1_800_000_000_000, ...extra });
const finder = (screen: string) => screen.split("\n").find((line) => line.includes("⌕")) ?? "";
const fits = (h: ReturnType<typeof open>, cols: number, rows: number) => {
  const lines = h.lines();
  assert.equal(lines.length, rows);
  for (const line of lines) assert.ok(visibleWidth(line) <= cols, `${cols}x${rows}: ${line}\n${lines.join("\n")}`);
};

// ---- Clean buttons and totals ----

test("T23 buttons carry no key hints, and every alt+ shortcut still works", () => {
  const sessions = [asking("aaa", { question: "Go on?" }), session("bbb", { profiles, capabilities: caps })];
  for (const [cols, rows] of SIZES) {
    const h = open(sessions, { cols, rows });
    assert.doesNotMatch(h.screen(), /alt\+[nomrx]\b/, `${cols}x${rows}`);
    assert.match(h.screen(), /\+ New session/, `${cols}x${rows}`);
    h.press("\t", KEY.down, KEY.enter);
    fits(h, cols, rows);
    assert.doesNotMatch(h.screen(), /alt\+[nomrx]\b/, `${cols}x${rows} chosen`);
  }
  const h = open(sessions, { cols: 140, rows: 40 });
  h.hit("\t", KEY.right, KEY.enter);
  const screen = h.screen();
  assert.match(screen, /Open session/);
  assert.match(screen, /balanced ⌄/);
  assert.doesNotMatch(screen, /Stop/);
  // The key bar under the screen is no button.
  assert.doesNotMatch(screen, /alt\+[nomrx]\b/);
  h.press("\x1bn");
  assert.match(h.screen(), /New session in/);
  h.hit("\t", KEY.right, KEY.enter);
  h.press("\x1bm");
  assert.match(h.screen(), /deep/);
});

test("T23 the Later button shows without its key, and alt+r still puts the session off", () => {
  const h = open([asking("aaa", { openedAt: Date.now() - 60_000 }), asking("bbb", { openedAt: Date.now() - 120_000 })], { cols: 140, rows: 40 });
  h.hit("1");
  assert.match(h.screen(), /\bLater\b/);
  assert.doesNotMatch(h.screen(), /Later alt\+r/);
  h.press("\x1br");
  assert.match(h.screen(), /waits for later/);
});

test("T23 the totals are GPUI's, in its order, with zero counts left out", () => {
  const fleet = [
    asking("a1"), asking("a2"),
    session("w1"), session("w2", { state: "waiting", activeSubagents: 1 }), session("w3"),
    session("i1", { state: "idle" }), session("i2", { state: "idle" }),
  ];
  const h = open(fleet, { cols: 140, rows: 40 });
  const screen = h.screen();
  assert.match(screen, /2 need you · 3 working · 2 idle/);
  assert.doesNotMatch(screen, /not reporting|skipped|No sessions|failed|asleep|finished/);
  const one = open([asking("a1"), session("i1", { state: "idle" })], { cols: 140, rows: 40, skipped: [{ file: "x.json", reason: "unreadable", source: "desktop" }] });
  assert.match(one.screen(), /1 needs you · 1 idle/);
  assert.doesNotMatch(one.screen(), /skipped|files/);
});

test("T23 a session that finished while nobody looked counts as finished, not idle", () => {
  const before = [session("w1"), session("w2")];
  const h = open(before, { cols: 140, rows: 40 });
  h.screen();
  h.update([session("w1", { state: "idle" }), session("w2")]);
  assert.match(h.screen(), /1 working · 1 finished(?! · 1 idle)/);
});

test("T23 a session out of reach counts last, as not reachable", () => {
  const h = open([on("pc", "a"), on("laptop", "z", { unreachable: true })], { cols: 140, rows: 40, machines: [machine("pc"), machine("laptop")] });
  assert.match(h.screen(), /1 working · 1 not reachable/);
});

test("T23 the line under the box says what a key does while the map has the keyboard on a chosen session", () => {
  const h = open([session("aaa"), session("bbb")], { cols: 140, rows: 40 });
  h.hit("\t", KEY.enter);
  assert.match(h.screen(), /Start typing to write to “aaa”\. Esc goes back\./);
  assert.doesNotMatch(h.screen(), /2 working/);
  h.press(KEY.esc);
  h.hit(KEY.esc);
  assert.match(h.screen(), /2 working/);
});

// ---- The visible Find a session box ----

test("T23 the map header has the counts on the left and a Find a session box on the right", () => {
  for (const [cols, rows] of SIZES) {
    const h = open([session("aaa"), session("bbb")], { cols, rows });
    const lines = h.lines();
    const at = lines.findIndex((line) => line.includes("⌕"));
    assert.ok(at >= 0, `${cols}x${rows}\n${lines.join("\n")}`);
    assert.match(lines[at]!, /⌕ (Find a session|Find a s)/, `${cols}x${rows}`);
    if (cols >= 60) assert.match(lines[at]!, /2 sessions/);
    assert.ok(lines[at]!.indexOf("⌕") > lines[at]!.indexOf("2 s") || cols < 60, lines[at]);
    fits(h, cols, rows);
  }
});

test("T23 the machines are counted only when there is more than one", () => {
  const one = open([on("pc", "a"), on("pc", "b")], { cols: 100, rows: 30 });
  assert.match(finder(one.screen()), /2 sessions(?! · )/);
  assert.doesNotMatch(one.screen(), /1 machine/);
  const two = open([on("pc", "a"), on("laptop", "b")], { cols: 100, rows: 30, machines: [machine("pc"), machine("laptop")] });
  assert.match(finder(two.screen()), /2 sessions · 2 machines/);
  const single = open([on("pc", "a")], { cols: 100, rows: 30 });
  assert.match(finder(single.screen()), /1 session(?!s)/);
});

test("T23 clicking the box or pressing / writes the search right in it, with no prompt at the bottom", () => {
  for (const start of ["click", "slash"] as const) {
    const h = open([session("aaa", { name: "Migración" }), session("bbb", { name: "Billing" })], { cols: 100, rows: 30 });
    if (start === "click") h.click("⌕ Find a session"); else h.press("\t", "/");
    h.type("migra");
    const screen = h.screen();
    assert.match(finder(screen), /⌕ migra/, start);
    assert.equal((screen.match(/Find a session/g) ?? []).length, 0, start);
    assert.match(screen, /Migración/);
    assert.doesNotMatch(screen, /Billing/);
    assert.doesNotMatch(screen, /^❯ migra/m);
    h.press(KEY.esc);
    assert.match(finder(h.screen()), /⌕ Find a session/);
    assert.match(h.screen(), /Billing/);
  }
});

test("T23 Enter chooses the first session it finds, and nothing is sent", () => {
  const h = open([session("aaa", { name: "Alpha" }), session("bbb", { name: "Migración" })], { cols: 100, rows: 30 });
  h.press("\t", "/");
  h.type("migra");
  h.hit(KEY.enter);
  assert.match(h.screen(), /Write to “Migración”/);
  assert.equal(h.sent.length, 0);
  assert.match(finder(h.screen()), /⌕ migra/);
});

test("T23 Enter in the search chooses the subagent it was found by", () => {
  const h = open([session("aaa", { subagents: [subagent("scout", { step: "reading the ledger" })], capabilities: caps })], { cols: 100, rows: 30 });
  h.press("\t", "/");
  h.type("ledger");
  h.hit(KEY.enter);
  assert.match(h.screen(), /Tell “aaa” something about this subagent/);
  assert.match(h.screen(), /aaa · Scout ⌄/);
});

test("T23 Down moves the keyboard from the search to the map; Escape clears the search", () => {
  const h = open([session("aaa", { name: "Alpha" }), session("bbb", { name: "Alphabet" })], { cols: 100, rows: 30 });
  h.press("\t", "/");
  h.type("alpha");
  h.hit(KEY.down);
  assert.match(finder(h.screen()), /⌕ alpha/);
  h.hit(KEY.enter);
  assert.match(h.screen(), /Write to “Alpha”/);
  h.press(KEY.esc, KEY.esc);
  assert.match(finder(h.screen()), /⌕ Find a session/);
});

test("T23 the search finds by name, workspace, machine, question, and a subagent's name or step", () => {
  const fleet = () => [
    on("pc", "n1", { name: "Alpha", project: { cwd: "/work/billing", branch: null, dirty: null } }),
    on("laptop", "n2", { name: "Beta" }),
    asking("n3", { question: "Deploy to staging?" }),
    on("pc", "n4", { name: "Delta", subagents: [subagent("w1", { name: "Scout", step: "indexing invoices" })], capabilities: caps }),
  ];
  const machines = [machine("pc"), machine("laptop")];
  for (const [query, name] of [["billing", "Alpha"], ["laptop", "Beta"], ["staging", "n3"], ["scout", "Delta"], ["invoices", "Delta"]] as const) {
    const h = open(fleet(), { cols: 140, rows: 40, machines });
    h.press("\t", "/");
    h.type(query);
    const lines = h.lines();
    assert.ok(lines.some((line) => line.includes(name)), `${query}\n${lines.join("\n")}`);
    const others = ["Alpha", "Beta", "n3", "Delta"].filter((other) => other !== name);
    const mapWidth = lines[0]!.length - Math.min(64, Math.max(46, Math.floor(lines[0]!.length * 0.32))) - 1;
    for (const other of others) assert.ok(!lines.some((line) => /[╭┏][─━] /.test(line.slice(0, mapWidth)) && line.slice(0, mapWidth).includes(other)), `${query} hides ${other}`);
  }
});

test("T23 a search that finds nothing says so, and a Show all sessions button brings everyone back", () => {
  for (const [cols, rows] of SIZES) {
    const h = open([session("aaa"), session("bbb")], { cols, rows });
    h.press("\t", "/");
    h.type("zzz");
    const screen = h.screen();
    assert.match(screen, /Nothing matches “zzz”/, `${cols}x${rows}`);
    assert.match(screen, /Show all sessions/, `${cols}x${rows}`);
    assert.doesNotMatch(screen, /No live sessions|clears the search/);
    assert.match(finder(screen), /⌕ zzz/);
    fits(h, cols, rows);
    h.click("Show all sessions");
    assert.doesNotMatch(h.screen(), /Nothing matches/);
    assert.match(h.screen(), /aaa-repo/, `${cols}x${rows}`);
    // The keyboard is still in the search.
    h.type("b");
    assert.match(finder(h.screen()), /⌕ b/);
  }
});

test("T23 the search box stays in sight with a session chosen in one column", () => {
  const h = open([session("aaa"), session("bbb"), session("ccc")], { cols: 80, rows: 24 });
  h.hit("\t", KEY.enter);
  h.press("/");
  h.type("c");
  assert.match(finder(h.screen()), /⌕ c/);
  const small = open([session("aaa"), session("bbb"), session("ccc")], { cols: 40, rows: 12 });
  small.press("\t", "/");
  small.type("bb");
  assert.match(finder(small.screen()), /⌕ bb/);
  fits(small, 40, 12);
});

// ---- The Last message line ----

test("T23 the last message sits under the map as one line, and a click chooses who got it", () => {
  const h = open([session("aaa", { messages: [note("bbb", "aaa", "rows moved")] }), session("bbb"), session("ccc")], { cols: 100, rows: 30 });
  const lines = h.lines();
  const at = lines.findIndex((line) => /bbb → aaa +rows moved/.test(line));
  assert.ok(at > 0, lines.join("\n"));
  assert.doesNotMatch(lines[at]!, /\d\d:\d\d|Last message/);
  assert.ok(at > lines.findIndex((line) => line.includes("This computer")), "under the map");
  h.click("bbb → aaa");
  assert.match(h.screen(), /Write to “aaa”/);
  assert.equal(h.sent.length, 0);
});

test("T23 the last message is the newest of all, and without messages there is no line and no placeholder", () => {
  const some = open([session("aaa", { messages: [note("bbb", "aaa", "first one", { at: 1 }), note("aaa", "ccc", "second one", { at: 2 })] }), session("bbb"), session("ccc")], { cols: 100, rows: 30 });
  assert.match(some.screen(), /aaa → ccc +second one/);
  assert.doesNotMatch(some.screen(), /first one/);
  const none = open([session("aaa"), session("bbb")], { cols: 100, rows: 30 });
  assert.doesNotMatch(none.screen(), /Last message|No session publishes|publishes messages/);
});

test("T23 the last message fits every size, and stays one line", () => {
  const long = "x".repeat(300);
  for (const [cols, rows] of SIZES) {
    const h = open([session("aaa", { messages: [note("bbb", "aaa", long)], capabilities: { ...caps, sendMessage: false } }), session("bbb")], { cols, rows });
    fits(h, cols, rows);
    assert.equal(h.lines().filter((line) => line.includes("bbb → aaa")).length <= 1, true);
  }
});

// ---- The dot grid ----

test("T23 empty cells of the map have faint dots, never over boxes, cards or the width", () => {
  for (const [cols, rows] of SIZES) {
    const h = open([session("aaa"), session("bbb")], { cols, rows });
    const lines = h.lines();
    fits(h, cols, rows);
    const dotted = lines.filter((line) => /(^|[ │])·( |$)/.test(line) && !/[╭╮╰╯]/.test(line));
    if (rows >= 24) assert.ok(dotted.length > 0, `${cols}x${rows}\n${lines.join("\n")}`);
    for (const line of lines) assert.doesNotMatch(line, /─·|·─/);
  }
  const h = open([session("aaa")], { cols: 100, rows: 30 });
  for (const line of h.lines()) {
    if (/^[│ ]*[│┃] /.test(line) && /[│┃]\s*$/.test(line)) assert.doesNotMatch(line.slice(2, -2), /(^| {2})·( {2}|$)/, line);
  }
});

test("T23 the dot grid is dimmed apart from the text", () => {
  const painted = { fg: (color: string, text: string) => `<${color}>${text}</>`, bold: (text: string) => text };
  const h = open([session("aaa")], { cols: 100, rows: 30, theme: painted });
  const raw = h.center.render(100).join("\n");
  assert.match(raw, /<borderMuted>·<\/>/);
});

// ---- The bare screen ----

test("T23 with no sessions the screen is the question of the day over the message box alone", () => {
  for (const [cols, rows] of SIZES) {
    const h = open([], { cols, rows });
    const lines = h.lines();
    const screen = lines.join("\n");
    assert.match(screen, /What are you going to do today\?/, `${cols}x${rows}`);
    assert.doesNotMatch(screen, /No live sessions|gentle-pi|No sessions|⌕|publishes/, `${cols}x${rows}`);
    const heading = lines.findIndex((line) => line.includes("What are you going to do today?"));
    const box = lines.findIndex((line) => /New session in here: write/.test(line));
    assert.ok(heading >= 0 && box > heading, `${cols}x${rows}\n${screen}`);
    fits(h, cols, rows);
    // Typing still starts a new session.
    h.type("hello");
    assert.match(h.screen(), /❯ hello/);
  }
});

test("T23 the heading goes as soon as there is a session", () => {
  const h = open([], { cols: 100, rows: 30 });
  h.screen();
  h.update([session("aaa")]);
  assert.doesNotMatch(h.screen(), /What are you going to do today/);
  assert.match(h.screen(), /1 session/);
});

test("T23 / with no sessions is just a character of the message", () => {
  const h = open([], { cols: 100, rows: 30 });
  h.press("\t", "/");
  h.press("a");
  assert.match(h.screen(), /❯ \/a/);
});

test("T23 a doubled Enter in the search does not send what is written to the session it chose", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = open([session("aaa", { name: "Alpha" }), session("bbb", { name: "Billing" })], { cols: 100, rows: 30 });
  h.type("ship it");
  h.click("⌕ Find a session");
  h.type("billing");
  h.hit(KEY.enter, KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.equal(h.asked.length, 0);
  t.mock.timers.tick(1000);
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0]!.target.id, "bbb");
});
