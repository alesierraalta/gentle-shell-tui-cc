import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import diagrams from "../../extensions/diagrams.ts";
import { groupBoxes, layoutDiagram } from "../../src/diagram/layout.ts";
import { renderDiagram } from "../../src/diagram/render.ts";
import { type Diagram, parseDiagram } from "../../src/diagram/spec.ts";
import { DiagramView, type Sent, type Surface } from "../../src/diagram/view.ts";

const KEY = { up: "\u001b[A", down: "\u001b[B", right: "\u001b[C", left: "\u001b[D", enter: "\r", esc: "\u001b", erase: "\u007f" };

const parse = (raw: unknown): Diagram => {
  const result = parseDiagram(raw);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.diagram;
};

const SPEC = {
  nodes: [
    { id: "web", label: "Web", group: "front" },
    { id: "cdn", label: "CDN", group: "front" },
    { id: "api", label: "API", group: "back" },
    { id: "db", label: "DB", group: "back" },
    { id: "log", label: "Log" },
  ],
  edges: [{ from: "web", to: "api" }, { from: "api", to: "db" }],
  groups: [{ id: "front", label: "Frontside" }, { id: "back", label: "Backside", description: "Services" }],
};

function open(raw: unknown = SPEC, paint: (role: string, text: string) => string = (_role, text) => text) {
  const surface: Surface = { id: "arch", title: "Architecture", version: 1, spec: parse(raw) };
  const sent: Sent[] = [];
  let closed = false;
  const view = new DiagramView({
    surface,
    theme: { fg: paint, bold: (text: string) => text },
    keybindings: { matches: () => false },
    mouse: true,
    rows: () => 40,
    requestRender: () => {},
    done: () => {
      closed = true;
    },
    send: (s) => {
      sent.push(s);
      return { ok: true, surface: { ...surface, version: s.baseVersion + 1, spec: s.spec } };
    },
  });
  const lines = (width = 160) => view.render(width);
  const screen = () => lines().join("\n");
  const find = (text: string) => {
    const y = lines().findIndex((l) => l.includes(text));
    assert.ok(y >= 0, `${text} is on screen`);
    return { x: visibleWidth(lines()[y]!.slice(0, lines()[y]!.indexOf(text))), y };
  };
  const mouse = (type: TuiMouseEvent["type"], at: { x: number; y: number }, extra: Partial<TuiMouseEvent> = {}) =>
    view.handleMouse({ type, button: "left", ...at, screenX: at.x, screenY: at.y, width: 160, height: 40, shift: false, alt: false, ctrl: false, ...extra });
  const drag = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    mouse("press", from);
    mouse("drag", to);
    mouse("release", to);
  };
  const click = (at: { x: number; y: number }, clickCount = 1) => {
    mouse("press", at);
    mouse("release", at);
    mouse("click", at, { clickCount });
  };
  const press = (...keys: string[]) => keys.forEach((k) => view.handleInput(k));
  const type = (text: string) => [...text].forEach((ch) => view.handleInput(ch));
  const changes = () => {
    const before = sent.length;
    press("s");
    return sent.length > before ? (sent.at(-1)!.changes as Record<string, unknown>[]) : [];
  };
  return { view, press, type, sent, changes, lines, screen, find, mouse, drag, click, closed: () => closed };
}

const groupChanges = (changes: Record<string, unknown>[]) => changes.filter((c) => c.op !== "move");

test("M moves the node to another group, to none, or to a new one", () => {
  const ui = open();
  ui.press("M");
  assert.match(ui.screen(), /No group[^]*Frontside {2}\(current\)[^]*Backside[^]*New group…/);
  ui.press(KEY.down, KEY.enter);
  assert.deepEqual(ui.changes(), [{ op: "update_node", node: "web", group: "back" }]);
  ui.press("M", KEY.up, KEY.up, KEY.enter);
  assert.deepEqual(ui.changes(), [{ op: "update_node", node: "web", group: null }]);
  ui.press("M", KEY.up, KEY.enter);
  ui.type("Edge");
  ui.press(KEY.enter);
  assert.deepEqual(ui.changes(), [{ op: "add_group", group: { id: "edge", label: "Edge" } }, { op: "update_node", node: "web", group: "edge" }]);
});

