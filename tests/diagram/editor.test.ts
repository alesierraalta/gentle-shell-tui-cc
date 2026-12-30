import assert from "node:assert/strict";
import { test } from "node:test";
import { type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { DiagramView, type Sent, type SendResult, type Surface } from "../../src/diagram/view.ts";
import { parseDiagram } from "../../src/diagram/spec.ts";

const KEY = { up: "\u001b[A", down: "\u001b[B", right: "\u001b[C", left: "\u001b[D", enter: "\r", esc: "\u001b", backspace: "\u007f" };

function open(raw: unknown, answer?: (sent: Sent) => SendResult) {
  const parsed = parseDiagram(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const surface: Surface = { id: "arch", title: "Architecture", version: 1, spec: parsed.diagram };
  const original = JSON.stringify(surface.spec);
  const sent: Sent[] = [];
  let closed = false;
  const keybindings = { matches: (data: string, id: string) => (id === "tui.select.cancel" ? data === KEY.esc : id === "tui.select.confirm" ? data === KEY.enter : false) };
  const view = new DiagramView({
    surface,
    theme: { fg: (_role: string, text: string) => text, bold: (text: string) => text },
    keybindings,
    mouse: true,
    rows: () => 30,
    requestRender: () => {},
    done: () => {
      closed = true;
    },
    send: (s) => {
      sent.push(s);
      return answer?.(s) ?? { ok: true, surface: { ...surface, version: s.baseVersion + 1, spec: s.spec } };
    },
  });
  const lines = () => view.render(120);
  /** The screen cell where `text` is drawn. */
  const find = (text: string) => {
    const y = lines().findIndex((l) => l.includes(text));
    const line = lines()[y] ?? "";
    assert.ok(y >= 0, `${text} is on screen`);
    return { x: visibleWidth(line.slice(0, line.indexOf(text))), y };
  };
  const mouse = (type: TuiMouseEvent["type"], at: { x: number; y: number }, extra: Partial<TuiMouseEvent> = {}) =>
    view.handleMouse({ type, button: "left", ...at, screenX: at.x, screenY: at.y, width: 120, height: 30, shift: false, alt: false, ctrl: false, ...extra });
  const drag = (from: { x: number; y: number }, to: { x: number; y: number }, extra: Partial<TuiMouseEvent> = {}) => {
    mouse("press", from, extra);
    mouse("drag", to, extra);
    mouse("release", to, extra);
  };
  const press = (...keys: string[]) => keys.forEach((k) => view.handleInput(k));
  const type = (text: string) => [...text].forEach((ch) => view.handleInput(ch));
  return { view, press, type, sent, lines, find, mouse, drag, closed: () => closed, unchanged: () => JSON.stringify(surface.spec) === original };
}

const SPEC = {
  nodes: [{ id: "web", label: "Web", kind: "client" }, { id: "api", label: "API" }, { id: "db", label: "DB", kind: "database" }],
  edges: [{ from: "web", to: "api" }, { from: "api", to: "db" }],
};

test("each edit sends its upstream change, only on the send key, leaving the original spec intact", () => {
  const cases: [string, (ui: ReturnType<typeof open>) => void, unknown[], string[]][] = [
    ["rename", (ui) => { ui.press(KEY.right, "e"); ui.type("\u007f\u007f\u007fGateway"); ui.press(KEY.enter); },
      [{ op: "update_node", node: "api", label: "Gateway" }], ["renamed API to Gateway"]],
    ["add", (ui) => { ui.press("a"); ui.type("Cache"); ui.press(KEY.enter); },
      [{ op: "add_node", node: { id: "cache", label: "Cache", kind: "service" } }], ["added Cache (service)"]],
    ["delete", (ui) => ui.press(KEY.right, "d"),
      [{ op: "remove_node", node: "api" }], ["removed API (and its 2 connections)"]],
    ["connect", (ui) => ui.press("c", KEY.right, KEY.right, KEY.enter),
      [{ op: "add_edge", edge: { id: "web->db", from: "web", to: "db", style: "sync" } }], ["connected Web → DB"]],
    ["disconnect", (ui) => ui.press("x", KEY.right, KEY.enter),
      [{ op: "remove_edge", edge: "web->api" }], ["disconnected Web → API"]],
    ["tech", (ui) => { ui.press("t"); ui.type("React"); ui.press(KEY.enter); },
      [{ op: "update_node", node: "web", tech: "React" }], ["updated Web's tech to React"]],
    ["description", (ui) => { ui.press("i"); ui.type("Shop"); ui.press(KEY.enter); },
      [{ op: "update_node", node: "web", description: "Shop" }], ["updated Web's description"]],
    ["direction", (ui) => ui.press("o"), [{ op: "set_direction", direction: "TB" }], ["laid the diagram out top to bottom"]],
    ["group several", (ui) => { ui.press(" ", KEY.right, " ", "g"); ui.type("Edge"); ui.press(KEY.enter); },
      [{ op: "add_group", group: { id: "edge", label: "Edge" } }, { op: "update_node", node: "web", group: "edge" }, { op: "update_node", node: "api", group: "edge" }],
      ["created the group Edge", "moved Web into Edge", "moved API into Edge"]],
    ["mouse connect", (ui) => { const from = ui.find("●"); ui.drag(from, ui.find("DB")); },
      [{ op: "add_edge", edge: { id: "web->db", from: "web", to: "db", style: "sync" } }], ["connected Web → DB"]],
    ["mouse rename", (ui) => { ui.mouse("press", ui.find("API")); ui.mouse("release", ui.find("API")); ui.mouse("click", ui.find("API"), { clickCount: 2 }); ui.type("2"); ui.press(KEY.enter); },
      [{ op: "update_node", node: "api", label: "API2" }], ["renamed API to API2"]],
    ["mouse select", (ui) => { ui.drag({ x: ui.find("API").x, y: 20 }, ui.find("DB"), { shift: true }); ui.press("d"); },
      [{ op: "remove_node", node: "api" }, { op: "remove_node", node: "db" }], ["removed API (and its 2 connections)", "removed DB (and its 1 connection)"]],
    ["move", (ui) => ui.press(KEY.right, "m", KEY.down, KEY.down, KEY.enter),
      [{ op: "move", node: "api", x: 0, y: 0 }], ["moved API next to"]],
  ];
  for (const [name, edit, changes, summary] of cases) {
    const ui = open(SPEC);
    edit(ui);
    assert.equal(ui.sent.length, 0, `${name}: nothing is sent before the send key`);
    ui.press("s");
    assert.equal(ui.sent.length, 1, name);
    const [sent] = ui.sent;
    if (name === "move") {
      const move = sent!.changes[0] as { op: string; node: string; x: number; y: number };
      assert.deepEqual([move.op, move.node, sent!.changes.length], ["move", "api", 1]);
      assert.ok(move.y > 0, "moving down pins the node lower");
      assert.ok(sent!.summary[0]!.startsWith(summary[0]!));
    } else {
      assert.deepEqual(sent!.changes, changes, name);
      assert.deepEqual(sent!.summary, summary, name);
    }
    assert.ok(ui.unchanged(), `${name}: the original spec is untouched`);
  }
});

test("undo and redo walk the edit history", () => {
  const ui = open(SPEC);
  ui.press("d", "u");
  ui.press("s");
  assert.equal(ui.sent.length, 0, "nothing to send after undoing every edit");
  ui.press("r", "s");
  assert.deepEqual(ui.sent[0]!.changes, [{ op: "remove_node", node: "web" }]);
});

test("closing with unsent changes keeps them and sends nothing", () => {
  const ui = open(SPEC);
  ui.press("d", KEY.esc);
  assert.equal(ui.closed(), true);
  assert.equal(ui.view.draft()?.work.nodes.length, 2);
  assert.equal(ui.sent.length, 0);
});

test("the overlay keeps every line within the width and the canvas pans", () => {
  const nodes = Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, label: `Service ${i}` }));
  const ui = open({ nodes, edges: nodes.slice(1).map((n, i) => ({ from: `n${i}`, to: n.id })) });
  for (const width of [10, 30, 80]) assert.ok(ui.view.render(width).every((l) => visibleWidth(l) <= width));
  const before = ui.view.render(40).join("\n");
  ui.press("L", "L");
  assert.notEqual(ui.view.render(40).join("\n"), before);
  ui.press("?");
  assert.ok(ui.view.render(80).some((l) => l.includes("undo")));
});

