import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { layoutDiagram, type Rect, titleLines } from "../../src/diagram/layout.ts";
import { prepareDrawing, renderDiagram } from "../../src/diagram/render.ts";
import { type Diagram, parseDiagram } from "../../src/diagram/spec.ts";
import { open } from "./harness.ts";

const parse = (raw: unknown): Diagram => {
  const result = parseDiagram(raw);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.diagram;
};

const plain = (d: Diagram, width: number, level: "full" | "compact" = "full"): string =>
  renderDiagram(d, { level, width }).lines.map((l) => l.trimEnd()).join("\n");

/** Deterministic random graphs with cycles, self-loops, long edges, groups, pins and wide labels. */
function generated(seed: number): Diagram {
  let s = seed;
  const rand = (n: number) => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s % n;
  };
  const groups = Array.from({ length: rand(3) }, (_, i) => ({ id: `g${i}`, label: `Group ${i}` }));
  const labels = ["API", "数据库", "Queue 🚀", "a-much-longer-service-name", "x", "Cache"];
  const nodes = Array.from({ length: 1 + rand(12) }, (_, i) => ({
    id: `n${i}`,
    label: labels[rand(labels.length)],
    kind: ["service", "database", "queue"][rand(3)],
    ...(groups.length > 0 && rand(2) === 0 ? { group: `g${rand(groups.length)}` } : {}),
    ...(rand(6) === 0 ? { x: rand(500) - 100, y: rand(400) - 100 } : {}),
  }));
  const edges = Array.from({ length: rand(nodes.length * 2) }, () => ({
    from: `n${rand(nodes.length)}`,
    to: `n${rand(nodes.length)}`,
    ...(rand(3) === 0 ? { label: ["reads", "events", "写入"][rand(3)] } : {}),
    style: ["sync", "async", "data", "dependency"][rand(4)],
  }));
  return parse({ direction: rand(2) === 0 ? "LR" : "TB", groups, nodes, edges });
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test("node boxes never overlap and no line is wider than the width, across generated graphs", () => {
  for (let seed = 1; seed <= 120; seed += 1) {
    const d = generated(seed);
    for (const level of ["full", "compact"] as const) {
      const layout = layoutDiagram(d, level);
      layout.nodes.forEach((a, i) =>
        layout.nodes.forEach((b, j) => assert.ok(i >= j || !overlaps(a, b), `seed ${seed} ${level}: ${d.nodes[i]!.id} overlaps ${d.nodes[j]!.id}`)),
      );
      for (const width of [1, 7, 23, 40, 80, 133, 400]) {
        for (const line of renderDiagram(d, { level, width }).lines) {
          assert.ok(visibleWidth(line) <= width, `seed ${seed} ${level} width ${width}: ${JSON.stringify(line)}`);
        }
      }
    }
  }
});

test("a spec cannot size the canvas or the routing work freely", () => {
  const far = (i: number) => (i % 2 === 0 ? 1e9 : -1e9) + i;
  const nodes = Array.from({ length: 200 }, (_, i) => ({ id: `n${i}`, x: far(i), y: (i * 7919) % 9000 }));
  const edges = Array.from({ length: 400 }, (_, i) => ({ from: `n${(i * 31) % 200}`, to: `n${(i * 17 + 5) % 200}` }));
  const started = performance.now();
  const layout = layoutDiagram(parse({ nodes, edges }), "full");
  assert.ok(layout.width * layout.height < 10_000_000, `${layout.width}x${layout.height}`);
  assert.ok(performance.now() - started < 20_000);
});

test("every edge ends in an arrowhead next to its target", () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const d = generated(seed);
    const layout = layoutDiagram(d, "full");
    layout.edges.forEach((edge, i) => {
      const end = edge.points.at(-1)!;
      const head = renderDiagram(d, { level: "full", x: end.x, y: end.y, width: 1, height: 1 }).lines[0]!;
      assert.ok(head !== "" && "▶◀▲▼".includes(head), `seed ${seed}: edge ${d.edges[i]!.id} has no arrowhead`);
      const target = layout.nodes[d.nodes.findIndex((n) => n.id === d.edges[i]!.to)]!;
      const step = { "▶": [1, 0], "◀": [-1, 0], "▼": [0, 1], "▲": [0, -1] }[head]!;
      const into = { x: end.x + step[0]!, y: end.y + step[1]! };
      assert.ok(overlaps(target, { x: into.x, y: into.y, w: 1, h: 1 }), `seed ${seed}: edge ${d.edges[i]!.id} points away from its target`);
    });
  }
});

