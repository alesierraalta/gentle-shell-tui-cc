// The curves between sessions and machines, and their lights, as GPUI's traffic.rs draws them (T20).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExchangeView, SessionView } from "../../src/protocol/index.ts";
import { LightQueue, linkMessages } from "../../src/command-center/links.ts";
import { layoutMap, type Light, type MapOptions } from "../../src/command-center/map.ts";
import { sessionKey } from "../../src/protocol/sessions.ts";
import { KEY, open } from "./harness.ts";
import { machine, on } from "./fleet-fixtures.ts";
import { ROLE } from "../../src/command-center/text.ts";

const START = 1_800_000_000_000;
const PLAIN = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
const MACHINES = [machine("pc"), machine("laptop"), machine("server-b")];
const at = (id: string, machineName: string) => ({ sessionId: id, label: null, machine: machineName });
/** `"pc/aaa"` to `"laptop/bbb"`, the n-th message of the fleet. */
const note = (from: string, to: string, n: number): ExchangeView => {
  const [a, b] = [from.split("/"), to.split("/")];
  return { from: at(a[1]!, a[0]!), to: at(b[1]!, b[0]!), text: "hi", at: START + n };
};
/** Sessions `machine/id` with the messages each pair says, recorded at the recipient. */
function fleet(ids: string[], pairs: Array<[string, string]>): SessionView[] {
  return ids.map((full) => {
    const [name, id] = full.split("/") as [string, string];
    return on(name, id, { messages: pairs.flatMap(([from, to], n) => (to === full ? [note(from, to, n)] : [])) });
  });
}

/** Marks what is painted in a message's colours, which no frame has: the cells of the ways. */
const MARK = { fg: (color: string, text: string) => (["mdLink", "success", "error", ROLE.reply].includes(color) ? `\x1b[34m${text}\x1b[39m` : text), bold: (text: string) => text };
type Options = { width?: number; chosen?: string | null; lights?: Light[]; paint?: typeof PLAIN };
function draw(sessions: SessionView[], { width = 120, chosen = null, lights = [], paint = PLAIN }: Options = {}) {
  const options: MapOptions = {
    width, paint, selected: null, unfolded: new Set(), current: null, machine: "pc", queue: [], machines: MACHINES,
    expanded: new Set(), all: sessions, chosen: chosen === null ? null : sessionKey({ machine: chosen.split("/")[0]!, id: chosen.split("/")[1]! }),
    query: "", boxed: true, faded: false, lights,
  };
  return layoutMap(sessions, options);
}

const MOVES = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;
const HEADS: Record<string, number> = { "▸": 0, "▼": 1, "◂": 2, "▲": 3 };
/** For each bend, the direction out of it with the direction into it. */
const BENDS: Record<string, Record<number, number>> = { "╮": { 1: 0, 2: 3 }, "╯": { 3: 0, 2: 1 }, "╭": { 1: 2, 0: 3 }, "╰": { 3: 2, 0: 1 } };

