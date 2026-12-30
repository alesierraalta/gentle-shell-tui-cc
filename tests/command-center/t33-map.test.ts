// T33: the map as GPUI main has it (crates/core/src/command_center.rs, crates/app/src/features/command_center).
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { layoutMap, type MapOptions, machineNotes, type Places } from "../../src/command-center/map.ts";
import { feedStamp } from "../../src/command-center/fleet.ts";
import type { SessionView } from "../../src/protocol/index.ts";
import { sessionKey } from "../../src/protocol/sessions.ts";
import { machine, off } from "./fleet-fixtures.ts";
import { open, session, subagent } from "./harness.ts";

const plain = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
const coloured = { fg: (color: string, text: string) => `\x1b_${color}\x07${text}`, bold: (text: string) => text };
const key = (s: SessionView) => sessionKey(s);
const options = (sessions: SessionView[], over: Partial<MapOptions> = {}): MapOptions => ({
  width: 120, paint: plain, selected: null, unfolded: new Set(), current: null, machine: "pc", queue: [],
  expanded: new Set(), all: sessions, chosen: null, query: "", boxed: true, faded: false, lights: [], ...over,
});
const draw = (sessions: SessionView[], over: Partial<MapOptions> = {}) => {
  const layout = layoutMap(sessions, options(sessions, over));
  return { ...layout, text: layout.lines.map(stripTerminalSequences).join("\n") };
};
/** The names on the cards, as they are read: row after row, left to right. */
const cards = (layout: ReturnType<typeof draw>) => layout.spots.filter((s) => s.session && !s.folded && !s.agent && !s.more).sort((a, b) => a.y - b.y || a.x - b.x).map((s) => s.session!.id);
/** The same with their column, to see a place left blank. */
const places = (layout: ReturnType<typeof draw>) => layout.spots.filter((s) => s.session && !s.folded && !s.agent && !s.more).map((s) => `${s.session!.id}@${s.x},${s.y}`).sort();
const many = (n: number, over: Partial<SessionView> = {}, prefix = "s") => Array.from({ length: n }, (_, i) => session(`${prefix}${String(i).padStart(2, "0")}`, { state: "idle", ...over }));

test("1 a card keeps its place when a session that sorts before it arrives", () => {
  const memory: Places = new Map();
  const [a, b, c] = [session("aa"), session("bb"), session("cc")];
  draw([b, c], { places: memory });
  assert.deepEqual(cards(draw([a, b, c], { places: memory })), ["bb", "cc", "aa"]);
});

test("1 a new card takes the place one left", () => {
  const memory: Places = new Map();
  const [a, b, c, d] = ["aa", "bb", "cc", "dd"].map((id) => session(id));
  draw([a!, b!, c!], { places: memory });
  assert.deepEqual(cards(draw([a!, c!, d!], { places: memory })), ["aa", "dd", "cc"]);
});

test("1 the chosen or arrowed card stays put while another leaves", () => {
  const memory: Places = new Map();
  const [a, b, c] = ["aa", "bb", "cc"].map((id) => session(id));
  const before = places(draw([a!, b!, c!], { places: memory }));
  const after = draw([a!, c!], { places: memory, selected: `s:${key(c!)}` });
  assert.deepEqual(places(after), before.filter((p) => !p.startsWith("bb@")));
});

test("1 boxes are ordered by machine name, this computer first", () => {
  const machines = [machine("pc"), machine("zeta"), machine("Alpha")];
  const h = open([session("z", { machine: "zeta" }), session("a", { machine: "Alpha" })], { cols: 100, rows: 40, machines });
  const screen = h.screen();
  const at = (text: string) => screen.indexOf(text);
  assert.ok(at("This computer") < at("╭─ Alpha") && at("╭─ Alpha") < at("╭─ zeta"), screen);
});

test("1 finished sessions take card room before idle ones, and idle ones before the unreachable", () => {
  const finished = many(2, {}, "done");
  const idle = many(11, {}, "idle");
  const lost = many(1, { unreachable: true }, "lost");
  const got = cards(draw([...lost, ...idle, ...finished], { finished: (s) => s.id.startsWith("done") }));
  assert.equal(got.length, 12);
  assert.ok(finished.every((s) => got.includes(s.id)), got.join());
  assert.ok(!got.includes("lost00"), got.join());
});

test("1 the chosen session past twelve has one more card and takes no other's", () => {
  const all = many(14);
  const got = cards(draw(all, { chosen: key(all[13]!) }));
  assert.equal(got.length, 13);
  assert.ok(got.includes("s11") && got.includes("s13"), got.join());
});

test("2 the folded line has one count per state, in GPUI's order", () => {
  const finished = many(13, {}, "done");
  const idle = many(2, {}, "idle");
  const lost = many(1, { unreachable: true }, "lost");
  const { text } = draw([...lost, ...idle, ...finished], { finished: (s) => s.id.startsWith("done") });
  assert.match(text, /1 finished, 2 idle, 1 not reachable {2}Show/);
});

