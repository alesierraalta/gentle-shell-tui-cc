// Notices, replies, trails, notes and one's own last message, as GPUI shows them (T37 B to H).
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { ExchangeView, NoticeRecipient, NoticeView, SessionView } from "../../src/protocol/types.ts";
import { KEY, open, session, subagent } from "./harness.ts";

const START = 1_800_000_000_000;
const WIDE = { cols: 160, rows: 45 };
const NARROW = { cols: 80, rows: 45 };
const marked = { fg: (color: string, text: string) => `\x1b_${color}\x07${text}`, bold: (text: string) => text };

const msg = (from: string, to: string, text: string, at = 1, extra: Partial<ExchangeView> = {}): ExchangeView =>
  ({ from: { sessionId: from, label: null }, to: { sessionId: to, label: null }, text, at: START + at, ...extra });
/** Sessions by name, each holding what it got. */
const fleet = (names: string[], messages: ExchangeView[] = [], extra: Record<string, Partial<SessionView>> = {}) =>
  names.map((name) => session(name, { state: "idle", messages: messages.filter((m) => m.to.sessionId === name), ...extra[name] }));

const clock = (t: TestContext) => t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
type Screen = ReturnType<typeof open>;
const frame = (h: Screen) => h.screen();
/** Moves the clock in frames, as Pi draws them. */
const pass = (t: TestContext, h: Screen, ms: number) => {
  for (let left = ms; left > 0; left -= 100) { frame(h); t.mock.timers.tick(Math.min(100, left)); }
  h.center.invalidate();
  return frame(h);
};
const move = (h: Screen, x: number, y: number) => h.center.handleMouse({ type: "move", button: "none", x, y, screenX: x, screenY: y, width: h.state.cols, height: h.state.rows, shift: false, alt: false, ctrl: false });
/** The columns the map has at this width; the panel is past them. */
const mapWidth = (cols: number) => cols >= 116 ? cols - Math.min(64, Math.max(46, Math.floor(cols * 0.32))) - 1 : cols;
const mapOf = (h: Screen) => h.lines().map((line) => line.slice(0, mapWidth(h.state.cols))).join("\n");
const panelOf = (h: Screen) => h.lines().map((line) => line.slice(mapWidth(h.state.cols))).join("\n");
/** Chooses the session by its card, and leaves it chosen. */
const choose = (h: Screen, name: string) => h.card(`╭─ ${name}`);
/** The colour the first run of this text is written in. */
const colorOf = (h: Screen, text: string) => {
  const raw = h.center.render(h.state.cols).find((line) => stripTerminalSequences(line).includes(text));
  assert.ok(raw, frame(h));
  const before = raw.slice(0, raw.indexOf(text.slice(0, 3)));
  return [...before.matchAll(/\x1b_(\w+)\x07/g)].at(-1)?.[1];
};

const to = (address: string, over: Partial<NoticeRecipient> = {}): NoticeRecipient => ({ address, label: null, text: "Main is green", state: "sent", ...over });
/** `after`: how many of the notice's calls came before the answer. */
const answered = (address: string, after = 1) => to(address, { state: "answered", answer: "On it", answers: [after] });
const notice = (...recipients: NoticeRecipient[]): NoticeView => ({ calls: recipients.map((_, i) => `c${i}`), recipients });
const TEAM = ["a", "b", "c", "d", "e", "f"];
const five = () => notice(answered("b"), answered("c"), answered("d"), to("e", { state: "failed" }), to("f"));
const team = (told: NoticeView) => fleet(TEAM, [], { a: { told } });

test("B the panel has Notices after the subagents, and a row chooses its session", () => {
  const sessions = fleet(TEAM, [], { a: { told: five(), subagents: [subagent("s1", { name: "explore" })] } });
  const h = open(sessions, { cols: 160, rows: 60 });
  choose(h, "a");
  const panel = panelOf(h);
  assert.ok(panel.indexOf("NOTICES") > panel.indexOf("SUBAGENTS"), panel);
  assert.match(panel, /Told 4 of 5 sessions · 3 answered/);
  h.click("Sent, no answer");
  assert.match(panelOf(h), /f-repo/);
  assert.doesNotMatch(panelOf(h), /NOTICES/);
});

