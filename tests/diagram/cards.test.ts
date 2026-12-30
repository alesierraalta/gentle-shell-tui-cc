import assert from "node:assert/strict";
import { test } from "node:test";
import { type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import diagrams from "../../extensions/diagrams.ts";
import { renderDiagram } from "../../src/diagram/render.ts";
import { type Diagram, parseDiagram } from "../../src/diagram/spec.ts";
import { DiagramView, type Sent } from "../../src/diagram/view.ts";

const KEY = { right: "\u001b[C", left: "\u001b[D", ctrlA: "\u0001", enter: "\r" };

const parse = (raw: unknown): Diagram => {
  const result = parseDiagram(raw);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.diagram;
};

const SPEC = {
  nodes: [{ id: "web", label: "Web", kind: "client" }, { id: "api", label: "API", ref: "src/api.ts:42" }, { id: "db", label: "DB", kind: "database" }],
  edges: [{ from: "web", to: "api" }, { from: "api", to: "db" }],
};

const draw = (raw: unknown, level: "full" | "compact" = "full", width = 100) => renderDiagram(parse(raw), { level, width }).lines;
const one = (node: object, level: "full" | "compact" = "full") => draw({ nodes: [{ id: "a", label: "Name", ...node }] }, level).join("\n");

function open(raw: unknown = SPEC) {
  const sent: Sent[] = [];
  const asked: (string | undefined)[] = [];
  const view = new DiagramView({
    surface: { id: "arch", title: "Architecture", version: 1, spec: parse(raw) },
    theme: { fg: (_role: string, text: string) => text, bold: (text: string) => text },
    keybindings: { matches: () => false },
    mouse: true,
    rows: () => 30,
    requestRender: () => {},
    done: (reference?: string) => asked.push(reference),
    send: (s) => {
      sent.push(s);
      return { ok: false, error: "kept" };
    },
  });
  const lines = () => view.render(120);
  const screen = () => lines().join("\n");
  const find = (text: string) => {
    const all = lines().slice(0, -2);
    const y = all.findIndex((l) => l.includes(text));
    assert.ok(y >= 0, `${text} is on screen:\n${screen()}`);
    return { x: visibleWidth(all[y]!.slice(0, all[y]!.indexOf(text))), y };
  };
  const mouse = (type: TuiMouseEvent["type"], at: { x: number; y: number }, extra: Partial<TuiMouseEvent> = {}) =>
    view.handleMouse({ type, button: "left", ...at, screenX: at.x, screenY: at.y, width: 120, height: 30, shift: false, alt: false, ctrl: false, ...extra });
  const click = (at: { x: number; y: number }) => {
    mouse("press", at);
    mouse("release", at);
    mouse("click", at, { clickCount: 1 });
  };
  const press = (...keys: string[]) => keys.forEach((k) => view.handleInput(k));
  const details = () => lines().at(-2)!;
  /** Top-left and bottom-right cells of the box holding `text`. */
  const corners = (text: string) => {
    const at = find(text);
    const all = lines();
    const chars = (y: number) => [...all[y]!];
    let top = at.y;
    while (!"┌╔○".includes(chars(top - 1)[at.x - 2] ?? "")) top -= 1;
    let bottom = at.y;
    while (!"└╚●".includes(chars(bottom + 1)[at.x - 2] ?? "")) bottom += 1;
    let right = at.x;
    while (!"│║╎├┤╟╢".includes(chars(at.y)[right] ?? "")) right += 1;
    return { in: { x: at.x - 2, y: top - 1 }, out: { x: right, y: bottom + 1 } };
  };
  return { view, sent, asked, lines, screen, find, mouse, click, press, details, corners };
}

test("D2 a kind with a glyph wears it before the label and keeps its word", () => {
  for (const level of ["full", "compact"] as const) {
    assert.match(one({ kind: "database" }, level), /≡ Name/);
    assert.match(one({ kind: "queue" }, level), /» Name/);
    assert.match(one({ kind: "function" }, level), /ƒ Name/);
    assert.match(one({ kind: "note" }, level), /¶ Name/);
    assert.match(one({ kind: "service" }, level), /│ Name/);
  }
  assert.match(one({ kind: "database" }), /database/);
  for (const glyph of "≡»ƒ¶+√×!") assert.equal(visibleWidth(glyph), 1, glyph);
});

test("D2 icon overrides the kind's glyph, by GPUI's names and aliases; an unknown one falls back to the kind's", () => {
  assert.match(one({ icon: "database" }), /≡ Name/);
  assert.match(one({ kind: "database", icon: "Kafka" }), /» Name/);
  assert.match(one({ icon: "square_function" }), /ƒ Name/);
  assert.match(one({ kind: "database", icon: "nope" }), /≡ Name/);
  assert.match(one({ kind: "database", icon: "__proto__" }), /≡ Name/);
});

test("D3 the card shows the whole description at full detail, above the kind", () => {
  const description = "Validates carts, takes payments and then writes every order down somewhere safe for later";
  const lines = draw({ nodes: [{ id: "a", label: "API", description }, { id: "b", label: "Other" }] });
  const text = lines.join("\n");
  const first = lines.findIndex((l) => l.includes("Validates carts"));
  assert.ok(first > lines.findIndex((l) => l.includes("API")), text);
  const kind = lines.findIndex((l) => l.includes("service"));
  const shown = lines.slice(first, kind).map((l) => /│ ([^│]*?) *│/.exec(l)![1]).join(" ");
  assert.equal(shown, description);
  assert.ok(!draw({ nodes: [{ id: "a", label: "API", description }] }, "compact").join("\n").includes("Validates"));
  for (const width of [3, 11, 20]) assert.ok(draw({ nodes: [{ id: "a", label: "API", description: "漢字".repeat(60) }] }, "full", width).every((l) => visibleWidth(l) <= width));
});

test("D3 editing a description relays the card out", () => {
  const t = open({ nodes: [{ id: "a", label: "API" }] });
  t.press(KEY.right, "i");
  for (const ch of "Takes orders") t.press(ch);
  t.press(KEY.enter);
  assert.match(t.screen(), /║ Takes +║.*\n[ ·]*║ orders +║.*\n[ ·]*║ service/);
});

test("D17 planned has a dashed border and every status a mark", () => {
  assert.match(one({ status: "planned" }), /┌╌+┐\n╎ Name +\+ ╎/);
  assert.match(one({ status: "existing" }), /Name +√ │/);
  assert.match(one({ status: "deprecated" }, "compact"), /Name +× │/);
  assert.match(one({ status: "risk" }), /Name +! │/);
  assert.match(one({}), /┌─+┐\n│ Name +│/);
});

test("D16 a node with a code ref wears a badge, and asking about it carries the path", () => {
  assert.match(one({ ref: "src/api.ts:42" }, "compact"), /Name <> │/);
  const reference = 'About “API” (api), code src/api.ts:42, in the “Architecture” diagram (arch): ';
  const byMouse = open();
  byMouse.click(byMouse.find("<>"));
  assert.deepEqual(byMouse.asked, [reference]);
  const byKey = open();
  byKey.press(KEY.right, "A");
  assert.deepEqual(byKey.asked, [reference]);
});

test("D15 A asks about a node, several, a connection or a group, in GPUI's words; nothing is sent", () => {
  const spec = { groups: [{ id: "g", label: "Back" }], nodes: [{ id: "web", label: "Web" }, { id: "db", label: "DB", group: "g" }], edges: [{ id: "w", from: "web", to: "db" }] };
  const ask = (...keys: string[]) => {
    const t = open(spec);
    t.press(...keys, "A");
    assert.equal(t.sent.length, 0);
    return t.asked[0];
  };
  const tail = " in the “Architecture” diagram (arch): ";
  assert.equal(ask(KEY.left), `About “Web” (web)${tail}`);
  assert.equal(ask("*"), `About “Web” (web), “DB” (db)${tail}`);
  assert.equal(ask(KEY.left, "\t"), `About the connection Web → DB (w)${tail}`);
  assert.equal(ask("G"), `About the group “Back” (g)${tail}`);
  assert.equal(ask("l", KEY.left), `About “Web” (web)${tail}`);
});

test("D15 nothing selected asks nothing, and the details line has a clickable [ask]", () => {
  const empty = open({ nodes: [] });
  empty.press("A");
  assert.deepEqual(empty.asked, []);
  assert.doesNotMatch(empty.details(), /\[ask\]/);
  const t = open();
  t.click(t.find("Web"));
  assert.match(t.details(), /^\[ask\] Web/);
  t.click({ x: 2, y: 28 });
  assert.deepEqual(t.asked, ["About “Web” (web) in the “Architecture” diagram (arch): "]);
});

test("D28 ctrl+a and * select every node", () => {
  for (const key of [KEY.ctrlA, "*"]) {
    const t = open();
    t.press(key);
    assert.match(t.details(), /3 nodes selected/);
  }
});

test("D18 the hovered and the selected node show both handles, on neither when locked", () => {
  const t = open();
  t.mouse("move", t.find("API"));
  const at = t.corners("API");
  assert.equal([...t.lines()[at.in.y]!][at.in.x], "○");
  assert.equal([...t.lines()[at.out.y]!][at.out.x], "●");
  t.press("l");
  assert.doesNotMatch(t.screen(), /[○●]/);
});

test("D18 dragging the incoming handle of any node connects the target into it", () => {
  const t = open();
  const from = t.corners("API").in;
  t.mouse("press", from);
  t.mouse("drag", t.find("Web"));
  t.mouse("release", t.find("Web"));
  t.press("s");
  assert.deepEqual(t.sent[0]!.spec.edges.at(-1)!.from, "web");
  assert.equal(t.sent[0]!.spec.edges.at(-1)!.to, "api");
  const out = open();
  out.mouse("press", out.corners("API").out);
  out.mouse("drag", out.find("Web"));
  out.mouse("release", out.find("Web"));
  out.press("s");
  assert.equal(out.sent[0]!.spec.edges.at(-1)!.from, "api");
});

test("D18 C connects into the selected node", () => {
  const t = open();
  t.press(KEY.left, "C", KEY.right, KEY.right, KEY.enter, "s");
  assert.equal(t.sent[0]!.spec.edges.at(-1)!.from, "db");
  assert.equal(t.sent[0]!.spec.edges.at(-1)!.to, "web");
});

function load() {
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const handlers = new Map<string, any>();
  diagrams({
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: any) => commands.set(name, command),
    on: (event: string, handler: any) => handlers.set(event, handler),
    sendUserMessage: () => assert.fail("nothing is sent"),
    appendEntry: () => {},
  } as never);
  const call = (params: object) => tools.get("tui_diagram").execute("c", params, undefined, undefined, {});
  return { tools, commands, handlers, call };
}