/** Far below every box of the layout. */
const below = (ui: ReturnType<typeof open>, label: string) => ({ x: ui.find(label).x, y: 36 });

test("dragging a node out of its group takes it out, in one undo step", () => {
  const ui = open();
  ui.drag(ui.find("Web"), below(ui, "Web"));
  assert.deepEqual(groupChanges(ui.changes()), [{ op: "update_node", node: "web", group: null }]);
  const again = open();
  again.drag(again.find("Web"), below(again, "Web"));
  again.press("u");
  assert.deepEqual(again.changes(), [], "one undo takes back the move and the group");
});

/** A group wide enough to have room between its two members. */
const ROOMY = {
  nodes: [{ id: "log", label: "Log", x: 320, y: 0 }, { id: "a", label: "Alpha", group: "g", x: 0, y: 160 }, { id: "b", label: "Beta", group: "g", x: 640, y: 160 }],
  groups: [{ id: "g", label: "Wide" }],
};

test("a node dropped inside another group's box joins it, from the keyboard too", () => {
  const joined = [{ op: "update_node", node: "log", group: "g" }];
  const ui = open(ROOMY);
  const from = ui.find("Log");
  ui.drag(from, { x: from.x, y: ui.find("Alpha").y });
  assert.deepEqual(groupChanges(ui.changes()), joined);
  const keys = open(ROOMY);
  keys.press("m", ...Array<string>(10).fill(KEY.down), KEY.enter);
  assert.deepEqual(groupChanges(keys.changes()), joined);
});

test("a group's only member stays in it when dropped outside", () => {
  const ui = open({ nodes: [{ id: "solo", label: "Solo", group: "g" }, { id: "log", label: "Log" }], groups: [{ id: "g", label: "Lonely" }] });
  ui.drag(ui.find("Solo"), below(ui, "Solo"));
  assert.deepEqual(groupChanges(ui.changes()), []);
});

test("a move by keyboard changes the group when it is kept, not before", () => {
  const ui = open();
  ui.press("m", ...Array<string>(30).fill(KEY.down), KEY.enter);
  assert.deepEqual(groupChanges(ui.changes()), [{ op: "update_node", node: "web", group: null }]);
});

test("G selects a group to rename, describe and ungroup it", () => {
  const ui = open();
  ui.press("G");
  assert.match(ui.screen(), /Group Frontside · 2 nodes/);
  ui.press("G");
  assert.match(ui.screen(), /Group Backside · 2 nodes · Services/);
  ui.press("e");
  ui.type(" tier");
  ui.press(KEY.enter, "i", KEY.erase);
  ui.type("!");
  ui.press(KEY.enter);
  assert.deepEqual(ui.changes(), [{ op: "update_group", group: "back", label: "Backside tier", description: "Service!" }]);
  ui.press("d");
  assert.deepEqual(ui.changes(), [{ op: "remove_group", group: "back" }]);
  ui.press("d");
  assert.deepEqual(ui.changes(), [], "a second press deletes no node");
});

test("a click on a group title selects it and a double click renames it", () => {
  const ui = open(SPEC, (role, text) => (role === "accent" ? `{${text}}` : text));
  const title = () => {
    const y = ui.lines().findIndex((l) => l.includes("Backside"));
    const plain = ui.lines()[y]!.replaceAll(/[{}]/g, "");
    return { x: plain.indexOf("Backside"), y };
  };
  ui.click(title());
  assert.match(ui.screen(), /Group Backside/);
  assert.ok(ui.lines().slice(1, -2).some((l) => /\{[^}]*Backside/.test(l)), "the selected title is lit");
  ui.click(title(), 2);
  ui.type("2");
  ui.press(KEY.enter);
  assert.deepEqual(ui.changes(), [{ op: "update_group", group: "back", label: "Backside2" }]);
});

test("a locked diagram selects a group and changes nothing", () => {
  const ui = open();
  ui.press("l", "G", "d", "e", "m", "M");
  assert.match(ui.screen(), /Group Frontside[^]*View only/);
  ui.drag(ui.find("Frontside"), below(ui, "Frontside"));
  ui.press("l");
  assert.deepEqual(ui.changes(), []);
});