test("2 the folded line has a dot per session up to 40% of the line", () => {
  const all = many(60);
  const { text } = draw(all, { width: 80 });
  const line = text.split("\n").find((l) => l.includes("Show"))!;
  // 80 columns less the spine and the box's two frames: 74 inside.
  assert.equal(line.match(/○/g)!.length, Math.floor(74 * 0.4), line);
});

test("2 every session a search finds is a card", () => {
  const all = many(15);
  const got = cards(draw(all, { query: "s" }));
  assert.equal(got.length, 15);
});

test("2 sessions that wrote to each other keep their cards with nobody chosen", () => {
  const all = many(15);
  all[14] = { ...all[14]!, messages: [{ from: { sessionId: "s14", label: null, machine: "pc" }, to: { sessionId: "s13", label: null, machine: "pc" }, text: "hi", at: 1 }] };
  const got = cards(draw(all));
  assert.ok(got.includes("s13") && got.includes("s14"), got.join());
  assert.equal(got.length, 12);
});

test("3 no card says you", () => {
  const h = open([session("web")], { cols: 100, current: "web" });
  assert.doesNotMatch(h.screen(), /\byou\b.*[╮┓]|web +you/);
});

test("3 a session whose state nobody published says idle, not when it was active", () => {
  const h = open([session("a", { state: "unknown", activeAt: 0 }), session("b", { state: "unknown", activeAt: Date.now() - 7_200_000 })], { cols: 100 });
  assert.match(h.screen(), /a-repo · ○ idle/);
  assert.match(h.screen(), /b-repo · ○ idle/);
  assert.doesNotMatch(h.screen(), /state not published|active \d|active just now/);
});

test("3 background work with no subagent is working", () => {
  const h = open([session("job", { state: "waiting" })], { cols: 100 });
  assert.match(h.screen(), /job-repo · ◆ working/);
  assert.doesNotMatch(h.screen(), /background work running/);
});

test("3 a lost machine and its sessions are not reachable, with no last seen and no line of the command", () => {
  const lostOne = { ...off("laptop"), reason: "}" };
  const h = open([session("far", { machine: "laptop", unreachable: true, state: "working" })], { cols: 100, machines: [machine("pc"), lostOne] });
  const screen = h.screen();
  assert.match(screen, /laptop {2}1 session · not reachable/);
  assert.match(screen, /far-repo · ○ not reachable/);
  assert.doesNotMatch(screen, /last seen|off or unreachable/);
  assert.ok(!screen.split("\n").some((l) => /│ +\} +│/.test(l)), screen);
  const empty = open([], { cols: 100, machines: [machine("pc"), lostOne] }).screen();
  assert.ok(!empty.split("\n").some((l) => /│ +\} +│/.test(l)), empty);
});

test("3 an incompatible machine reads not reachable, and why is told apart", () => {
  const old = machine("server-b", { status: "incompatible", reason: "it speaks protocol version 9, this side 1" });
  const h = open([session("a")], { cols: 100, machines: [machine("pc"), old] });
  assert.match(h.screen(), /server-b {2}0 sessions · not reachable/);
  assert.doesNotMatch(h.screen(), /incompatible version|protocol version/);
  assert.deepEqual(machineNotes([machine("pc"), old]), ["server-b: incompatible version (it speaks protocol version 9, this side 1)"]);
});

test("4 two projects with the same folder name say which folder", () => {
  const h = open([
    session("one", { project: { cwd: "/work/client-a/api", branch: null, dirty: 0 } }),
    session("two", { project: { cwd: "/work/client-b/api", branch: null, dirty: 0 } }),
    session("same", { project: { cwd: "/work/client-b/api", branch: null, dirty: 0 } }),
    session("far", { machine: "laptop", project: { cwd: "/elsewhere/api", branch: null, dirty: 0 } }),
  ], { cols: 120, machines: [machine("pc"), machine("laptop")] });
  const screen = h.screen();
  assert.match(screen, /api \(client-a\) · /);
  assert.match(screen, /api \(client-b\) · /);
  // Alone on its machine, it needs none.
  assert.match(screen, /│ api · /);
});

test("5 another machine's header says its system when it told one", () => {
  const machines = [machine("pc"), machine("mac", { platform: "darwin" }), machine("old")];
  const screen = open([session("a")], { cols: 100, machines }).screen();
  assert.match(screen, /mac {2}macOS, 0 sessions/);
  assert.match(screen, /old {2}0 sessions/);
});

test("6 subagents start level across a row", () => {
  const tall = session("tall", { subagents: [subagent("one")], tasks: { items: [{ id: 1, title: "do it", state: "in_progress", note: null }], done: 0, total: 1, open: 1, current: "do it" } });
  const short = session("short", { subagents: [subagent("two")] });
  const layout = draw([tall, short]);
  const rows = layout.spots.filter((s) => s.agent).map((s) => s.y);
  assert.equal(rows[0], rows[1], layout.text);
  const heads = layout.spots.filter((s) => s.session && !s.agent && !s.more).map((s) => s.height);
  assert.equal(heads[0], heads[1], layout.text);
});

