import assert from "node:assert/strict";
import { test } from "node:test";
import { type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { renderDiagram } from "../../src/diagram/render.ts";
import { type Diagram, parseDiagram } from "../../src/diagram/spec.ts";
import { DiagramView, type Sent, type SendResult, type Surface } from "../../src/diagram/view.ts";

const KEY = { up: "\u001b[A", down: "\u001b[B", right: "\u001b[C", left: "\u001b[D", enter: "\r", esc: "\u001b", tab: "\t", back: "\u001b[Z", del: "\u007f" };

const parse = (raw: unknown): Diagram => {
  const result = parseDiagram(raw);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.diagram;
};

const SPEC = {
  nodes: [{ id: "web", label: "Web", kind: "client" }, { id: "api", label: "API" }, { id: "db", label: "DB", kind: "database" }],
  edges: [{ from: "web", to: "api", label: "calls" }, { from: "api", to: "db" }],
};

/** Every painted run as `{role:text}`. */
const roles = (_role: string, text: string) => `{${_role}:${text}}`;

function open(raw: unknown = SPEC, o: { paint?: (role: string, text: string) => string; answer?: (sent: Sent) => SendResult } = {}) {
  const surface: Surface = { id: "arch", title: "Architecture", version: 1, spec: parse(raw) };
  const sent: Sent[] = [];
  let width = 120;
  const view = new DiagramView({
    surface,
    theme: { fg: o.paint ?? ((_role: string, text: string) => text), bold: (text: string) => text },
    keybindings: { matches: () => false },
    mouse: true,
    rows: () => 30,
    requestRender: () => {},
    done: () => {},
    send: (s) => {
      sent.push(s);
      return o.answer?.(s) ?? { ok: true, surface: { ...surface, version: s.baseVersion + 1, spec: s.spec } };
    },
  });
  const lines = (w = width) => view.render((width = w));
  const screen = () => lines().join("\n");
  const find = (text: string) => {
    const all = lines().slice(0, -2);
    const y = all.findIndex((l) => l.includes(text));
    assert.ok(y >= 0, `${text} is on screen:\n${screen()}`);
    return { x: visibleWidth(all[y]!.slice(0, all[y]!.indexOf(text))), y };
  };
  const mouse = (type: TuiMouseEvent["type"], at: { x: number; y: number }, extra: Partial<TuiMouseEvent> = {}) =>
    view.handleMouse({ type, button: "left", ...at, screenX: at.x, screenY: at.y, width: 120, height: 30, shift: false, alt: false, ctrl: false, ...extra });
  const click = (at: { x: number; y: number }, clickCount = 1) => {
    mouse("press", at);
    mouse("release", at);
    mouse("click", at, { clickCount });
  };
  const press = (...keys: string[]) => keys.forEach((k) => view.handleInput(k));
  const type = (text: string) => [...text].forEach((ch) => view.handleInput(ch));
  const details = () => lines().at(-2)!;
  const changes = () => {
    press("s");
    return sent.at(-1)?.changes ?? [];
  };
  return { view, sent, lines, screen, find, mouse, click, press, type, details, changes };
}

const drawn = (raw: unknown) => renderDiagram(parse(raw), { level: "full", width: 200, paint: roles }).lines.join("\n");

test("a node's border wears its color, else its kind's, and an unknown color falls back", () => {
  const one = (node: object) => /\{(\w+):┌/.exec(drawn({ nodes: [{ id: "n", label: "N", ...node }] }))![1];
  const kinds = ["service", "function", "database", "storage", "queue", "cache", "client", "external", "note"].map((kind) => one({ kind }));
  assert.deepEqual(kinds, ["mdLink", "thinkingHigh", "success", "syntaxVariable", "warning", "error", "accent", "muted", "syntaxString"]);
  const colors = ["blue", "green", "yellow", "red", "purple", "teal", "pink", "gold", "gray"].map((color) => one({ kind: "note", color }));
  assert.deepEqual(colors, ["mdLink", "success", "warning", "error", "thinkingHigh", "syntaxVariable", "accent", "syntaxString", "muted"]);
  assert.equal(one({ kind: "queue", color: "chartreuse" }), "warning");
  assert.equal(one({ kind: "queue", status: "risk" }), "error");
  assert.equal(one({ kind: "queue", status: "deprecated" }), "dim");
});

test("groups and edges wear their color, else their default tone", () => {
  const two = (edge: object) => drawn({ nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }], edges: [{ from: "a", to: "b", ...edge }] });
  const head = (edge: object) => /\{(\w+):[^{}]*▶/.exec(two(edge))![1];
  assert.deepEqual(["sync", "async", "data", "dependency"].map((style) => head({ style })), ["borderMuted", "warning", "mdLink", "dim"]);
  assert.equal(head({ style: "async", color: "green" }), "success");
  const group = (color?: string) => drawn({ groups: [{ id: "g", label: "Core", color }], nodes: [{ id: "a", label: "A", group: "g" }] });
  assert.match(group("red"), /\{error:[^{}]*╭/);
  assert.match(group("red"), /\{error:[^{}]*Core/);
  assert.match(group(), /\{borderMuted:[^{}]*╭/);
  assert.match(group(), /\{muted:[^{}]*Core/);
});

test("the selected node stays recognisable without colour, over any node colour", () => {
  const ui = open({ nodes: [{ id: "a", label: "A", color: "pink" }, { id: "b", label: "B", color: "pink" }] });
  assert.match(ui.screen(), /║ A/);
  assert.match(ui.screen(), /│ B/);
});

test("tab selects the node's edges, shown by their glyphs and the details line, and esc clears it", () => {
  const ui = open();
  ui.press(KEY.right);
  ui.press(KEY.tab);
  assert.match(ui.details(), /Web → API · sync · calls/);
  assert.match(ui.screen(), /═/);
  assert.match(ui.screen(), /▷/);
  assert.doesNotMatch(ui.screen(), /║/);
  ui.press(KEY.tab);
  assert.match(ui.details(), /API → DB · sync/);
  ui.press(KEY.back);
  assert.match(ui.details(), /Web → API/);
  ui.press(KEY.esc);
  assert.match(ui.details(), /Nothing selected/);
  assert.doesNotMatch(ui.screen(), /═|║/);
  ui.press(KEY.right);
  assert.match(ui.screen(), /║/);
});

test("delete removes only the selected edge and leaves nothing selected", () => {
  const ui = open();
  ui.press(KEY.tab, "d", "d");
  assert.match(ui.details(), /Nothing selected/);
  assert.deepEqual(ui.changes(), [{ op: "remove_edge", edge: "web->api" }]);
});

test("a click on an edge or its label selects it, a click on empty canvas clears it", () => {
  const ui = open();
  const label = ui.find("calls");
  ui.click(label);
  assert.match(ui.details(), /Web → API/);
  ui.click({ x: 100, y: 25 });
  assert.match(ui.details(), /Nothing selected/);
  ui.click(ui.find("▶"));
  assert.match(ui.details(), /→ (API|DB)/);
});

test("the edge under the pointer is highlighted until it leaves", () => {
  const ui = open(SPEC, { paint: roles });
  const at = () => /\{accent:[^{}]*calls/.test(ui.screen());
  const plain = open();
  const label = plain.find("calls");
  ui.lines();
  assert.equal(at(), false);
  assert.equal(ui.mouse("move", label, { button: "none" }).render, true);
  assert.equal(at(), true);
  assert.equal(ui.mouse("move", label, { button: "none" }).render, false);
  ui.mouse("move", { x: 100, y: 25 }, { button: "none" });
  assert.equal(at(), false);
});

test("e, enter or a double click edits an edge label, and an empty one removes it", () => {
  const ui = open();
  ui.press(KEY.tab, "e");
  ui.type(`${KEY.del.repeat(5)}reads`);
  ui.press(KEY.enter);
  assert.match(ui.screen(), /reads/);
  assert.deepEqual(ui.changes(), [{ op: "update_edge", edge: "web->api", label: "reads" }]);
  ui.click(ui.find("reads"), 2);
  ui.type(KEY.del.repeat(5));
  ui.press(KEY.enter);
  assert.deepEqual(ui.changes(), [{ op: "update_edge", edge: "web->api", label: null }]);
  ui.press(KEY.enter);
  ui.press("\u001b[200~a\u001b]0;x\u0007b\u001b[201~");
  ui.press(KEY.enter);
  assert.deepEqual(ui.changes(), [{ op: "update_edge", edge: "web->api", label: "ab" }]);
});

test("k picks an edge's style from the closed list", () => {
  const ui = open();
  ui.press(KEY.tab, "k");
  assert.match(ui.screen(), /▶ sync {2}\(current\)\n {2}async\n {2}data\n {2}dependency/);
  ui.press(KEY.enter);
  assert.match(ui.lines()[0]!, /no changes/);
  ui.press("k", KEY.down, KEY.down, KEY.enter);
  assert.match(ui.details(), /Web → API · data · calls/);
  assert.deepEqual(ui.changes(), [{ op: "update_edge", edge: "web->api", style: "data" }]);
});

test("k picks a node's kind and p its status, none clearing it", () => {
  const ui = open();
  ui.press("k");
  assert.match(ui.screen(), /▶ client {2}\(current\)/);
  ui.press(KEY.up, KEY.enter);
  assert.deepEqual(ui.changes(), [{ op: "update_node", node: "web", kind: "cache" }]);
  ui.press("p");
  assert.match(ui.screen(), /▶ none {2}\(current\)\n {2}planned\n {2}existing\n {2}deprecated\n {2}risk/);
  ui.press(KEY.down, KEY.enter);
  assert.deepEqual(ui.changes(), [{ op: "update_node", node: "web", status: "planned" }]);
  ui.press("p", KEY.up, KEY.enter);
  assert.deepEqual(ui.changes(), [{ op: "update_node", node: "web", status: null }]);
  ui.press("p", KEY.down, KEY.esc);
  assert.match(ui.lines()[0]!, /no changes/);
});

test("a picker takes one node or edge, and fits any width", () => {
  const ui = open();
  ui.press(" ", KEY.right, " ", "k");
  assert.match(ui.lines().at(-1)!, /Select one node/);
  ui.press(KEY.esc, "k");
  for (const width of [120, 20, 8]) for (const line of ui.lines(width)) assert.ok(visibleWidth(line) <= width, `${width}: ${line}`);
});

test("the new edits are refused while locked", () => {
  const ui = open();
  ui.press("l");
  for (const key of ["k", "p"]) {
    ui.press(key);
    assert.match(ui.lines().at(-1)!, /View only/);
  }
  ui.press(KEY.tab);
  assert.match(ui.details(), /Web → API/);
  for (const key of ["e", "k", "d", KEY.enter]) {
    ui.press(key);
    assert.match(ui.lines().at(-1)!, /View only/);
  }
  ui.click(ui.find("calls"), 2);
  assert.doesNotMatch(ui.lines().at(-1)!, /Label:/);
  assert.match(ui.lines()[0]!, /no changes/);
});

test("undo, redo, discard and a rebase cover the new edits", () => {
  let agent: Surface | undefined;
  const ui = open(SPEC, { answer: () => ({ ok: false, error: "The diagram changed.", current: agent }) });
  ui.press("k", KEY.up, KEY.enter, "p", KEY.down, KEY.enter, KEY.tab, "k", KEY.down, KEY.enter, "e");
  ui.type("!");
  ui.press(KEY.enter);
  assert.match(ui.lines()[0]!, /2 unsent changes/);
  ui.press("u", "u", "u", "u");
  assert.match(ui.lines()[0]!, /no changes/);
  ui.press("r", "r", "r", "r", "D");
  assert.match(ui.lines()[0]!, /no changes/);
  ui.press("u");
  agent = { id: "arch", title: "Architecture", version: 2, spec: parse({ ...SPEC, nodes: [...SPEC.nodes, { id: "q", label: "Queue" }] }) };
  const sent = ui.changes();
  assert.deepEqual(sent, [
    { op: "update_node", node: "web", kind: "cache", status: "planned" },
    { op: "update_edge", edge: "web->api", label: "calls!", style: "async" },
  ]);
  agent = undefined;
  assert.deepEqual(ui.changes(), sent);
});