// The dots are the background (map.rs `dots`): a way runs over them, never over words.
const BOXES = /(?<![^ \n])·(?![^ \n])|[─│╭╮╰╯┼▸◂▾▴├┤┬┏┓┗┛━┃┳╴ ]/g;
/** The character of each column of a marked line, and whether it is marked. */
function cellsOf(line: string): Array<{ char: string; marked: boolean }> {
  const cells: Array<{ char: string; marked: boolean }> = [];
  let marked = false;
  for (const [part, code] of line.matchAll(/\x1b\[(34|39)m|./gu)) {
    if (code) marked = code === "34";
    else cells.push({ char: part, marked });
  }
  return cells;
}

/**
 * Follows every curve of `chosen` backwards from its head, through the cells in its colour, to the frame it left.
 * Fails on a piece no way leads through, on a cell two ways run along, and on one written over text or the spine.
 */
function curves(sessions: SessionView[], chosen: string, width = 120) {
  const map = draw(sessions, { width, chosen, paint: MARK });
  const screen = draw(sessions, { width, chosen }).lines.join("\n");
  const after = map.lines.map(cellsOf);
  assert.ok(after.every((row) => row.length <= width), screen);
  // Nothing runs above the first machine's box.
  assert.ok(map.lines.slice(0, map.lines.findIndex((line) => /╴╭/.test(line))).every((line) => !line.includes("\x1b[34m")), screen);
  const added = new Map<string, string>();
  after.forEach((row, y) => row.forEach(({ char, marked }, x) => {
    if (!marked || !/^[─│╭╮╰╯┼▸◂▼▲]$/.test(char)) return;
    // The border of a joined card takes its way's colour; only a head may stand on it.
    const rim = map.spots.some((s) => s.session && s.agent === undefined && x >= s.x && x < s.x + s.width && y >= s.y && y < s.y + s.height && (x === s.x || x === s.x + s.width - 1 || y === s.y || y === s.y + s.height - 1));
    if (rim && !(char in HEADS)) return;
    assert.ok(x > 2, `over the spine at ${x},${y}\n${screen}`);
    assert.ok(rim || !map.spots.some((s) => s.session && x >= s.x && x < s.x + s.width && y >= s.y && y < s.y + s.height), `over a card at ${x},${y}\n${screen}`);
    added.set(`${x},${y}`, char);
  }));
  // Every word of the map as told to nobody is still there: no way took its place.
  const words = (text: string) => text.replace(BOXES, "").replace(/\n+/g, "\n");
  const quiet = draw(sessions.map((s) => ({ ...s, messages: [] })), { width, chosen }).lines.join("\n");
  // A way says in words what it is; those cells are part of it, over nothing of the map.
  const unmarked = after.map((row) => row.map((c) => (c.marked ? "─" : c.char)).join("")).join("\n");
  assert.equal(words(unmarked), words(quiet), screen);
  const used = new Map<string, number>();
  const cardAt = (x: number, y: number) => map.spots.find((s) => s.session && s.agent === undefined && x >= s.x && x < s.x + s.width && y >= s.y && y < s.y + s.height);
  const endAt = (x: number, y: number) => {
    const card = cardAt(x, y);
    if (card) return `${card.machine}/${card.session!.id}`;
    const box = [...after[y]!.map((c) => c.char).join("").matchAll(/[╭╰]/g)].length;
    assert.ok(box > 0, `a way ends in the air at ${x},${y}\n${screen}`);
    let title = y;
    while (title >= 0 && !/^[├╰]╴╭/.test(screen.split("\n")[title]!)) title--;
    return MACHINES.find((m) => screen.split("\n")[title]!.includes(m.local ? "This computer" : m.name))!.name;
  };
  const ways: Array<{ from: string; to: string; cells: string[] }> = [];
  for (const [key, char] of added) {
    let out = HEADS[char];
    if (out === undefined) continue;
    let [x, y] = key.split(",").map(Number) as [number, number];
    // On a border the head is part of what it points at; beside one it touches it.
    const to = cardAt(x, y) || (out % 2 === 1 && /[╭╰]/.test(after[y]!.map((c) => c.char).join(""))) ? endAt(x, y) : endAt(x + MOVES[out]![0], y + MOVES[out]![1]);
    const cells = [key];
    used.set(key, (used.get(key) ?? 0) + 2);
    for (;;) {
      const px: number = x - MOVES[out]![0];
      const py: number = y - MOVES[out]![1];
      const under: { char: string; marked: boolean } = after[py]![px]!;
      if (under.marked && /^[┬┴]$/.test(under.char)) { ways.push({ from: endAt(px, py), to, cells }); break; }
      const said: boolean = under.marked && !/^[─│╭╮╰╯┼▸◂▼▲]$/.test(under.char) && !cardAt(px, py);
      const glyph: string | undefined = said ? "─" : added.get(`${px},${py}`);
      if (glyph === undefined) { ways.push({ from: endAt(px, py), to, cells }); break; }
      const into: number | undefined = glyph === "┼" ? out : glyph === "─" ? (out % 2 === 0 ? out : undefined) : glyph === "│" ? (out % 2 === 1 ? out : undefined) : BENDS[glyph]?.[out];
      assert.ok(into !== undefined, `broken at ${px},${py} (${glyph})\n${screen}`);
      [x, y, out] = [px, py, into!];
      cells.push(`${x},${y}`);
      used.set(`${x},${y}`, (used.get(`${x},${y}`) ?? 0) + (glyph === "┼" ? 1 : 2));
      assert.ok(cells.length < 2000);
    }
  }
  for (const [key, char] of added) {
    assert.ok(used.has(key), `a loose "${char}" at ${key}\n${screen}`);
    assert.ok(used.get(key)! <= 2, `two ways run along ${key}\n${screen}`);
  }
  const bends = (w: { cells: string[] }) => w.cells.filter((key) => /[╭╮╰╯]/.test(added.get(key) ?? "")).length;
  return { ways, told: ways.map((w) => `${w.from} > ${w.to}`).sort(), screen, added, bends, map };
}

/** Each pair as an answer to the other way, which begins no exchange: all of them stay with either one chosen. */
const answers = (pairs: Array<[string, string]>): Array<[string, string]> => [...pairs.map(([from, to]): [string, string] => [to, from]), ...pairs];

const THREE = fleet(["pc/aaa", "laptop/bbb", "server-b/ccc"], answers([["pc/aaa", "laptop/bbb"], ["server-b/ccc", "pc/aaa"], ["laptop/bbb", "server-b/ccc"]]));

test("between machines, each curve is followed from its sender to its head, over nothing", () => {
  for (const width of [80, 100, 150]) {
    assert.deepEqual(curves(THREE, "pc/aaa", width).told, ["pc/aaa > laptop/bbb", "server-b/ccc > pc/aaa"], `${width}`);
    assert.deepEqual(curves(THREE, "laptop/bbb", width).told, ["laptop/bbb > server-b/ccc", "pc/aaa > laptop/bbb"], `${width}`);
  }
});

const ROWS = ["pc/aaa", "pc/bbb", "pc/ccc", "pc/ddd", "pc/eee", "laptop/fff", "server-b/ggg"];
const SIX = fleet(ROWS, answers(ROWS.slice(1).map((other, i): [string, string] => (i % 2 ? [other, "pc/aaa"] : ["pc/aaa", other]))));

test("six curves from one card each keep a lane of their own, in its row, to the next one and to two machines", () => {
  const { told, screen } = curves(SIX, "pc/aaa", 150);
  assert.deepEqual(told, ["pc/aaa > laptop/fff", "pc/aaa > pc/bbb", "pc/aaa > pc/ddd", "pc/ccc > pc/aaa", "pc/eee > pc/aaa", "server-b/ggg > pc/aaa"], screen);
});

const GRID = ["pc/aaa", "pc/bbb", "pc/ccc", "pc/ddd", "pc/eee", "pc/fff"];
/** The map's three columns: aaa bbb ccc over ddd eee fff. */
const card = (found: ReturnType<typeof curves>, id: string) => found.map.spots.find((s) => s.session?.id === id && s.agent === undefined)!;
const only = (found: ReturnType<typeof curves>) => {
  assert.equal(found.ways.length, 1, found.screen);
  const [way] = found.ways;
  const at = (key: string) => key.split(",").map(Number) as [number, number];
  return { way: way!, head: at(way!.cells[0]!), tail: at(way!.cells.at(-1)!), headGlyph: found.added.get(way!.cells[0]!) };
};

test("to the row below, it leaves the bottom edge and puts its head on the target's top border, never by the margin", () => {
  const found = curves(fleet(GRID, [["pc/ccc", "pc/ddd"]]), "pc/ccc", 150);
  const { way, head, tail, headGlyph } = only(found);
  const [from, to] = [card(found, "ccc"), card(found, "ddd")];
  assert.equal(headGlyph, "▼", found.screen);
  assert.equal(head[1], to.y, found.screen);
  assert.ok(head[0] > to.x && head[0] < to.x + to.width - 1, found.screen);
  assert.equal(tail[1], from.y + from.height, found.screen);
  assert.ok(way.cells.every((key) => Number(key.split(",")[0]) >= to.x), found.screen);
  assert.ok(found.bends(way) <= 2, found.screen);
});

test("one way's start does not wall off the room under a card: the others still come straight to it", () => {
  const sessions = fleet(["pc/api", "pc/docs", "pc/tests", "pc/web", "laptop/build", "server-b/deploy"], [["pc/api", "pc/web"], ["pc/docs", "pc/api"], ["pc/api", "laptop/build"], ["server-b/deploy", "pc/api"]]);
  const found = curves(sessions, "pc/api", 101);
  const way = found.ways.find((w) => w.from === "server-b/deploy")!;
  assert.equal(found.added.get(way.cells[0]!), "▲", found.screen);
});

test("the chosen card takes a head on its heavy border too", () => {
  const sessions = fleet(GRID, [["pc/ddd", "pc/aaa"]]);
  const options = { ...draw(sessions, { width: 150 }) };
  const at = options.spots.find((s) => s.session?.id === "aaa")!;
  const selected = layoutMap(sessions, {
    width: 150, paint: PLAIN, selected: `s:${sessionKey({ machine: "pc", id: "aaa" })}`, unfolded: new Set(), current: null, machine: "pc", queue: [], machines: MACHINES,
    expanded: new Set(), all: sessions, chosen: sessionKey({ machine: "pc", id: "aaa" }), query: "", boxed: true, faded: false, lights: [],
  }).lines;
  assert.match(selected[at.y + at.height - 1]!, /┗━*▲/, selected.join("\n"));
});

test("to the row above, it leaves the top edge and puts its head on the target's bottom border", () => {
  const found = curves(fleet(GRID, [["pc/fff", "pc/aaa"]]), "pc/fff", 150);
  const { way, head, tail, headGlyph } = only(found);
  const [from, to] = [card(found, "fff"), card(found, "aaa")];
  assert.equal(headGlyph, "▲", found.screen);
  assert.equal(head[1], to.y + to.height - 1, found.screen);
  assert.equal(tail[1], from.y - 1, found.screen);
  assert.ok(found.bends(way) <= 2, found.screen);
});

test("two cards side by side are joined straight between their facing sides, however newer the farther pairs are", () => {
  const sessions = fleet(["pc/aaa", "pc/bbb", "laptop/ccc", "server-b/ddd"], answers([["pc/bbb", "pc/aaa"], ["pc/aaa", "laptop/ccc"], ["server-b/ddd", "pc/aaa"]]));
  const found = curves(sessions, "pc/aaa", 150);
  const way = found.ways.find((w) => w.from === "pc/bbb")!;
  assert.equal(found.bends(way), 0, found.screen);
  assert.equal(found.added.get(way.cells[0]!), "◂", found.screen);
});

test("the joined card takes the line's colour and the line says who and what", () => {
  const sessions = fleet(GRID, [["pc/ccc", "pc/ddd"]]);
  sessions[3]!.messages = sessions[3]!.messages.map((m) => ({ ...m, text: "rebase on main" }));
  const found = curves(sessions, "pc/ccc", 150);
  assert.match(found.screen, /→ ddd: rebase on main/);
  const marked = draw(sessions, { width: 150, chosen: "pc/ccc", paint: MARK }).lines;
  const other = card(found, "ddd");
  assert.ok(cellsOf(marked[other.y]!)[other.x]!.marked, found.screen);
  assert.ok(!cellsOf(marked[card(found, "eee").y]!)[card(found, "eee").x]!.marked);
  assert.match(curves(sessions, "pc/ddd", 150).screen, /← ccc: rebase on main/);
});

test("where there is no room for all, the oldest pairs yield first, whole", () => {
  for (const width of [80, 100]) {
    const { told, screen } = curves(SIX, "pc/aaa", width);
    assert.ok(told.length >= 1, screen);
    // The newest pair is never the one that yields.
    assert.ok(told.includes("server-b/ggg > pc/aaa"), screen);
  }
});

test("a message only one end told goes to the edge of its machine's box, and comes from it", () => {
  for (const [from, to, told] of [[null, "bbb", "pc > laptop/bbb"], ["aaa", null, "pc/aaa > laptop"]] as const) {
    const message: ExchangeView = {
      from: from ? at(from, "pc") : { sessionId: null, label: "agent", machine: "pc" },
      to: to ? at(to, "laptop") : { sessionId: null, label: null, machine: "laptop" },
      text: "across", at: START,
    };
    const sessions = [on("pc", "aaa", from ? { messages: [message] } : {}), on("laptop", "bbb", to ? { messages: [message] } : {})];
    const found = curves(sessions, from ? "pc/aaa" : "laptop/bbb", 150);
    assert.deepEqual(found.told, [told], found.screen);
  }
});

test("a light between two sessions goes along the way of their curve", () => {
  const { added } = curves(THREE, "pc/aaa", 150);
  const key = (id: string, name: string) => sessionKey({ machine: name, id });
  const light: Light = { from: { session: key("aaa", "pc") }, to: { session: key("bbb", "laptop") }, travelled: 0.5, kind: "message" };
  const dots = (chosen: string | null) => draw(THREE, { width: 150, chosen, lights: [light], paint: MARK }).lines.flatMap((line, y) =>
    cellsOf(line).flatMap(({ char, marked }, x) => (marked && char === "●" ? [`${x},${y}`] : [])));
  assert.equal(dots("pc/aaa").length, 1);
  assert.ok(added.has(dots("pc/aaa")[0]!));
  // With nobody chosen there is no curve, and the light still goes.
  assert.equal(dots(null).length, 1);
});

test("one light moves at a time on a line, what comes meanwhile goes together after it, four on the map", () => {
  const queue = new LightQueue<string>();
  const on = (now: number) => queue.step(now).map((l) => [l.told, l.count, l.start]);
  queue.tell("a-b", "a", "b", "one", 0);
  on(0);
  queue.tell("a-b", "a", "b", "two", 100);
  queue.tell("a-b", "a", "b", "three", 200);
  assert.deepEqual(on(200), [["one", 1, 0]]);
  // The first one's shine is over: the rest goes as one; the first stays while its trail does.
  assert.deepEqual(on(920), [["one", 1, 0], ["three", 2, 920]]);
  assert.deepEqual(on(2100), [["three", 2, 920]]);
  const full = new LightQueue<string>();
  for (const line of ["a", "b", "c", "d", "e"]) full.tell(line, "x", line, line, 0);
  assert.deepEqual(full.step(0).map((l) => l.told), ["a", "b", "c", "d"]);
  assert.equal(full.next(0), 920);
  assert.ok(full.step(920).some((l) => l.told === "e"));
});

test("a light that waited over two seconds is only written, and a quiet queue asks for no frame", () => {
  const queue = new LightQueue<string>();
  queue.tell("a", "x", "a", "late", 0);
  assert.deepEqual(queue.step(2000), []);
  assert.equal(queue.next(2000), null);
});

const ssh = (from: string, fromMachine: string, host: string): ExchangeView =>
  ({ from: { sessionId: from, label: null }, to: { sessionId: null, label: host, host }, text: `ssh ${host}`, at: START, ssh: true });

test("an ssh reaches the box of another configured machine, and says nothing anywhere else", () => {
  const sessions = [on("pc", "aaa", { messages: [ssh("aaa", "pc", "laptop"), ssh("aaa", "pc", "pc"), ssh("aaa", "pc", "elsewhere")] }), on("laptop", "bbb")];
  const texts = (machines: string[]) => linkMessages(sessions, machines, "pc").flatMap((s) => s.messages.map((m) => m.text));
  assert.deepEqual(texts(["pc", "laptop"]), ["ssh laptop"]);
  assert.deepEqual(texts([]), []);
  const linked = linkMessages(sessions, ["pc", "laptop"], "pc");
  const found = curves(linked, "pc/aaa", 150);
  assert.deepEqual(found.told, ["pc/aaa > laptop"], found.screen);
});

test("with six curves and four lights: no redraw when idle, few while they travel", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
  const idle = (sessions: SessionView[]) => sessions.map((s) => ({ ...s, state: "idle" as const }));
  const quiet = idle(fleet(ROWS, []));
  const h = open(idle(SIX), { machines: MACHINES, cols: 200, rows: 60 });
  h.press("\t", KEY.enter);
  h.lines();
  t.mock.timers.tick(400);
  assert.match(h.screen(), /[▸◂▲▼]/);
  h.lines();
  let before = h.state.renders;
  for (let spent = 0; spent < 10_000; spent += 100) t.mock.timers.tick(100);
  assert.equal(h.state.renders, before);
  h.update(quiet);
  h.lines();
  h.update(idle(fleet(ROWS, [["pc/aaa", "pc/bbb"], ["pc/aaa", "pc/ccc"], ["pc/aaa", "pc/ddd"], ["pc/aaa", "pc/eee"]])).map((s) => ({ ...s, messages: s.messages.map((m) => ({ ...m, at: START + 20_000 })) })));
  h.lines();
  before = h.state.renders;
  for (let spent = 0; spent < 700; spent += 100) {
    const asked = h.state.renders;
    t.mock.timers.tick(100);
    if (h.state.renders > asked) h.lines();
  }
  assert.ok((h.state.renders - before) / 0.7 <= 6, `${h.state.renders - before}`);
  h.center.dispose();
});