/** Opens `/diagram`, types `keys` and returns what Pi's input holds afterwards. */
async function session(command: any, keys: (string | (() => Promise<unknown>))[], input = "") {
  const notes: string[] = [];
  let editor = input;
  await command.handler("", {
    mode: "tui",
    isIdle: () => true,
    ui: {
      notify: (m: string) => notes.push(m),
      getEditorText: () => editor,
      setEditorText: (text: string) => (editor = text),
      custom: async (factory: any) => {
        let result: unknown;
        const theme = { fg: (_r: string, t: string) => t, bold: (t: string) => t };
        const view = factory({ terminal: { rows: 30 }, requestRender: () => {} }, theme, { matches: () => false }, (value: unknown) => (result = value));
        view.render(120);
        for (const key of keys) {
          if (typeof key === "string") view.handleInput(key);
          else await key();
        }
        return result;
      },
    },
  });
  return { editor, notes };
}

const show = { action: "show", id: "arch", title: "Arch", spec: SPEC };
const about = "About “Web” (web) in the “Arch” diagram (arch): ";

test("D15 the reference is appended to Pi's input, never over the user's text, and unsent edits stay", async () => {
  const { commands, call } = load();
  await call(show);
  const command = commands.get("diagram");
  assert.equal((await session(command, [KEY.left, "A"])).editor, about);
  assert.equal((await session(command, [KEY.left, "A"], "why?")).editor, `why? ${about}`);
  assert.equal((await session(command, ["a", "x", KEY.enter, "q"], "why?")).editor, "why?");
  let screen = "";
  await session(command, ["A"]);
  await command.handler("", { mode: "tui", isIdle: () => true, ui: { custom: async (f: any) => (screen = f({ terminal: { rows: 30 }, requestRender: () => {} }, { fg: (_r: string, t: string) => t, bold: (t: string) => t }, { matches: () => false }, () => {}).render(120).join("\n")) && undefined } });
  assert.match(screen, /1 unsent change/);
});

