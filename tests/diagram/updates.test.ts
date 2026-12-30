import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDiagram } from "../../src/diagram/spec.ts";
import { KEY, open, SPEC } from "./harness.ts";

const next = (ui: ReturnType<typeof open>, raw: unknown) => {
  const parsed = parseDiagram(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  ui.view.update({ ...ui.surface, version: 2, spec: parsed.diagram });
};
const marks = (screen: string) => screen.split("✱").length - 1;

test("an agent update marks what changed until the next key", () => {
  const ui = open(SPEC);
  ui.screen();
  next(ui, {
    nodes: [...SPEC.nodes.slice(0, 2), { id: "db", label: "Orders", kind: "database" }, { id: "queue", label: "Queue", kind: "queue" }],
    edges: [SPEC.edges[0], { from: "api", to: "db", label: "writes" }],
  });
  assert.equal(marks(ui.screen()), 3, ui.screen());
  ui.press(KEY.right);
  assert.equal(marks(ui.screen()), 0, ui.screen());
});

test("an agent update names the removed parts first in the notice", () => {
  const ui = open(SPEC);
  ui.screen();
  next(ui, { nodes: [{ id: "web", label: "Website", kind: "client" }, SPEC.nodes[1]], edges: [SPEC.edges[0]] });
  assert.match(ui.lines().at(-1)!, /The agent updated it to v2: [Rr]emoved? [^,]*DB/);
});