test("T6/S6: a way from a machine box joins its border with a junction at 80x24 and 160x45, box below and above", () => {
  for (const width of [80, 160]) {
    // Box below (laptop) -> chosen card above (pc/aaa)
    {
      const message: ExchangeView = {
        from: { sessionId: null, label: "agent", machine: "laptop" },
        to: at("aaa", "pc"),
        text: "Received",
        at: START,
      };
      const sessions = [on("pc", "aaa", { messages: [message] }), on("laptop", "bbb")];
      const map = draw(sessions, { width, chosen: "pc/aaa", paint: MARK });
      const rows = map.lines.map(cellsOf);
      const laptopTop = map.lines.findIndex((line) => /╴╭.*laptop/.test(line));
      assert.ok(laptopTop > 0, `laptop top not found at width=${width}`);
      const borderRow = rows[laptopTop]!;
      const junctions = borderRow.flatMap((cell, x) => (cell.marked && cell.char === "┴" ? [x] : []));
      assert.equal(junctions.length, 1, `expected ┴ junction on laptop top border at width=${width}\n${map.lines.join("\n")}`);
      // The row directly above the junction must connect (no blank gap).
      const aboveCell = rows[laptopTop - 1]![junctions[0]!]!;
      assert.ok(aboveCell.marked && /^[│╭╮╰╯┼▲]$/.test(aboveCell.char), `blank or disconnected above ┴ at width=${width}: ${JSON.stringify(aboveCell)}\n${map.lines.join("\n")}`);
      // Title on that border is untouched.
      assert.ok(draw(sessions, { width, chosen: "pc/aaa" }).lines[laptopTop]!.includes("laptop"), `title overwritten at width=${width}`);
    }
    // Box above (pc) -> chosen card below (laptop/bbb)
    {
      const message: ExchangeView = {
        from: { sessionId: null, label: "agent", machine: "pc" },
        to: at("bbb", "laptop"),
        text: "Received",
        at: START,
      };
      const sessions = [on("pc", "aaa"), on("laptop", "bbb", { messages: [message] })];
      const map = draw(sessions, { width, chosen: "laptop/bbb", paint: MARK });
      const rows = map.lines.map(cellsOf);
      const pcTop = map.lines.findIndex((line) => /╴╭.*This computer/.test(line));
      const laptopTop = map.lines.findIndex((line) => /╴╭.*laptop/.test(line));
      const pcBottom = rows.findIndex((row, y) => y > pcTop && y < laptopTop && row[2]?.char === "╰");
      assert.ok(pcBottom > pcTop, `pc bottom not found at width=${width}`);
      const borderRow = rows[pcBottom]!;
      const junctions = borderRow.flatMap((cell, x) => (cell.marked && cell.char === "┬" ? [x] : []));
      assert.equal(junctions.length, 1, `expected ┬ junction on pc bottom border at width=${width}\n${map.lines.join("\n")}`);
      const belowCell = rows[pcBottom + 1]![junctions[0]!]!;
      assert.ok(belowCell.marked && /^[│╭╮╰╯┼▼]$/.test(belowCell.char), `blank or disconnected below ┬ at width=${width}: ${JSON.stringify(belowCell)}\n${map.lines.join("\n")}`);
    }
  }
});

