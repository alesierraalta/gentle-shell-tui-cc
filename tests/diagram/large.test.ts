// Its own file, hence its own process: the peak memory asserted here is only that of these cases.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDiagram } from "../../src/diagram/spec.ts";
import { DiagramView } from "../../src/diagram/view.ts";

function open(nodeCount: number, edges: object[]) {
  const nodes = Array.from({ length: nodeCount }, (_, i) => ({ id: `n${i}`, label: `Node ${i}`, ...(i < 2 ? { x: i ? -1e9 : 1e9, y: i ? -1e9 : 1e9 } : {}) }));
  const parsed = parseDiagram({ nodes, edges });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return new DiagramView({
    surface: { id: "big", title: "Big", version: 1, spec: parsed.diagram },
    theme: { fg: (_role: string, text: string) => text, bold: (text: string) => text },
    keybindings: { matches: () => false },
    mouse: true,
    rows: () => 30,
    requestRender: () => {},
    done: () => {},
    send: () => ({ ok: false, error: "unused" }),
  });
}

const quick = (what: string, limit: number, run: () => void) => {
  const started = performance.now();
  run();
  const took = performance.now() - started;
  assert.ok(took < limit, `${what} took ${Math.round(took)} ms`);
};

const smallMemory = () => {
  const peak = process.resourceUsage().maxRSS / 1024;
  assert.ok(peak < 500, `peak memory ${Math.round(peak)} MB`);
};

const chain = (n: number) => Array.from({ length: n }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` }));

for (const [name, count, edges] of [["two nodes", 2, []], ["100 nodes and 97 edges", 100, chain(97)], ["200 nodes", 200, []]] as const) {
  test(`${name} pinned far apart draw and move without sizing memory by the area`, () => {
    const view = open(count, [...edges]);
    quick("first render", 1000, () => view.render(120));
    view.handleInput("m");
    quick("one arrow in move mode", 1000, () => {
      view.handleInput("\u001b[C");
      view.render(120);
    });
    smallMemory();
  });
}

test("200 nodes and 400 edges with long labels and far pins draw and move within bounds", () => {
  const long = Array.from({ length: 201 }, (_, i) => ({ id: `l${i}`, from: `n${i % 3}`, to: `n${199 - (i % 5)}`, label: `long labelled edge ${i}` }));
  const view = open(200, [...chain(199), ...long]);
  quick("first render", 10_000, () => view.render(120));
  view.handleInput("m");
  quick("one arrow in move mode", 3000, () => {
    view.handleInput("\u001b[C");
    view.render(120);
  });
  smallMemory();
});
