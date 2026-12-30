import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { KEY, open, SPEC } from "./harness.ts";

const WIDE = {
  nodes: Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, label: `Node ${i}` })),
  edges: Array.from({ length: 11 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` })),
};
const MAP = /┌ map ─+┐/;
const corner = (ui: ReturnType<typeof open>) => ui.find("┌ map ");

test("a minimap shows only when the diagram does not fit, small, and within the width", () => {
  assert.doesNotMatch(open(SPEC).screen(), MAP);
  const ui = open(WIDE);
  assert.match(ui.screen(), MAP);
  assert.ok(ui.lines().every((l) => visibleWidth(l) <= 120));
  const { x, y } = corner(ui);
  assert.ok(x >= 120 - 24 && y >= 30 - 10, `${x},${y}`);
  assert.doesNotMatch(open(WIDE, {}, { width: 30, height: 30 }).screen(), MAP);
});

test("the minimap never covers the selected node", () => {
  const spec = { nodes: [{ id: "a", label: "Alpha", x: 0, y: 0 }, { id: "z", label: "Omega", x: 2000, y: 700 }] };
  const ui = open(spec);
  ui.press(KEY.right);
  const map = corner(ui);
  const node = ui.find("Omega");
  assert.ok(!(node.x >= map.x - 8 && node.x < map.x + 22 && node.y >= map.y - 1 && node.y < map.y + 7), JSON.stringify({ map, node }));
});

test("clicking and dragging the minimap moves the view", () => {
  const ui = open(WIDE);
  const map = corner(ui);
  assert.match(ui.screen(), /║ Node 0/);
  const end = { x: map.x + 20, y: map.y + 3 };
  ui.mouse("press", end);
  ui.mouse("release", end);
  ui.mouse("click", end);
  assert.match(ui.screen(), /Node 11/);
  assert.doesNotMatch(ui.screen(), /║ Node 0/);
  const again = corner(ui);
  ui.mouse("press", { x: again.x + 20, y: again.y + 3 });
  ui.mouse("drag", { x: again.x + 1, y: again.y + 3 });
  ui.mouse("release", { x: again.x + 1, y: again.y + 3 });
  assert.match(ui.screen(), /║ Node 0/);
});

test("v and the [map] button hide and show the minimap", () => {
  const ui = open(WIDE);
  ui.press("v");
  assert.doesNotMatch(ui.screen(), MAP);
  ui.press("v");
  assert.match(ui.screen(), MAP);
  ui.click("[map]");
  assert.doesNotMatch(ui.screen(), MAP);
});
