import assert from "node:assert/strict";
import { test } from "node:test";
import { renderDiagram } from "../../src/diagram/render.ts";
import { parseDiagram } from "../../src/diagram/spec.ts";
import { open } from "./harness.ts";

const chain = (style: string) => ({
  nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
  edges: [{ from: "a", to: "b", label: "the events of the day", style }],
});

test("async and data edges march while the editor shows them, a few frames a second, and stop on close", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const style of ["async", "data"]) {
    let renders = 0;
    const { view } = open(chain(style), { requestRender: () => void renders++ });
    const first = view.render(120).join("\n");
    t.mock.timers.tick(100);
    assert.equal(renders, 0, "no more than a few frames a second");
    t.mock.timers.tick(200);
    assert.equal(renders, 1);
    assert.notEqual(view.render(120).join("\n"), first, `${style} dashes moved`);
    view.handleInput("q");
    renders = 0;
    t.mock.timers.tick(5000);
    assert.equal(renders, 0, "nothing after closing");
  }
});

test("nothing moves without such an edge on screen, or when motion is off", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let renders = 0;
  const requestRender = () => void renders++;
  open(chain("sync"), { requestRender }).view.render(120);
  open(chain("data"), { requestRender, still: true }).view.render(120);
  const { view } = open(chain("data"), { requestRender });
  view.handleInput("?");
  renders = 0;
  view.render(120);
  t.mock.timers.tick(5000);
  assert.equal(renders, 0);
});

test("the editor has faint dots on empty cells only; cards and exports have none", async () => {
  let copied = "";
  const { view, press } = open(chain("sync"), { copy: async (text: string) => {
    copied = text;
  } });
  const rows = view.render(120).slice(1, -2);
  assert.ok(rows.join("\n").includes("·   ·"));
  assert.ok(rows.at(-1)!.trimEnd().length > 100 || rows.at(-2)!.trimEnd().length > 100, "the dots fill the canvas");
  for (const row of rows) assert.doesNotMatch(row, /│[^│]*·[^│]*│ /, "none inside a box");
  press("-");
  assert.match(view.render(120).join("\n"), /·       ·/, "wider apart at compact detail");
  press("+", "E", "\r");
  await Promise.resolve();
  assert.match(copied, /the events/);
  assert.doesNotMatch(copied, /·/);
  const parsed = parseDiagram(chain("sync"));
  assert.ok(parsed.ok);
  assert.doesNotMatch(renderDiagram(parsed.diagram, { level: "full", width: 120 }).lines.join("\n"), /·/);
});