test("wide characters keep every row aligned to the canvas width", () => {
  const d = parse({ nodes: [{ id: "a", label: "数据库" }, { id: "b", label: "Queue 🚀" }], edges: [{ from: "a", to: "b", label: "写入" }] });
  const { lines } = renderDiagram(d, { level: "full", width: 200 });
  const widths = new Set(lines.map((l) => visibleWidth(l)));
  assert.equal(widths.size, 1);
  assert.ok(lines.some((l) => l.includes("│ 数据库")));
});

test("escape sequences in labels never reach the terminal", () => {
  const d = parse({ nodes: [{ id: "a", label: "\u001b[2J\u001b]52;c;Zm9v\u0007boom" }, { id: "b", label: "\u202eevil" }], edges: [{ from: "a", to: "b", label: "\u001b[31mred" }] });
  const text = renderDiagram(d, { level: "full", width: 200 }).lines.join("\n");
  assert.ok(!/[\u001b\u0007\u202e]/.test(text));
  assert.ok(text.includes("boom") && text.includes("evil") && text.includes("red"));
});

test("draws a left-to-right diagram with a group, labels and a cycle", () => {
  const d = parse({
    groups: [{ id: "core", label: "Core" }],
    nodes: [
      { id: "web", label: "Web", kind: "client" },
      { id: "api", label: "API", group: "core", tech: "Rust" },
      { id: "db", label: "Orders", kind: "database", group: "core" },
    ],
    edges: [
      { from: "web", to: "api", label: "calls" },
      { from: "api", to: "db", style: "data" },
      { from: "db", to: "web", style: "async" },
    ],
  });
  assert.equal(plain(d, 200), EXPECTED_LR);
});

test("draws a top-to-bottom diagram with a self-loop and a disconnected node", () => {
  const d = parse({
    direction: "TB",
    nodes: [{ id: "a", label: "Worker" }, { id: "b", label: "Jobs", kind: "queue" }, { id: "c", label: "Docs", kind: "note" }],
    edges: [{ from: "a", to: "b" }, { from: "a", to: "a", label: "retry" }],
  });
  assert.equal(plain(d, 200, "compact"), EXPECTED_TB);
});