test("dragging a node pins it where it is dropped, past the left and top edges too, as one undo step", () => {
  const ui = open(SPEC);
  const from = ui.find("Web");
  ui.drag(from, { x: from.x + 6, y: from.y + 8 });
  assert.deepEqual(ui.find("Web"), { x: from.x + 6, y: from.y + 8 });
  const api = ui.find("API");
  const db = ui.find("DB");
  ui.mouse("press", api);
  for (const x of [api.x - 10, api.x - 40]) ui.mouse("drag", { x, y: api.y - 5 });
  ui.mouse("release", { x: api.x - 40, y: api.y - 5 });
  ui.press("s");
  const moves = ui.sent[0]!.changes as { op: string; node: string; x: number; y: number }[];
  assert.deepEqual(moves.map((m) => [m.op, m.node]), [["move", "web"], ["move", "api"]]);
  assert.ok(moves[1]!.y < 0, "a pin above the automatic layout is negative");
  assert.deepEqual(ui.find("DB"), db, "the rest of the screen stays still");
  const again = open(SPEC);
  again.drag(from, { x: from.x + 6, y: from.y + 8 });
  again.press("u", "s");
  assert.equal(again.sent.length, 0);
});

test("a keyboard move gets past the boxes and edges in its way", () => {
  const ui = open({ nodes: [{ id: "a", label: "Aa" }, { id: "b", label: "Bb" }, { id: "c", label: "Cc" }], edges: [{ from: "a", to: "c" }] });
  const top = () => ui.lines().findIndex((l) => l.includes("Bb"));
  ui.press(KEY.down, "m");
  const start = top();
  assert.ok(start > ui.find("Aa").y);
  for (let i = 0; i < 6; i += 1) ui.press(KEY.up);
  assert.ok(top() < ui.find("Aa").y, "it ends above the node it started below");
});