test("B a notice's text is read as text: no terminal codes and no Markdown links", () => {
  const h = open(team(notice(to("b", { text: "see [here](http://evil.example) \x1b]0;x\x07now" }), to("c", { text: "see [here](http://evil.example) \x1b]0;x\x07now" }))), { cols: 160, rows: 60 });
  choose(h, "a");
  const raw = h.center.render(160).join("\n");
  assert.doesNotMatch(raw, /\x1b\]8;|\x1b\]0;|\]\(http/);
  assert.match(panelOf(h), /see here/);
});

test("C the card says how its notice went, until its conversation was seen in the panel, and again on news", () => {
  // Two cards side by side are wide enough to say it whole.
  const two = (told: NoticeView) => fleet(["a", "b"], [], { a: { told } });
  const h = open(two(five()), WIDE);
  assert.match(mapOf(h), /Told 4 · 1 failed · 3 answered/);
  choose(h, "a");
  // It holds while the card is chosen, and goes once that is left.
  assert.match(mapOf(h), /Told 4/);
  h.press(KEY.esc);
  assert.doesNotMatch(mapOf(h), /Told 4/);
  h.update(two(notice(answered("b"), answered("c"), answered("d"), to("e", { state: "failed" }), answered("f", 5))));
  assert.match(mapOf(h), /Told 4 · 1 failed · 4 answered/);
});

const reply = (messages: ExchangeView[]) => fleet(["a", "b"], messages);

test("D what goes back to the last message of another is a reply, with its colour", () => {
  const line = (messages: ExchangeView[], text: string) => colorOf(open(reply(messages), { cols: 60, rows: 45, theme: marked }), text);
  const ask = msg("a", "b", "ask", 1), back = msg("b", "a", "back", 2);
  assert.equal(line([ask], "← a: ask"), "mdLink");
  assert.equal(line([ask, back], "← b: back"), "borderAccent");
  // What follows a reply the same way is one more of it; what goes the other way after it is not.
  assert.equal(line([ask, back, msg("b", "a", "more", 3)], "← b: more"), "borderAccent");
  assert.equal(line([ask, back, msg("a", "b", "next", 3)], "← a: next"), "mdLink");
});

test("D a reply's light and curve are in the reply's colour", (t) => {
  clock(t);
  const ask = msg("a", "b", "ask", -5);
  const h = open(reply([ask]), { cols: 60, rows: 45, theme: marked });
  frame(h);
  h.update(reply([ask, msg("b", "a", "back", 1)]));
  pass(t, h, 800);
  assert.equal(colorOf(h, "From b"), "borderAccent");
  h.center.dispose();
});

const arrive = (t: TestContext, names: string[], messages: ExchangeView[], options: Parameters<typeof open>[1] = WIDE) => {
  clock(t);
  const h = open(fleet(names), options);
  frame(h);
  h.update(fleet(names, messages));
  return h;
};

test("F a note stays 6 s after its light, with a heading of who it is from", (t) => {
  const h = arrive(t, ["a", "b"], [msg("a", "b", "ready now")], NARROW);
  assert.doesNotMatch(pass(t, h, 500), /From a/);
  assert.match(pass(t, h, 400), /From a[^\n]*\n[^\n]*ready now/);
  assert.match(pass(t, h, 5600), /From a/);
  assert.doesNotMatch(pass(t, h, 400), /From a/);
  h.center.dispose();
});

test("F a note has three lines of its message at most, cut with …, with no terminal codes or links", (t) => {
  const long = `[go](http://evil.example) \x1b]0;x\x07${Array.from({ length: 30 }, (_, i) => `word${i}`).join(" ")}`;
  const h = arrive(t, ["a", "b", "c", "d", "e", "f"], [msg("a", "f", long)], NARROW);
  const shown = pass(t, h, 900);
  const lines = shown.split("\n");
  const head = lines.findIndex((line) => line.includes("From a"));
  const note = lines.slice(head, head + 5).filter((line) => line.includes("▌"));
  assert.equal(note.length, 4, shown);
  assert.match(note.at(-1)!, /…/);
  assert.match(note[1]!, /go word0/);
  assert.doesNotMatch(h.center.render(80).join("\n"), /\x1b\]0;|\]\(http/);
  h.center.dispose();
});