test("6 a subagent shows its task when it was published, else its step", () => {
  const to = { sessionId: null, label: "explore" };
  const from = { sessionId: "s", label: null, machine: "pc" };
  const s = session("s", {
    subagents: [subagent("explore", { step: "reading files" }), subagent("review", { step: "running tests" })],
    messages: [{ from, to, text: "Map the **parser**", at: 1, subagent: { kind: "task", direction: "to", taskId: "explore" } }],
  });
  const { text } = draw([s]);
  assert.match(text, /Map the parser/);
  assert.doesNotMatch(text, /reading files/);
  assert.match(text, /running tests/);
});

test("6 a step that only repeats the state is not shown", () => {
  const s = session("s", { subagents: [subagent("build", { state: "in_progress", step: "in progress" })] });
  assert.doesNotMatch(draw([s]).text, /in progress/);
});

test("6 a card's subagents can be hidden, leaving how many they are", () => {
  const s = session("s", { subagents: [subagent("one"), subagent("two")] });
  const open = draw([s], { hidden: new Set() });
  assert.match(open.text, /▾/);
  assert.equal(open.hiders.length, 1);
  const { x, y } = open.hiders[0]!;
  assert.equal(stripTerminalSequences(open.lines[y]!)[x], "▾", open.text);
  const gone = draw([s], { hidden: new Set([key(s)]) });
  assert.match(gone.text, /▸[\s\S]*2 subagents/);
  assert.doesNotMatch(gone.text, / One | Two /);
  assert.equal(gone.spots.filter((spot) => spot.agent).length, 0);
  assert.equal(gone.spots.filter((spot) => spot.more).length, 1);
  // A search looks for them, so it hides none.
  assert.match(draw([s], { hidden: new Set([key(s)]), query: "one" }).text, / One /);
  // Without the option there is no control.
  assert.doesNotMatch(draw([s]).text, /▾|▸/);
});

test("7 a reply has its own colour on a card", () => {
  const to = (id: string, at: number, text: string) => ({ from: { sessionId: null, label: "peer" }, to: { sessionId: id, label: null, machine: "pc" }, text, at });
  const s = session("s", { messages: [to("s", 2, "answer")] });
  const asked = session("t", { messages: [{ from: { sessionId: "s", label: null, machine: "pc" }, to: { sessionId: "t", label: null, machine: "pc" }, text: "word", at: 1 }] });
  const back = session("s", { messages: [{ from: { sessionId: "t", label: null, machine: "pc" }, to: { sessionId: "s", label: null, machine: "pc" }, text: "word", at: 2 }] });
  // In one column the card says it.
  const colour = (all: SessionView[], text: string) => layoutMap(all, options(all, { paint: coloured, width: 60 })).lines.find((l) => l.includes(text))!.match(new RegExp(`\\x1b_(\\w+)\\x07[^\\x1b]*${text}`))![1];
  assert.equal(colour([s], "answer"), "mdLink");
  assert.equal(colour([asked, back], "← t: word"), "borderAccent");
});

test("7 a message is read without its markdown marks", () => {
  const s = session("s", { messages: [{ from: { sessionId: null, label: "peer" }, to: { sessionId: "s", label: null, machine: "pc" }, text: "## **All** `tests` of [snake_case_it](http://x) _pass_", at: 1 }] });
  assert.match(draw([s], { width: 60 }).text, /All tests of snake_case_it pass/);
  const lit = draw([s], { width: 60, notes: [{ id: 1, on: { session: key(s) }, from: null, to: { session: key(s) }, head: "From peer", title: "peer → s", text: "bold", kind: "message" }] });
  assert.match(lit.text, /▌From peer[^\n]*\n[^\n]*▌bold/);
});

test("8 the light of someone off screen goes to the edge", () => {
  const all = many(6, { state: "working" });
  const to = all[5]!;
  const window = { top: 0, bottom: 8 };
  const layout = draw(all, { width: 60, window, lights: [{ from: "field", to: { session: key(to) }, travelled: 0.55, kind: "message" }] });
  const card = layout.spots.find((s) => s.session?.id === to.id)!;
  assert.ok(card.y > window.bottom, "the card must be out of the window");
  const dots = layout.lines.flatMap((l, y) => (stripTerminalSequences(l).startsWith("●") ? [y] : []));
  assert.ok(dots.length === 1 && dots[0]! >= window.bottom - 2 && dots[0]! < window.bottom, `${dots}\n${layout.text}`);
});

test("8 the line reaches the box of a single machine from the top of the map", () => {
  const { text, lines } = draw([session("a")]);
  assert.ok(stripTerminalSequences(lines[0]!).startsWith("│"), text);
  assert.ok(visibleWidth(lines[0]!) <= 120);
});

test("9 a session just written to is working until its feed moves", () => {
  const s = session("s", { state: "idle", activeAt: 1 });
  const written = new Map([[key(s), feedStamp(s)]]);
  assert.match(draw([s], { written }).text, /s-repo · ● working/);
  assert.match(draw([{ ...s, updatedAt: 2 }], { written }).text, /s-repo · ○ idle/);
  assert.match(draw([s]).text, /s-repo · ○ idle/);
});