test("locked editing refuses edits by keyboard and mouse", () => {
  const ui = open(SPEC);
  ui.press("l", "d", "o");
  ui.drag(ui.find("Web"), { x: 40, y: 20 });
  assert.ok(ui.lines().some((l) => l.includes("no changes")));
  assert.ok(ui.lines().at(-1)!.includes("press l to unlock"));
  ui.press("l", "d", "s");
  assert.equal(ui.sent.length, 1);
});

test("a note goes with the edits, and discard drops the edits but can be undone", () => {
  const ui = open(SPEC);
  ui.press("n");
  ui.type("Keep it small");
  ui.press(KEY.enter, "s");
  assert.equal(ui.sent.length, 0, "a note alone is not an edit");
  ui.press("d", "D", "s");
  assert.equal(ui.sent.length, 0);
  ui.press("u", "s");
  assert.deepEqual([ui.sent[0]!.note, ui.sent[0]!.changes], ["Keep it small", [{ op: "remove_node", node: "web" }]]);
});

test("a send refused because the agent changed the diagram puts the edits on the new version", () => {
  const newer = parseDiagram({ ...SPEC, nodes: [...SPEC.nodes, { id: "q", label: "Queue" }] });
  assert.ok(newer.ok);
  const current: Surface = { id: "arch", title: "Architecture", version: 2, spec: newer.diagram };
  const ui = open(SPEC, (s) => (s.baseVersion === 2 ? { ok: true, surface: { ...current, version: 3, spec: s.spec } } : { ok: false, error: "Changed meanwhile.", current }));
  ui.press("d", "s");
  assert.ok(ui.lines().at(-1)!.includes("Changed meanwhile."));
  ui.press("s");
  assert.deepEqual(ui.sent[1]!.changes, [{ op: "remove_node", node: "web" }]);
  assert.deepEqual(ui.sent[1]!.spec.nodes.map((n) => n.id), ["api", "db", "q"]);
});