test("a diagram wider than the width is cut to it", () => {
  const d = parse({ nodes: Array.from({ length: 8 }, (_, i) => ({ id: `n${i}` })), edges: Array.from({ length: 7 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` })) });
  const out = renderDiagram(d, { level: "full", width: 50 });
  assert.equal(out.clipped, true);
  assert.ok(out.lines.every((l) => visibleWidth(l) <= 50));
});

const EXPECTED_LR = `
┌────────────────┐
│ Web            ├────╮
│ client         │◀╌╌╮│
└────────────────┘   ╎│
                     ╎│
                     ╎│       ╭─ Core ───────────────────────────────────────╮
                     ╎│       │                                              │
                     ╎│       │ ┌────────────────┐                           │
                     ╎╰─calls─┼▶│ API            ├━━━╮    ┌────────────────┐ │
                     ╎        │ │ service · Rust │   ╰━━━▶│ ≡ Orders       │ │
                     ╎        │ └────────────────┘    ╭╌╌╌┤ database       │ │
                     ╎        │                       ╎   └────────────────┘ │
                     ╰╌╌╌╌╌╌╌╌┼╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╯                      │
                              ╰──────────────────────────────────────────────╯`.slice(1);
const EXPECTED_TB = `
┌────────┐  ┌────────┐
│ Worker ├─╮│ ¶ Docs │
└───┬────┘ │└────────┘
    │   ▲──╯ retry
    ╰─────╮
          │
          ▼
      ┌────────┐
      │ » Jobs │
      └────────┘`.slice(1);

const rowWidths = (d: Diagram, width = 200) => renderDiagram(d, { level: "full", width }).lines.map((l) => visibleWidth(l));

test("a glyph three columns wide never widens its row", () => {
  const d = parse({ nodes: [{ id: "a", label: "काः" }, { id: "b", label: "Plain label" }], edges: [{ from: "a", to: "b" }] });
  assert.equal(new Set(rowWidths(d)).size, 1, rowWidths(d).join());
  for (const width of [1, 2, 3, 4, 5, 6]) assert.ok(rowWidths(d, width).every((w) => w <= width), `width ${width}`);
});

test("a pinned box over a wide group title never widens its row", () => {
  const d = parse({ groups: [{ id: "g", label: "後端後端" }], nodes: [{ id: "a", label: "A", group: "g" }, { id: "b", label: "B", x: 48, y: 64 }] });
  assert.equal(new Set(rowWidths(d)).size, 1, rowWidths(d).join());
});

test("in a hand-placed diagram of ordinary size no edge crosses a box", () => {
  let s = 7;
  const rand = (n: number) => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor(s / 65536) % n; };
  const nodes = Array.from({ length: 36 }, (_, i) => ({ id: `n${i}`, label: `Node ${i}`, x: (i % 6) * 320, y: Math.floor(i / 6) * 192 }));
  const edges = Array.from({ length: 70 }, () => ({ from: `n${rand(36)}`, to: `n${rand(36)}` }));
  const { nodes: boxes, edges: routes } = layoutDiagram(parse({ nodes, edges }), "full");
  const within = (a: number, b: number, from: number, size: number) => Math.max(a, b) >= from && Math.min(a, b) < from + size;
  const crossing = routes.filter(({ points }) => points.some((p, i) => i > 0 && boxes.some((b) => within(points[i - 1]!.x, p.x, b.x, b.w) && within(points[i - 1]!.y, p.y, b.y, b.h))));
  assert.equal(crossing.length, 0);
});

const REPRO = {
  direction: "TB",
  groups: [
    { id: "g1", label: "1. Revision independiente" },
    { id: "g2", label: "2. Lo instalado" },
    { id: "g3", label: "3. Comprobacion automatica" },
  ],
  nodes: [
    { id: "a", label: "Congelar el candidato", kind: "function", group: "g1", status: "existing", ref: "a.ts:1" },
    { id: "b", label: "Sesion con revisor", group: "g1", status: "existing", ref: "a.ts:1" },
    { id: "c", label: "Recibo por revision", group: "g1", status: "planned", ref: "a.ts:1" },
    { id: "d", label: "Binario instalado", group: "g2", status: "existing", ref: "a.ts:1" },
    { id: "e", label: "tsp verify receipts", kind: "function", group: "g3", status: "planned", ref: "a.ts:1" },
    { id: "f", label: "status y salida", group: "g3", status: "planned", ref: "a.ts:1" },
    { id: "g", label: "Aviso al operador", group: "g3", status: "risk", ref: "a.ts:1" },
  ],
  edges: [
    { from: "a", to: "b" },
    { from: "b", to: "c" },
    { from: "c", to: "e", label: "lee recibo" },
    { from: "d", to: "e", label: "commit real" },
    { from: "e", to: "f", label: "ID verificable" },
    { from: "e", to: "g", label: "verificado / sin prueba" },
  ],
};

test("at compact and full, the reproduction diagram keeps every group title whole and wraps compact names in at most two lines", () => {
  const d = parse(REPRO);
  const full = renderDiagram(d, { level: "full", width: 200 });
  const compact = renderDiagram(d, { level: "compact", width: 200 });
  for (const [level, out] of [["full", full], ["compact", compact]] as const) {
    const text = out.lines.join("\n");
    assert.doesNotMatch(text, /…/, `${level} has nothing cut:\n${text}`);
    for (const g of d.groups) assert.ok(text.includes(` ${g.label} `), `${level} shows "${g.label}":\n${text}`);
  }
  d.nodes.forEach((node, i) => {
    const lines = titleLines(node, compact.layout.nodes[i]!.w - 4);
    assert.ok(lines.length <= 2, `${node.id} wrapped to ${lines.length} lines: ${JSON.stringify(lines)}`);
    assert.ok(lines.every((l) => !/^[≡»ƒ¶]$/.test(l.trim())), `${node.id} left its glyph alone: ${JSON.stringify(lines)}`);
  });
  assert.ok(compact.lines.length < full.lines.length, `compact (${compact.lines.length}) is denser than full (${full.lines.length})`);
  assert.doesNotMatch(compact.lines.join("\n"), /function ·|service ·/);
});

test("group frames grow to fit 80-char, single-word and CJK titles in LR and TB without overlapping neighbours, and ignore empty groups", () => {
  const eighty = "1234567890".repeat(8);
  const singleWord = "verificacionindependientedeintegridadcriptografica";
  const cjk = "後端服務系統架構設計與自動驗證流程";
  for (const direction of ["LR", "TB"] as const) {
    const d = parse({
      direction,
      groups: [
        { id: "empty", label: "UnusedEmptyGroupTitle" },
        { id: "g80", label: eighty },
        { id: "gWord", label: singleWord },
        { id: "gCjk", label: cjk },
      ],
      nodes: [
        { id: "root", label: "autenticacioncentralizadadelusuario", kind: "function", status: "existing", ref: "a.ts:1" },
        { id: "n1", label: "API", group: "g80" },
        { id: "n2", label: "DB", group: "gWord" },
        { id: "n3", label: "佇列服務", group: "gCjk" },
      ],
      edges: [{ from: "root", to: "n1", label: "calls" }, { from: "n1", to: "n2" }, { from: "root", to: "n3" }],
    });
    for (const level of ["compact", "full"] as const) {
      const out = renderDiagram(d, { level, width: 400 });
      const text = out.lines.join("\n");
      assert.equal(out.layout.groups[0], undefined);
      assert.ok(!text.includes("UnusedEmptyGroupTitle"));
      for (const title of [eighty, singleWord, cjk]) assert.ok(text.includes(` ${title} `), `${direction} ${level} missing ${title}:\n${text}`);
      assert.doesNotMatch(text, /…/, `${direction} ${level} truncated:\n${text}`);
      assert.equal(new Set(out.lines.map((l) => visibleWidth(l))).size, 1, `${direction} ${level} row alignment`);
      const rootBox = out.layout.nodes[0]!;
      const rootRows = renderDiagram(d, { level, x: rootBox.x + 2, y: rootBox.y + 1, width: rootBox.w - 4, height: rootBox.h - 2 }).lines;
      assert.ok(!/^[≡»ƒ¶]\s*(√ <>)?$/.test(rootRows[0]!.trim()), `${direction} ${level} glyph not isolated: ${rootRows[0]}`);
      assert.ok(rootRows.join("").replace(/√ <>|\s+/g, "").includes("ƒautenticacioncentralizadadelusuario"), `${direction} ${level} keeps long single-word node name`);
      out.layout.groups.forEach((box, g) => {
        if (!box) return;
        out.layout.groups.forEach((other, h) => assert.ok(h <= g || !other || !overlaps(box, other), `${direction} ${level}: group ${g} overlaps group ${h}`));
        out.layout.nodes.forEach((r, v) => assert.ok(d.nodes[v]!.group === d.groups[g]!.id || !overlaps(box, r), `${direction} ${level}: group ${g} overlaps outside node ${v}`));
      });
    }
  }
});

test("pinned obstacles allow partial or available-side group growth without overlapping a neighbour, an outside node or an edge label", () => {
  const fitBetween = parse({
    groups: [{ id: "g1", label: "Left group with medium title" }, { id: "g2", label: "Right group with medium title" }],
    nodes: [{ id: "a", label: "A", group: "g1", x: 16, y: 32 }, { id: "b", label: "B", group: "g2", x: 320, y: 32 }],
  });
  const fitOut = renderDiagram(fitBetween, { level: "compact", width: 200 });
  assert.ok(fitOut.lines.join("\n").includes(" Left group with medium title "));
  assert.ok(fitOut.lines.join("\n").includes(" Right group with medium title "));
  assert.ok(!overlaps(fitOut.layout.groups[0]!, fitOut.layout.groups[1]!));

  const boxed = parse({
    groups: [{ id: "g1", label: "A".repeat(80) }, { id: "g2", label: "B".repeat(80) }],
    nodes: [
      { id: "a", label: "A", group: "g1", x: 16, y: 32 },
      { id: "b", label: "B", group: "g2", x: 192, y: 32 },
      { id: "out", label: "Out", x: 352, y: 32 },
      { id: "stop", label: "Stop", x: 312, y: 96 },
    ],
    edges: [{ from: "b", to: "out", label: "requests" }],
  });
  const layout = layoutDiagram(boxed, "compact");
  const drawing = prepareDrawing(boxed, layout);
  const text = renderDiagram(boxed, { level: "compact", width: 200 }).lines.join("\n");
  assert.ok(!overlaps(layout.groups[0]!, layout.groups[1]!), "pinned groups never overlap");
  assert.ok(!overlaps(layout.groups[1]!, layout.nodes[2]!), "group never overlaps outside pinned node");
  assert.ok(text.includes("requests"), `edge label preserved:\n${text}`);
  const label = drawing.labels[0]!;
  const labelRect: Rect = { x: label.x, y: label.y, w: visibleWidth(label.text), h: 1 };
  const borderHitsLabel = (b: Rect) =>
    ((labelRect.y === b.y || labelRect.y === b.y + b.h - 1) && labelRect.x < b.x + b.w && b.x < labelRect.x + labelRect.w) ||
    (labelRect.y >= b.y && labelRect.y < b.y + b.h && ((b.x >= labelRect.x && b.x < labelRect.x + labelRect.w) || (b.x + b.w - 1 >= labelRect.x && b.x + b.w - 1 < labelRect.x + labelRect.w)));
  for (const box of layout.groups) if (box) assert.ok(!borderHitsLabel(box), `group border hit edge label:\n${text}`);
});

test("TB automatic layout keeps group titles whole when dummy lines shift members or fallback labels cross base borders", () => {
  const case96 = {
    direction: "TB",
    groups: [
      { id: "g0", label: "0Q independiente Recibo candidato 数据库 revision" },
      { id: "g1", label: "1Q 数据库 tsp revision API API verificar verificar" },
      { id: "g2", label: "2Q 数据库 API tsp automatica" },
      { id: "g3", label: "3Q instalado" },
    ],
    nodes: [
      { id: "n0", label: "verificar tsp y tsp tsp", group: "g3", status: "planned", ref: "a.ts:1" },
      { id: "n1", label: "candidato automatica", group: "g1", status: "planned", ref: "a.ts:1" },
      { id: "n2", label: "instalado instalado instalado Recibo", group: "g1" },
      { id: "n3", label: "Recibo verificar candidato", group: "g1", status: "planned", ref: "a.ts:1" },
      { id: "n4", label: "y tsp y API independiente", group: "g0", status: "planned", ref: "a.ts:1" },
      { id: "n5", label: "revision revision independiente", group: "g3", status: "planned", ref: "a.ts:1" },
      { id: "n6", label: "candidato verificar revision 数据库" },
      { id: "n7", label: "candidato", group: "g2", status: "planned", ref: "a.ts:1" },
      { id: "n8", label: "Recibo y 数据库", group: "g2" },
    ],
    edges: [
      { from: "n0", to: "n2", label: "instalado candidato" },
      { from: "n2", to: "n2", label: "数据库 数据库" },
      { from: "n0", to: "n3" },
      { from: "n7", to: "n3", label: "Recibo" },
      { from: "n0", to: "n2" },
      { from: "n8", to: "n0" },
      { from: "n0", to: "n6", label: "y automatica automatica" },
      { from: "n6", to: "n5", label: "revision tsp verificar" },
      { from: "n1", to: "n3", label: "y" },
    ],
  };
  const case126 = {
    direction: "TB",
    groups: [
      { id: "g0", label: "0Q revision revision independiente revision Recibo automatica" },
      { id: "g1", label: "1Q 数据库 数据库 automatica independiente instalado API" },
      { id: "g2", label: "2Q instalado API verificar 数据库" },
      { id: "g3", label: "3Q instalado independiente verificar revision" },
    ],
    nodes: [
      { id: "n0", label: "verificar candidato automatica", group: "g1", status: "planned", ref: "a.ts:1" },
      { id: "n1", label: "tsp independiente verificar" },
      { id: "n2", label: "数据库 数据库 Recibo y y", group: "g1" },
      { id: "n3", label: "candidato tsp", group: "g2" },
      { id: "n4", label: "candidato automatica verificar 数据库 tsp", group: "g2", status: "planned", ref: "a.ts:1" },
      { id: "n5", label: "API y tsp" },
      { id: "n6", label: "independiente Recibo revision independiente", group: "g3", status: "planned", ref: "a.ts:1" },
      { id: "n7", label: "verificar candidato", group: "g2", status: "planned", ref: "a.ts:1" },
    ],
    edges: [
      { from: "n4", to: "n2" },
      { from: "n5", to: "n1", label: "automatica" },
      { from: "n0", to: "n7" },
      { from: "n6", to: "n3", label: "API verificar revision" },
      { from: "n5", to: "n7", label: "revision verificar" },
      { from: "n7", to: "n6" },
      { from: "n7", to: "n0" },
      { from: "n5", to: "n7" },
      { from: "n4", to: "n3" },
      { from: "n4", to: "n7" },
      { from: "n7", to: "n3" },
      { from: "n4", to: "n5", label: "tsp revision instalado" },
      { from: "n7", to: "n6" },
      { from: "n4", to: "n4" },
    ],
  };
  const case192 = {
    direction: "TB",
    groups: [
      { id: "g0", label: "0Q automatica automatica instalado 数据库" },
      { id: "g1", label: "1Q API API API Recibo instalado API Recibo" },
      { id: "g2", label: "2Q instalado revision" },
    ],
    nodes: [
      { id: "n0", label: "数据库 tsp y instalado automatica", group: "g0" },
      { id: "n1", label: "automatica automatica independiente", group: "g1" },
      { id: "n2", label: "automatica independiente verificar verificar", group: "g2", status: "planned", ref: "a.ts:1" },
      { id: "n3", label: "verificar" },
      { id: "n4", label: "API tsp y candidato 数据库", group: "g2" },
      { id: "n5", label: "automatica verificar automatica revision independiente", group: "g1" },
      { id: "n6", label: "Recibo", group: "g1" },
    ],
    edges: [
      { from: "n4", to: "n5" },
      { from: "n5", to: "n1" },
      { from: "n1", to: "n5" },
      { from: "n0", to: "n1" },
      { from: "n1", to: "n3", label: "automatica automatica" },
      { from: "n6", to: "n6" },
      { from: "n3", to: "n2" },
      { from: "n0", to: "n1" },
      { from: "n4", to: "n0", label: "candidato" },
      { from: "n6", to: "n0" },
    ],
  };
  for (const raw of [case96, case126, case192]) {
    const d = parse(raw);
    for (const level of ["compact", "full"] as const) {
      const out = renderDiagram(d, { level, width: 300 });
      const text = out.lines.join("\n");
      for (const g of d.groups) {
        if (d.nodes.some((n) => n.group === g.id)) assert.ok(text.includes(` ${g.label} `), `${level} missing "${g.label}":\n${text}`);
      }
    }
  }
});

// Ids, labels and edges of the reported diagram: the drags below depend on its exact widths.
const DRAGGED = {
  direction: "TB",
  groups: [
    { id: "revision", label: "1. Revision independiente" },
    { id: "instalado", label: "2. Lo instalado" },
    { id: "comprobacion", label: "3. Comprobacion mecanica" },
  ],
  nodes: [
    { id: "congelar", label: "Congelar cambio", group: "revision", status: "existing", kind: "function" },
    { id: "sesion", label: "Sesion ciega", group: "revision", status: "existing" },
    { id: "recibo", label: "Recibo persistente", group: "revision", status: "planned" },
    { id: "binario", label: "Binario instalado", group: "instalado", status: "existing" },
    { id: "verify", label: "tsp verify check", group: "comprobacion", status: "planned", kind: "function" },
    { id: "status", label: "status y doctor", group: "comprobacion", status: "planned" },
    { id: "aviso", label: "Aviso al usuario", group: "comprobacion", status: "risk" },
  ],
  edges: [
    { from: "congelar", to: "sesion", label: "arbol solo lectura" },
    { from: "sesion", to: "recibo", label: "veredicto + hashes", style: "data" },
    { from: "recibo", to: "verify", label: "lee recibo", style: "data" },
    { from: "binario", to: "verify", label: "commit real", style: "data" },
    { from: "verify", to: "status", label: "verificado / sin prueba" },
    { from: "verify", to: "aviso", label: "ID verificable", style: "async" },
  ],
};

for (const [level, label, dx] of [["compact", "status y doctor", 2], ["full", "status y doctor", 6], ["full", "Binario instalado", -10], ["compact", "Binario instalado", -10]] as const) {
  test(`at ${level}, dragging "${label}" ${dx} columns keeps every group title whole`, () => {
    const ui = open(DRAGGED, {}, { width: 200, height: 90 });
    if (level === "compact") ui.press("-");
    const from = ui.find(label);
    const to = { x: from.x + dx, y: from.y };
    ui.mouse("press", from);
    ui.mouse("drag", to);
    ui.screen();
    ui.mouse("release", to);
    const screen = ui.screen();
    for (const g of DRAGGED.groups) assert.ok(screen.includes(` ${g.label} `), `"${g.label}" is whole:\n${screen}`);
  });
}

test("a frame grows for its title as far left as a node pinned left of the origin", () => {
  const d = parse({
    direction: "TB",
    groups: [{ id: "b", label: "A very long group title here" }],
    nodes: [{ id: "r", label: "Right" }, { id: "m", label: "Mem", group: "b", x: -96, y: 0 }, { id: "f", label: "Far", x: -248, y: 176 }],
  });
  assert.ok(plain(d, 200).includes(" A very long group title here "), plain(d, 200));
});