test("F with no room over the first row, a note goes under its card", (t) => {
  const h = arrive(t, ["a", "b"], [msg("b", "a", Array.from({ length: 30 }, (_, i) => `word${i}`).join(" "))], NARROW);
  const lines = pass(t, h, 900).split("\n");
  assert.ok(lines.findIndex((l) => l.includes("▌From b")) > lines.findIndex((l) => l.includes("╭─ a")), lines.join("\n"));
  h.center.dispose();
});

test("F a note stays while the mouse is on it, and choosing it chooses who wrote", (t) => {
  const h = arrive(t, ["a", "b"], [msg("a", "b", "ready now")], NARROW);
  pass(t, h, 900);
  const { x, y } = h.at("▌ready now");
  move(h, x, y);
  assert.match(pass(t, h, 20_000), /▌ready now/);
  move(h, 0, 0);
  assert.doesNotMatch(pass(t, h, 100), /▌/);
  h.update(fleet(["a", "b"], [msg("a", "b", "ready now"), msg("a", "b", "second", 30_000)]));
  pass(t, h, 900);
  h.click("▌second");
  assert.match(h.screen(), /a-repo/);
  h.center.dispose();
});

const LINES = ["b", "c", "d", "e", "f", "g"];
const blast = LINES.map((name, i) => msg("a", name, "Main is green", i + 1));
const dots = (screen: string) => (screen.match(/●(?! working| idle| task)/g) ?? []).length;

test("G a notice to many: all its lights at once, past the four of the map", (t) => {
  const h = arrive(t, ["a", ...LINES], blast, { cols: 200, rows: 50, theme: marked });
  // As their ways share cells, who got one is read from the cards that shine.
  pass(t, h, 850);
  const raw = h.center.render(200).join("\n");
  assert.equal(LINES.filter((name) => raw.includes(`\x1b_mdLink\x07╭─ ${name} `)).length, 6, h.screen());
  h.center.dispose();
});

test("G one note at who wrote, To N sessions, and each answer its own note there", (t) => {
  const names = ["a", ...LINES];
  const h = arrive(t, names, blast.slice(0, 2), { ...NARROW, rows: 70 });
  assert.equal((pass(t, h, 900).match(/To 2 sessions/g) ?? []).length, 1, h.screen());
  h.update(fleet(names, blast));
  const all = pass(t, h, 900);
  assert.equal((all.match(/To 6 sessions/g) ?? []).length, 1, all);
  assert.doesNotMatch(all, /From a/);
  h.update(fleet(names, [...blast, msg("b", "a", "on it", 1900)]));
  const answer = pass(t, h, 900);
  assert.match(answer, /From b[^\n]*\n[^\n]*on it/);
  h.center.dispose();
});

const trail = (screen: string) => (screen.match(/[┈┊]/g) ?? []).length;

for (const size of [WIDE, { cols: 80, rows: 24 }]) {
  test(`live messages leave directional trails without choosing a card at ${size.cols}`, (t) => {
    const h = arrive(t, ["a", "b", "c"], [msg("a", "c", "hi")], size);
    pass(t, h, 400);
    assert.match(mapOf(h), size.cols === WIDE.cols ? /•/ : /●/, mapOf(h));
    pass(t, h, 400);
    assert.match(mapOf(h), /[▸◂▲▼]/, mapOf(h));
    pass(t, h, 2500);
    assert.doesNotMatch(mapOf(h), /[▸◂▲▼]/);
    h.center.dispose();
  });
}

