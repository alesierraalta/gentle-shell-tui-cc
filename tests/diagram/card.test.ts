import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import diagrams from "../../extensions/diagrams.ts";
import { MACHINES } from "./fixtures/machines.ts";
import { CHECKOUT, PIPELINE } from "./fixtures/typical.ts";

const WIDTHS = [60, 80, 100, 125, 160];
const PLAIN = { fg: (_r: string, t: string) => t, bold: (t: string) => t };
let tool: any;
diagrams({ registerTool: (t: any) => (tool = t), registerCommand: () => {}, on: () => {}, appendEntry: () => {} } as never);
/** The card as the conversation draws it, without its last line, which says how to open it. */
const card = async (spec: unknown, width: number): Promise<string[]> => {
  const result = await tool.execute("c", { action: "show", id: "d", spec }, undefined, undefined, {});
  const lines: string[] = tool.renderResult(result, { expanded: false, isPartial: false }, PLAIN, {}).render(width);
  assert.ok(lines.every((line) => visibleWidth(line) <= width), `fits ${width}:\n${lines.join("\n")}`);
  return lines.slice(0, -1);
};
const nodes = (...labels: string[]) => labels.map((label, i) => ({ id: `n${i}`, label }));
const chain = (labels: string[], extra: object = {}) => ({ nodes: nodes(...labels), edges: labels.slice(1).map((_, i) => ({ from: `n${i}`, to: `n${i + 1}` })), ...extra });
const whole = (lines: string[], width: number, labels: string[]) => {
  const text = lines.join("\n");
  assert.ok(lines.every((line) => visibleWidth(line) <= width), `fits ${width}:\n${text}`);
  assert.ok(lines.every((line) => line.trim() !== "") || text.includes("│"), text);
  for (const label of labels) assert.ok(text.includes(label), `${label} whole at ${width}:\n${text}`);
  assert.doesNotMatch(text, /…/);
  assert.notEqual(lines[0]!.trim(), "");
  assert.notEqual(lines.at(-1)!.trim(), "");
};

test("the user's diagram is whole at every width: all nodes, groups and flows, no empty rows", async () => {
  for (const width of WIDTHS) {
    const lines = await card(MACHINES, width);
    whole(lines, width, [...MACHINES.nodes.map((n) => n.label), ...MACHINES.groups.map((g) => g.label)]);
    assert.ok(lines.length <= 40, `${lines.length} rows at ${width}`);
    const flat = lines.map((l) => l.trim()).join(" ");
    for (const e of MACHINES.edges) assert.ok(flat.includes(e.label), `${e.label} at ${width}`);
  }
});

test("a drawing that fits as asked stays as asked", async () => {
  for (const width of WIDTHS) {
    const lines = await card(chain(["Web", "API"]), width);
    whole(lines, width, ["Web", "API"]);
    assert.ok(lines.some((l) => l.includes("Web") && l.includes("API")), lines.join("\n"));
  }
});

test("too wide as asked, the drawing turns top to bottom", async () => {
  const labels = ["Browser", "Gateway", "Orders", "Ledger", "Archive", "Reports", "Mailer"];
  for (const width of [60, 80, 100]) {
    const lines = await card(chain(labels), width);
    whole(lines, width, labels);
    assert.ok(lines.some((l) => l.includes("┌")), `boxes at ${width}`);
    assert.ok(!lines.some((l) => l.includes("Browser") && l.includes("Gateway")), lines.join("\n"));
  }
});

test("long names are never cut: boxes widen to hold them", async () => {
  const labels = ["Lector de las sesiones remotas", "Envío de acciones a las máquinas"];
  for (const width of WIDTHS) whole(await card(chain(labels), width), width, labels);
});

test("the user's pins do not break the card", async () => {
  const spec = chain(["Web", "API", "DB"]);
  const pinned = { ...spec, nodes: spec.nodes.map((n, i) => ({ ...n, x: i * 4000, y: i * 600 })) };
  for (const width of WIDTHS) {
    const lines = await card(pinned, width);
    whole(lines, width, ["Web", "API", "DB"]);
    assert.ok(lines.length <= 12, lines.join("\n"));
  }
});