test("T6/S6: a way to a machine box keeps its head on the border, and crossings over other boxes stay ┼", () => {
  for (const width of [80, 160]) {
    const message: ExchangeView = {
      from: at("aaa", "pc"),
      to: { sessionId: null, label: null, machine: "server-b" },
      text: "across",
      at: START,
    };
    const sessions = [on("pc", "aaa", { messages: [message] }), on("laptop", "bbb"), on("server-b", "ccc")];
    const map = draw(sessions, { width, chosen: "pc/aaa", paint: MARK });
    const rows = map.lines.map(cellsOf);
    const serverBTop = map.lines.findIndex((line) => /╴╭.*server-b/.test(line));
    const heads = rows[serverBTop]!.filter((c) => c.marked && c.char === "▼");
    assert.equal(heads.length, 1, `expected ▼ head on server-b top border at width=${width}\n${map.lines.join("\n")}`);
    // Crossing over laptop's borders stays ┼.
    const crossings = map.lines.join("\n").match(/┼/g) ?? [];
    assert.ok(crossings.length >= 2, `expected crossings over laptop box at width=${width}\n${map.lines.join("\n")}`);
  }
});

test("T6/S6: a light from a machine box joins its border and leaves nothing when cleared", () => {
  const key = (id: string, name: string) => sessionKey({ machine: name, id });
  const sessions = [on("pc", "aaa"), on("laptop", "bbb")];
  const options = (lights: Light[], win?: { top: number; bottom: number }): MapOptions => ({
    width: 80, paint: MARK, selected: null, unfolded: new Set(), current: null, machine: "pc", queue: [], machines: MACHINES,
    expanded: new Set(), all: sessions, chosen: null, query: "", boxed: true, faded: false, lights,
    ...(win ? { window: win } : {}),
  });
  // Light starting from laptop box (below) -> pc/aaa (above)
  const lightStart: Light = { from: { box: "laptop" }, to: { session: key("aaa", "pc") }, travelled: 0.01, kind: "message", trail: 0 };
  const mapStart = layoutMap(sessions, options([lightStart]));
  const rowsStart = mapStart.lines.map(cellsOf);
  const laptopTop = mapStart.lines.findIndex((line) => /╴╭.*laptop/.test(line));
  assert.ok(rowsStart[laptopTop]!.some((c) => c.marked && /^[●•·┊┈┬┴]$/.test(c.char)), `expected light to touch laptop top border\n${mapStart.lines.join("\n")}`);
  // When finished/cleared nothing stays on the laptop top border.
  const mapDone = layoutMap(sessions, options([{ ...lightStart, travelled: 1, trail: 1 }]));
  const rowsDone = mapDone.lines.map(cellsOf);
  assert.ok(!rowsDone[laptopTop]!.some((c) => c.marked && /^[●•·┊┈┬┴]$/.test(c.char)), `expected nothing left on laptop top border after trail clears`);
});
