import assert from "node:assert/strict";
import { test } from "node:test";
import { renderDiagram } from "../../src/diagram/render.ts";
import { parseDiagram } from "../../src/diagram/spec.ts";
import { open } from "./harness.ts";

const GROUPED = {
  groups: [{ id: "m", label: "This machine" }],
  nodes: [{ id: "you", label: "You", kind: "client" }, { id: "cc", label: "Command Center", group: "m" }],
  edges: [{ from: "you", to: "cc", label: "types a request" }],
};
const CHAIN = { nodes: [..."abcdefgh"].map((id) => ({ id, label: `Box ${id}` })), edges: [..."abcdefg"].map((id, i) => ({ from: id, to: "bcdefgh"[i]! })) };

/** The canvas rows, without header, details and status. */
const canvas = (lines: string[]) => lines.slice(1, -2);
function margins(lines: string[]) {
  const rows = canvas(lines).map((l) => l.replaceAll("·", " "));
  const used = rows.flatMap((l, y) => (l.trim() ? [{ y, from: l.length - l.trimStart().length, to: l.trimEnd().length }] : []));
  return { top: used[0]!.y, bottom: rows.length - 1 - used.at(-1)!.y, left: Math.min(...used.map((u) => u.from)), right: 120 - Math.max(...used.map((u) => u.to)) };
}

test("S17 a diagram that fits opens in the middle, groups and labels included", () => {
  const m = margins(open(GROUPED).lines());
  assert.ok(Math.abs(m.left - m.right) <= 1, JSON.stringify(m));
  assert.ok(Math.abs(m.top - m.bottom) <= 1, JSON.stringify(m));
});

test("S17 panning goes past the outer boxes until they reach the middle, and no further", () => {
  const h = open(CHAIN);
  h.lines();
  for (const [key, probe, check] of [
    ["K", "Box a", (_x: number, y: number) => y >= 12],
    ["J", "Box a", (_x: number, y: number) => y <= 16],
    ["H", "Box a", (x: number) => x >= 50],
    ["L", "Box h", (x: number) => x <= 70],
  ] as [string, string, (x: number, y: number) => boolean][]) {
    h.press("f");
    h.lines();
    for (let i = 0; i < 80; i += 1) h.press(key);
    const at = h.find(probe);
    assert.ok(check(at.x, at.y), `${key}: ${JSON.stringify(at)}\n${h.screen()}`);
    h.press("f");
  }
});

test("S17 a click after panning past the top keeps the view where the user left it", () => {
  const h = open(GROUPED);
  h.lines();
  h.press("K", "K");
  const before = h.find("Command Center");
  h.click("Command Center");
  assert.deepEqual(h.find("Command Center"), before);
});

test("S17 the minimap can bring the first box to the middle", () => {
  const h = open(CHAIN);
  const map = h.find("┌ map");
  h.mouse("press", { x: map.x + 1, y: map.y + 1 });
  h.mouse("release", { x: map.x + 1, y: map.y + 1 });
  assert.ok(h.find("Box a").x > 30, h.screen());
});

const drag = (h: ReturnType<typeof open>, text: string, dx: number, dy: number) => {
  const from = h.find(text);
  const to = { x: from.x + dx, y: from.y + dy };
  h.mouse("press", from);
  h.mouse("drag", to);
  h.mouse("release", to);
};

test("S17 the auto layout button drops the user's moves, keeps other edits, and undo brings them back", () => {
  const h = open(GROUPED);
  h.press("o", "o");
  h.lines();
  h.click("You");
  h.press("p", "\u001b[B", "\r");
  const clean = h.view.draft();
  drag(h, "You", 3, 6);
  h.lines();
  const dragged = h.view.draft()!;
  assert.notDeepEqual(dragged, clean);
  h.click("[auto layout]");
  assert.deepEqual(h.view.draft(), clean);
  h.press("u");
  const undone = h.view.draft()!;
  assert.deepEqual([undone.work, undone.history, undone.note], [dragged.work, dragged.history, dragged.note]);
});

test("S17 auto layout moves boxes the agent pinned, as moves, in one undoable step", () => {
  const pinned = { nodes: [{ id: "a", label: "First", x: 400, y: 320 }, { id: "b", label: "Second" }], edges: [{ from: "a", to: "b" }] };
  const h = open(pinned);
  h.lines();
  h.click("[auto layout]");
  const node = (id: string) => h.view.draft()?.work.nodes.find((n) => n.id === id);
  assert.ok(node("a")!.x! < 400 && node("a")!.y! < 320, JSON.stringify(h.view.draft()));
  assert.equal(node("b")!.x, undefined);
  h.lines();
  assert.equal(h.find("First").y, h.find("Second").y, h.screen());
  h.press("u");
  assert.equal(h.view.draft(), undefined);
});

test("S17 a locked diagram is not rearranged", () => {
  const h = open({ nodes: [{ id: "a", label: "First", x: 400, y: 320 }] });
  h.press("l");
  h.lines();
  h.click("[auto layout]");
  assert.equal(h.view.draft(), undefined);
});

const ERRAND = {
  nodes: [
    { id: "ask", label: "3. Check the open log", description: "Check the open team-chat logs. Press Enter without selecting one." },
    { id: "read", label: "4. Read the summary.", description: "In cc you see each active task and where their work overlaps." },
  ],
  edges: [{ from: "ask", to: "read" }],
};

/** What a box says, its wrapped lines joined back. */
const said = (lines: string[]) => {
  const cards = new Map<number, string>();
  for (const line of lines) for (const m of line.matchAll(/[│║┤├╟╢] ([^│║┌┐└┘╔╗╚╝┤├╟╢]*?) *(?=[│║┤├╟╢])/g)) cards.set(m.index, `${cards.get(m.index) ?? ""} ${m[1]}`);
  return [...cards.values()].join(" | ").replace(/\s+/g, " ");
};

test("S17 cards wrap their whole title and description, also on a screen too small for them", () => {
  for (const size of [{ width: 120, height: 30 }, { width: 50, height: 16 }]) {
    const h = open(ERRAND, {}, size);
    assert.ok(h.lines()[0]!.length > 0);
    assert.ok(!h.screen().includes("compact"), "full detail is not traded for fitting");
  }
  const text = said(open(ERRAND).lines());
  for (const node of ERRAND.nodes) for (const part of [node.label, node.description]) assert.ok(text.includes(part), `${part}\n${text}`);
});

test("S17 long titles, kinds and descriptions wrap at both detail levels", () => {
  const node = { id: "a", label: "A title that does not fit on a single row of its card", tech: "a technology name longer than the card is wide", description: "word ".repeat(40).trim() };
  const parsed = parseDiagram({ nodes: [node] });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  for (const level of ["full", "compact"] as const) {
    const text = said(renderDiagram(parsed.diagram, { level, width: 120 }).lines);
    assert.ok(text.includes(node.label), `${level}: ${text}`);
    assert.ok(!text.includes("…"), text);
    assert.equal(text.includes(node.tech), level === "full", text);
    assert.equal(text.includes(node.description), level === "full", text);
  }
});

test("S17 an 80 column screen keeps the auto layout button and the unsent count, and the whole help", () => {
  const h = open(GROUPED, {}, { width: 80, height: 24 });
  h.lines();
  drag(h, "You", 3, 4);
  assert.match(h.lines()[0]!, /1 unsent change.*\[auto layout\] \[export\] \[map\]/);
  h.click("[auto layout]");
  assert.equal(h.view.draft()?.work.nodes[0]!.x, undefined);
  h.press("?");
  assert.match(h.screen(), /auto layout[\s\S]*ctrl-wheel changes the detail/);
});