test("an outline taller than the card says how much is left instead of cutting names", async () => {
  const many = { nodes: nodes(...Array.from({ length: 60 }, (_, i) => `Service ${i}`)) };
  for (const width of WIDTHS) {
    const lines = await card(many, width);
    assert.ok(lines.length <= 40 && lines.every((l) => visibleWidth(l) <= width));
    assert.match(lines.at(-1)!, /… \d+ more lines/);
  }
});

test("the agent is told what makes a drawing fit the card", () => {
  assert.match(tool.promptGuidelines.join("\n"), /about 100 columns.*two or three words.*outline/s);
});

const TYPICAL = [["the user's diagram", MACHINES], ["a checkout", CHECKOUT], ["a three group pipeline", PIPELINE]] as const;

for (const [name, spec] of TYPICAL) {
  test(`${name} is drawn as boxes and arrows at 80 columns and up, with every name, group and label`, async () => {
    for (const width of [80, 100, 125, 160]) {
      const lines = await card(spec, width);
      whole(lines, width, [...spec.nodes.map((n) => n.label), ...spec.groups.map((g) => g.label)]);
      const text = lines.join("\n");
      assert.ok(lines.length <= 40, `${lines.length} rows at ${width}:\n${text}`);
      assert.doesNotMatch(text, /→|Flows/, `not the outline at ${width}:\n${text}`);
      assert.ok((text.match(/[▲▼◀▶]/g)?.length ?? 0) >= Math.ceil(spec.edges.length / 2), text);
      for (const e of spec.edges) assert.ok(text.includes(e.label), `${e.label} at ${width}:\n${text}`);
    }
  });
}

test("a numbered edge carries its number once, on its own line, and the list says what each one is", async () => {
  for (const width of [80, 100, 125, 160]) {
    const lines = await card(MACHINES, width);
    const listed = lines.findIndex((l) => l.trimStart().startsWith("1 Teclado"));
    assert.ok(listed > 0, lines.join("\n"));
    const list = lines.slice(listed).join("\n");
    const drawing = lines.slice(0, listed);
    MACHINES.edges.forEach((e, i) => {
      assert.match(list, new RegExp(`(^|\\s)${i + 1} ${e.label}`, "m"));
      const found = drawing.flatMap((line, y) => [...line.matchAll(/\d+/g)].filter((m) => Number(m[0]) === i + 1).map((m) => ({ x: m.index, y, w: m[0].length })));
      assert.equal(found.length, 1, `number ${i + 1} at ${width}:\n${drawing.join("\n")}`);
      const { x, y, w } = found[0]!;
      const at = (dx: number, dy: number) => drawing[y + dy]?.[x + dx] ?? " ";
      const inRow = /[─━╌┄]/.test(at(-1, 0)) && /[─━╌┄▶◀]/.test(at(w, 0)) && at(0, -1) === " " && at(0, 1) === " ";
      const inColumn = /[│┃╎┆┬▲]/.test(at(0, -1)) && /[│┃╎┆┴▼]/.test(at(0, 1)) && at(-1, 0) === " " && at(w, 0) === " ";
      assert.ok(inRow || inColumn, `number ${i + 1} sits on one line at ${width}:\n${drawing.join("\n")}`);
    });
  }
});

test("what cannot be drawn is still an outline: too many nodes, or too narrow", async () => {
  const many = { nodes: nodes(...Array.from({ length: 30 }, (_, i) => `Service ${i}`)), edges: [{ from: "n0", to: "n1", label: "x" }] };
  assert.match((await card(many, 100)).join("\n"), /→/);
  assert.match((await card(MACHINES, 30)).join("\n"), /→/);
});

test("an ungrouped architecture of twelve nodes around a gateway is drawn as boxes at 100 columns", async () => {
  const labels = ["Web client", "Mobile client", "API gateway", "Auth service", "Orders service", "Billing service", "Search service", "Orders DB", "Users DB", "Event bus", "Mailer", "Payment provider"];
  const pairs = [[0, 2], [1, 2], [2, 3], [2, 4], [2, 5], [2, 6], [4, 7], [3, 8], [4, 9], [9, 10], [5, 11]];
  const spec = { nodes: nodes(...labels), edges: pairs.map(([a, b]) => ({ from: `n${a}`, to: `n${b}`, label: "Sends" })) };
  for (const width of [100, 125, 160]) {
    const lines = await card(spec, width);
    whole(lines, width, labels);
    assert.ok(lines.length <= 40);
    assert.doesNotMatch(lines.join("\n"), /→/);
  }
});