test("E a trail stays 1.4 s after the light, clears from who wrote, and then nothing redraws", (t) => {
  const h = arrive(t, ["a", "b", "c"], [msg("a", "c", "hi")]);
  const lingering = trail(pass(t, h, 800));
  assert.ok(lingering > 4, h.screen());
  const first = h.lines().findIndex((l) => /[┈┊]/.test(l));
  assert.equal(trail(pass(t, h, 1100)), lingering, "it stays whole");
  const clearing = trail(pass(t, h, 650));
  assert.ok(clearing > 0 && clearing < lingering, `${clearing} of ${lingering}, from row ${first}\n${h.screen()}`);
  assert.equal(trail(pass(t, h, 700)), 0, h.screen());
  pass(t, h, 8000);
  const renders = h.state.renders;
  t.mock.timers.tick(60_000);
  assert.equal(h.state.renders, renders);
  h.center.dispose();
});

test("E a trail holds no light back", (t) => {
  const h = arrive(t, ["a", "b"], [msg("a", "b", "one")]);
  pass(t, h, 1000);
  h.update(fleet(["a", "b"], [msg("a", "b", "one"), msg("a", "b", "two", 1000)]));
  assert.ok(dots(pass(t, h, 100)) >= 1, h.screen());
  h.center.dispose();
});

test("H with nobody chosen the notes go under the panel's words, newest on top, with all their text", (t) => {
  const names = ["a", "b", "c"];
  const first = msg("a", "b", "first one", 1);
  const h = arrive(t, names, [first]);
  pass(t, h, 900);
  const long = Array.from({ length: 24 }, (_, i) => `word${i}`).join(" ");
  h.update(fleet(names, [first, msg("c", "a", long, 900)]));
  pass(t, h, 900);
  const panel = panelOf(h);
  assert.ok(panel.indexOf("c → a") >= 0 && panel.indexOf("c → a") < panel.indexOf("a → b"), h.screen());
  assert.match(panel.replace(/\s+/g, " "), /word23/);
  assert.doesNotMatch(mapOf(h), /From [ac]|▌/);
  // Where the place changes, what was there goes.
  choose(h, "b");
  assert.doesNotMatch(h.screen(), /From c|▌first one/);
  h.center.dispose();
});

test("H only as many notes as fit, and always the newest; the mouse holds one", (t) => {
  const names = ["a", "b", "c", "d", "e"];
  const messages = ["b", "c", "d", "e"].map((name, i) => msg(name, "a", `${name} `.repeat(70), i + 1));
  const h = arrive(t, names, [messages[0]!], { cols: 160, rows: 24 });
  pass(t, h, 900);
  for (let i = 2; i <= 4; i++) { h.update(fleet(names, messages.slice(0, i))); pass(t, h, 900); }
  const panel = panelOf(h);
  assert.match(panel, /e → a/);
  assert.doesNotMatch(panel, /b → a/);
  const { x, y } = h.at("e → a");
  move(h, x, y);
  assert.match(pass(t, h, 20_000), /e → a/);
  h.center.dispose();
});

test("one's own message is in the line of the last message", async (t) => {
  clock(t);
  const h = open(fleet(["a", "b"], [msg("b", "a", "old", -100)]), WIDE);
  choose(h, "b");
  h.type("thanks");
  h.hit(KEY.enter);
  await h.settle({ status: "accepted", data: {} });
  assert.match(h.screen(), /You → b +thanks/);
  h.update(fleet(["a", "b"], [msg("b", "a", "old", -100), msg("a", "b", "newer", 5000)]));
  assert.match(h.screen(), /a → b +newer/);
  h.center.dispose();
});

test("H a note of a card that is out of sight still comes to the panel as it arrives", (t) => {
  const names = Array.from({ length: 30 }, (_, i) => `s${i}`);
  clock(t);
  const h = open(fleet(names), { cols: 160, rows: 16 });
  frame(h);
  h.update(fleet(names, [msg("s28", "s29", "far away")]));
  h.lines();
  t.mock.timers.tick(650);
  h.lines();
  const before = h.state.renders;
  t.mock.timers.tick(100);
  assert.ok(h.state.renders > before, "a frame is asked for as it arrives");
  assert.match(panelOf(h), /s28 → s29/);
  h.center.dispose();
});