test("dragging a group title moves its members and keeps them in it, as one undo step", () => {
  const ui = open();
  const title = ui.find("Frontside");
  ui.drag(title, { x: title.x + 4, y: title.y + 24 });
  const changes = ui.changes();
  assert.deepEqual(changes.map((c) => [c.op, c.node]), [["move", "web"], ["move", "cdn"]]);
  const again = open();
  again.drag(again.find("Frontside"), { x: title.x + 4, y: title.y + 24 });
  again.press("u");
  assert.deepEqual(again.changes(), []);
});

test("m on a selected group moves its members by keyboard", () => {
  const ui = open();
  ui.press("G", "m", KEY.down, KEY.enter);
  assert.deepEqual(ui.changes().map((c) => [c.op, c.node]), [["move", "web"], ["move", "cdn"]]);
});

test("a new connection is selected, so it can be labelled at once", () => {
  const ui = open();
  ui.press("c", KEY.down, KEY.enter);
  assert.match(ui.screen(), /Web → CDN · sync · e relabels/);
  ui.press("e");
  ui.type("pulls");
  ui.press(KEY.enter);
  assert.equal((ui.changes()[0]!.edge as { label: string }).label, "pulls");
});

const agent = (patch: (d: Diagram) => Diagram, version = 2): Surface => ({ id: "arch", title: "Architecture", version, spec: patch(parse(SPEC)) });
const rename = (id: string, label: string) => (d: Diagram) => ({ ...d, nodes: d.nodes.map((n) => (n.id === id ? { ...n, label } : n)) });

test("an agent update is shown at once, with the unsent edits replayed on it", () => {
  const ui = open();
  ui.press("M", KEY.down, KEY.enter);
  ui.view.update(agent(rename("api", "Gateway")));
  assert.match(ui.screen(), /v2[^]*Gateway[^]*your 1 unsent change is on it: renamed API to Gateway/);
  assert.deepEqual(ui.changes(), [{ op: "update_node", node: "web", group: "back" }]);
  assert.equal(ui.sent[0]!.baseVersion, 2);
});

test("an agent update lists the edits it made impossible", () => {
  const ui = open();
  ui.press("e");
  ui.type("!");
  ui.press(KEY.enter);
  ui.view.update(agent((d) => ({ ...d, nodes: d.nodes.filter((n) => n.id !== "web"), edges: d.edges.filter((e) => e.from !== "web") })));
  assert.match(ui.screen(), /no longer fit[^]*renamed Web to Web!/);
});

test("an agent update waits for a text prompt and for a drag", () => {
  const ui = open();
  ui.press("e");
  ui.type("!");
  ui.view.update(agent(rename("api", "Gateway")));
  assert.doesNotMatch(ui.screen(), /Gateway/);
  assert.match(stripVTControlCharacters(ui.screen()), /Label: > Web!/);
  ui.press(KEY.enter);
  assert.match(ui.screen(), /Gateway/);
  assert.deepEqual(ui.changes(), [{ op: "update_node", node: "web", label: "Web!" }]);

  const dragging = open();
  const from = dragging.find("Log");
  dragging.mouse("press", from);
  dragging.mouse("drag", { x: from.x + 6, y: from.y + 1 });
  dragging.view.update(agent(rename("api", "Gateway")));
  assert.doesNotMatch(dragging.screen(), /Gateway/);
  dragging.mouse("release", { x: from.x + 6, y: from.y + 1 });
  assert.match(dragging.screen(), /Gateway/);
  assert.deepEqual(dragging.changes().map((c) => c.op), ["move"]);
});

test("the group picker and a selected group fit any width", () => {
  const ui = open();
  for (const key of ["M", KEY.esc, "G", "m", KEY.esc, "?"]) {
    ui.press(key);
    for (const width of [10, 30, 80]) assert.ok(ui.lines(width).every((l) => visibleWidth(l) <= width));
  }
});