const TWO = { nodes: [{ id: "web", label: "Web" }, { id: "api", label: "API" }] };
const ops = (sent: Sent | undefined) => (sent?.changes ?? []).map((c) => `${c.op} ${c.node}`);

test("edits that no longer fit are shown to be discarded and the others move to the agent's version", () => {
  const agent = parseDiagram({ nodes: [{ id: "web", label: "Web" }] });
  assert.ok(agent.ok);
  let refused = false;
  const ui = open(TWO, (s) => {
    if (refused) return { ok: true, surface: { id: "arch", title: "A", version: 3, spec: s.spec } };
    refused = true;
    return { ok: false, error: "Changed meanwhile.", current: { id: "arch", title: "A", version: 2, spec: agent.diagram } };
  });
  ui.press("d", "\t", "e");
  ui.press(...Array(3).fill(KEY.backspace));
  ui.type("Gateway");
  ui.press(KEY.enter, "s");
  assert.ok(ui.lines().some((l) => l.includes("renamed API to Gateway")), ui.lines().join("\n"));
  ui.press(KEY.enter, "s");
  assert.deepEqual(ui.sent.at(-1)!.changes, [{ op: "remove_node", node: "web" }]);
});

test("alt-clicking a second box adds it to the selected one", () => {
  const ui = open(TWO);
  const api = ui.find("API");
  ui.mouse("press", api, { alt: true });
  ui.mouse("release", api, { alt: true });
  ui.mouse("click", api, { alt: true });
  ui.press("d", "s");
  assert.deepEqual(ops(ui.sent[0]), ["remove_node web", "remove_node api"]);
});

test("moving a node away and back is not an edit", () => {
  const ui = open(TWO);
  ui.press("m", KEY.right, KEY.left, KEY.enter, "s");
  assert.equal(ui.sent.length, 0);
});

test("a node deleted and added again under the same label is a change", () => {
  const ui = open({ nodes: [{ id: "web", label: "Web", ref: "src/web.ts", x: 80, y: 80 }, { id: "api", label: "API" }] });
  ui.press("d", "a");
  ui.type("Web");
  ui.press(KEY.enter, "s");
  assert.deepEqual(ui.sent[0]?.changes.map((c) => c.op), ["remove_node", "add_node"]);
});

test("a connect drag released over the header links nothing hidden there", () => {
  // Far enough apart that panning can put the upper box above the canvas.
  const ui = open({ nodes: [{ id: "web", label: "Web", x: 0, y: 0 }, { id: "api", label: "API", x: 0, y: 20 * 16 }] });
  const [hidden, source] = [ui.find("Web"), ui.find("API")];
  ui.mouse("click", source);
  const handle = ui.find("●");
  assert.ok(handle.y > source.y, "the handle is on the lower box");
  // Scroll until the upper box sits just above the canvas: under the header row.
  ui.mouse("wheel", source, { wheelDelta: hidden.y });
  ui.drag({ x: handle.x, y: handle.y - hidden.y }, { x: hidden.x, y: 0 });
  ui.press("s");
  assert.equal(ui.sent.length, 0, JSON.stringify(ui.sent[0]?.summary));
});

test("a connect drag released over the status rows links nothing hidden there", () => {
  // The second box starts below the 27 canvas rows of a 30 row screen.
  const ui = open({ nodes: [{ id: "web", label: "Web", x: 0, y: 0 }, { id: "api", label: "API", x: 0, y: 27 * 16 }] });
  ui.drag(ui.find("●"), { x: 2, y: 28 });
  ui.press("s");
  assert.equal(ui.sent.length, 0, JSON.stringify(ui.sent[0]?.summary));
});