test("D15 the reference never joins a ! shell command", async () => {
  const { commands, call } = load();
  await call(show);
  const out = await session(commands.get("diagram"), [KEY.left, "A"], "!ls");
  assert.equal(out.editor, "!ls");
  assert.equal(out.notes.length, 1);
});

test("D22 close removes a diagram for good, also after resume, and its number is not reused", async () => {
  const { call, tools, handlers } = load();
  const shown = await call({ action: "show", spec: SPEC });
  const closed = await call({ action: "close", id: "diagram-1" });
  assert.match(closed.content[0].text, /^Closed diagram "Diagram" \(diagram-1\)\.$/);
  await assert.rejects(call({ action: "update", id: "diagram-1", patch: {} }), /no diagram with id/);
  await assert.rejects(call({ action: "close", id: "nope" }), /no diagram with id "nope"/);
  assert.equal((await call({ action: "show", spec: SPEC })).details.id, "diagram-2");
  const theme = { fg: (role: string, t: string) => `${role}:${t}`, bold: (t: string) => t };
  assert.match(tools.get("tui_diagram").renderResult(closed, { expanded: false }, theme).render(80).join(""), /muted:Diagram · closed by the agent/);
  const resumed = load();
  const branch = [shown, closed].map((r) => ({ type: "message", message: { role: "toolResult", toolName: "tui_diagram", details: r.details } }));
  await resumed.handlers.get("session_start")({}, { sessionManager: { getBranch: () => branch } });
  await assert.rejects(resumed.call({ action: "update", id: "diagram-1", patch: {} }), /known: none/);
  assert.equal((await resumed.call({ action: "show", spec: SPEC })).details.id, "diagram-2");
  assert.ok(handlers);
});

test("D22 close is refused while the diagram is open or holds unsent edits", async () => {
  const { commands, call } = load();
  await call(show);
  const close = () => call({ action: "close", id: "arch" });
  await session(commands.get("diagram"), [() => assert.rejects(close(), /the user has it open/)]);
  await session(commands.get("diagram"), ["a", "x", KEY.enter, "q"]);
  await assert.rejects(close(), /unsent edits/);
  await session(commands.get("diagram"), ["D", "q"]);
  await close();
});