test("closing keeps the unsent edits in memory and reopening shows them, on the agent's newer version too", async () => {
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  const userMessages: unknown[] = [];
  const entries: unknown[] = [];
  diagrams({
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: any) => commands.set(name, command),
    on: (event: string, handler: any) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    sendUserMessage: (content: unknown) => userMessages.push(content),
    appendEntry: (_type: string, data: unknown) => entries.push(data),
  } as never);
  const run = (params: unknown) => tools.get("tui_diagram").execute("c", params, undefined, undefined, {});
  await run({ action: "show", id: "arch", title: "Arch", spec: SPEC });
  let screen = "";
  let closed = false;
  const visit = async (keys: (string | (() => Promise<unknown>))[]) => {
    await commands.get("diagram").handler("arch", {
      mode: "tui",
      hasUI: true,
      isIdle: () => true,
      ui: {
        notify: () => {},
        custom: async (factory: any) => {
          closed = false;
          const view = factory({ terminal: { rows: 40 }, requestRender: () => {} }, { fg: (_r: string, t: string) => t, bold: (t: string) => t }, { matches: () => false }, () => {
            closed = true;
          });
          screen = view.render(160).join("\n");
          for (const key of keys) {
            if (typeof key === "string") view.handleInput(key);
            else await key();
            screen = view.render(160).join("\n");
          }
        },
      },
    });
  };

  await visit(["d", "q"]);
  assert.equal(closed, true, "no question: the edits are kept");
  assert.equal(userMessages.length + entries.length, 0, "nothing is sent or recorded");
  await visit([]);
  assert.match(screen, /1 unsent change kept from before · s sends it · D discards/);

  await run({ action: "update", id: "arch", patch: { nodes: [{ id: "api", label: "Gateway" }] } });
  await visit([]);
  assert.match(screen, /v2[^]*Gateway[^]*your 1 unsent change is on it/);
  assert.equal(userMessages.length, 0);

  // While it is open, the tool's update reaches the editor.
  await visit([() => run({ action: "update", id: "arch", patch: { nodes: [{ id: "db", label: "Store" }] } })]);
  assert.match(screen, /v3[^]*Store/);

  for (const handler of handlers.get("session_start")!) await handler({}, { sessionManager: { getBranch: () => [] } });
  await run({ action: "show", id: "arch", title: "Arch", spec: SPEC });
  await visit([]);
  assert.match(screen, /no changes/);
});

test("selecting a group wider than the view shows its title", () => {
  const ui = open();
  ui.lines(); // Full level, chosen on the first draw.
  ui.press("G", "G");
  assert.ok(ui.lines(30).slice(1, -2).some((l) => l.includes("Backside")));
});

test("a grown group frame is clickable along its full title and accepts a node dropped into its widened side", () => {
  const spec = {
    nodes: [
      { id: "log", label: "Log", x: 240, y: 0 },
      { id: "solo", label: "Solo", group: "g", x: 16, y: 160 },
    ],
    groups: [{ id: "g", label: "1. Independent verification stage" }],
  };
  const parsed = parse(spec);
  for (const level of ["compact", "full"] as const) {
    const layout = layoutDiagram(parsed, level);
    assert.deepEqual(groupBoxes(parsed, layout.nodes), layout.groups);
  }
  const ui = open(spec);
  ui.press("-");
  const tail = ui.find("stage");
  ui.click(tail);
  assert.match(ui.screen(), /Group 1\. Independent verification stage/);
  const from = ui.find("Log");
  ui.drag(from, { x: tail.x, y: ui.find("Solo").y });
  assert.deepEqual(groupChanges(ui.changes()), [{ op: "update_node", node: "log", group: "g" }]);
});

const drawn = (d: Diagram) => {
  const layout = layoutDiagram(d, "full");
  return stripVTControlCharacters(renderDiagram(d, { level: "full", width: layout.width + 20, height: layout.height + 20 }).lines.join("\n"));
};

test("an automatic group frame widens for its title past an edge label beside it", () => {
  const title = "0Q 数据库 API tsp tsp automatica";
  const d = parse({
    direction: "TB",
    groups: [{ id: "g0", label: title }],
    nodes: [
      { id: "n0", label: "tsp independiente verificar 数据库" },
      { id: "n1", label: "instalado independiente y revision candidato", group: "g0" },
      { id: "n2", label: "API revision API Recibo Recibo", group: "g0" },
      { id: "n3", label: "verificar 数据库 instalado revision", group: "g0" },
    ],
    edges: [{ from: "n2", to: "n2", label: "e928zabcdefghijk" }, { from: "n2", to: "n3" }, { from: "n0", to: "n2" }],
  });
  assert.ok(drawn(d).includes(` ${title} `));
  assert.ok(drawn(d).includes("e928zabcdefghijk"));
});

test("a group title stays when an edge runs along its frame's top row", () => {
  const d = parse({
    direction: "TB",
    groups: [{ id: "g1", label: "1Q revision y" }, { id: "g2", label: "2Q verificar independiente 数据库 automatica independiente automatica y API" }],
    nodes: [
      { id: "n0", label: "n0", group: "g1", x: 564, y: 507 },
      { id: "n1", label: "n1" },
      { id: "n2", label: "n2", x: 525, y: 452 },
      { id: "n3", label: "n3", group: "g2" },
      { id: "n4", label: "y Recibo instalado API tsp", x: 60, y: 444 },
    ],
    edges: [{ from: "n4", to: "n3" }],
  });
  assert.ok(drawn(d).includes(" 1Q revision y "));
});

test("a frame does not grow further over a neighbour it already overlaps", () => {
  const title = "1Q API verificar Recibo automatica independiente tsp automatica API";
  const d = parse({
    direction: "LR",
    groups: [{ id: "g0", label: "0Q instalado independiente" }, { id: "g1", label: title }, { id: "g2", label: "2Q verificar verificar automatica revision API API" }],
    nodes: [
      { id: "n0", label: "n0", group: "g2", x: 603, y: 497 },
      { id: "n1", label: "n1", group: "g0" },
      { id: "n2", label: "n2", x: 34, y: 662 },
      { id: "n5", label: "n5", x: 135, y: 619 },
      { id: "n6", label: "n6", group: "g1" },
      { id: "n7", label: "verificar tsp automatica automatica Recibo", group: "g1", x: 630, y: 671 },
    ],
    edges: [{ from: "n2", to: "n0" }, { from: "n1", to: "n0", label: "e692zabcdefghijk" }, { from: "n0", to: "n1" }],
  });
  assert.ok(drawn(d).includes(` ${title} `));
  const layout = layoutDiagram(d, "full");
  // Fresh rectangles belong to no layout, so they give the frames before any growth.
  const tight = groupBoxes(d, layout.nodes.map((box) => ({ ...box })));
  const shared = (frames: typeof tight, a: number, b: number) => {
    const [p, q] = [frames[a]!, frames[b]!];
    return Math.max(0, Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x)) * Math.max(0, Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y));
  };
  assert.ok(shared(tight, 1, 2) > 0, "the pins make these frames overlap");
  for (const [a, b] of [[0, 1], [0, 2], [1, 2]] as const) assert.ok(shared(layout.groups, a, b) <= shared(tight, a, b), `frames ${a} and ${b}`);
});

test("a frame grows for its title across edges that only run along its top row", () => {
  const title = "2Q API API automatica API tsp instalado";
  const d = parse({
    direction: "TB",
    groups: [{ id: "g0", label: "0Q 数据库 instalado Recibo Recibo" }, { id: "g1", label: "1Q candidato" }, { id: "g2", label: title }],
    nodes: [
      { id: "n0", label: "n0" },
      { id: "n1", label: "n1", group: "g1" },
      { id: "n2", label: "n2", x: 510, y: 566 },
      { id: "n4", label: "n4", group: "g0" },
      { id: "n5", label: "n5", group: "g2", x: 676, y: 75 },
      { id: "n7", label: "n7", group: "g2", x: 222, y: 584 },
      { id: "n8", label: "automatica verificar revision candidato candidato" },
    ],
    edges: [{ from: "n5", to: "n7" }, { from: "n7", to: "n1" }, { from: "n1", to: "n5" }, { from: "n4", to: "n0" }, { from: "n5", to: "n4" }],
  });
  const layout = layoutDiagram(d, "compact");
  const text = stripVTControlCharacters(renderDiagram(d, { level: "compact", width: layout.width + 20, height: layout.height + 20 }).lines.join("\n"));
  assert.ok(text.includes(` ${title} `));
});
