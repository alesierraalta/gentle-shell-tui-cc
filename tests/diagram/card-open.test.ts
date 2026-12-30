import assert from "node:assert/strict";
import { test } from "node:test";
import { type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import diagrams from "../../extensions/diagrams.ts";
import { MACHINES } from "./fixtures/machines.ts";

const WIDTHS = [60, 80, 100, 125, 160];
const PLAIN = { fg: (_r: string, t: string) => t, bold: (t: string) => t };
const SPEC = { nodes: [{ id: "api", label: "API" }, { id: "db", label: "DB" }], edges: [{ from: "api", to: "db" }] };
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** A session in the terminal; `screens` are the custom components it opened, newest last. */
async function session(fullscreen: boolean) {
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const shortcuts = new Map<string, any>();
  const handlers = new Map<string, any>();
  diagrams({
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: any) => commands.set(name, command),
    registerShortcut: (combo: string, shortcut: any) => shortcuts.set(combo, shortcut),
    on: (event: string, handler: any) => handlers.set(event, handler),
    appendEntry: () => {},
    sendUserMessage: () => {},
    getActiveTools: () => [],
    setActiveTools: () => {},
  } as never);
  const screens: any[] = [];
  const tui = { terminal: { rows: 40, columns: 120 }, requestRender: () => {}, [Symbol.for("@earendil-works/pi-tui/viewport")]: fullscreen };
  const ctx = {
    mode: "tui",
    cwd: "/tmp",
    isIdle: () => true,
    sessionManager: { getBranch: () => [] },
    ui: {
      notify: () => {},
      getEditorText: () => "",
      setEditorText: () => {},
      setWidget: (_id: string, factory: any) => void factory?.(tui, PLAIN),
      custom: (factory: any) =>
        new Promise((done) => screens.push(factory(tui, PLAIN, { matches: (d: string, id: string) => d === "\r" && id === "tui.select.confirm" }, done))),
    },
  };
  await handlers.get("session_start")({}, ctx);
  let calls = 0;
  const run = async (params: Record<string, unknown>) => {
    const toolCallId = `call-${(calls += 1)}`;
    const result = await tools.get("tui_diagram").execute(toolCallId, params, undefined, undefined, ctx);
    const component = tools.get("tui_diagram").renderResult(result, { expanded: false, isPartial: false }, PLAIN, { toolCallId });
    const draw = (width = 100): string[] => {
      const lines: string[] = component.render(width);
      assert.ok(lines.every((l) => visibleWidth(l) <= width), `fits ${width}:\n${lines.join("\n")}`);
      return lines;
    };
    const click = () => {
      const at = { x: 2, y: 0, screenX: 2, screenY: 0, width: 100, height: draw().length, shift: false, alt: false, ctrl: false };
      return component.handleMouse?.({ type: "click", button: "left", ...at } as TuiMouseEvent);
    };
    return { draw, click };
  };
  return {
    run,
    screens,
    shown: () => screens.at(-1)!.render(120).join("\n") as string,
    command: (args: string) => void commands.get("diagram").handler(args, ctx),
    press: (combo: string) => void shortcuts.get(combo)?.handler(ctx),
  };
}

test("in fullscreen a click on the card opens that diagram, and the last line says so", async () => {
  const s = await session(true);
  const card = await s.run({ action: "show", id: "machines", title: "Machines", spec: MACHINES });
  for (const width of WIDTHS) assert.match(card.draw(width).at(-1)!, /^click or alt\+o to open · \/diagram machines/);
  assert.equal(card.click()?.handled, true);
  assert.match(s.shown(), /Machines/);
});

test("in regular mode the card promises no click", async () => {
  const s = await session(false);
  const card = await s.run({ action: "show", id: "arch", spec: SPEC });
  for (const width of WIDTHS) {
    assert.doesNotMatch(card.draw(width).join("\n"), /click/);
    assert.match(card.draw(width).at(-1)!, /^\/diagram arch to open · alt\+o/);
  }
});

test("alt+o opens the latest diagram", async () => {
  const s = await session(false);
  await s.run({ action: "show", id: "first", title: "First one", spec: SPEC });
  await s.run({ action: "show", id: "second", title: "Second one", spec: SPEC });
  s.press("alt+o");
  assert.match(s.shown(), /Second one/);
});

test("in fullscreen only the latest version is drawn; an older card is one line with what changed and how to open it", async () => {
  const s = await session(true);
  const first = await s.run({ action: "show", id: "arch", title: "Arch", spec: SPEC });
  assert.ok(first.draw().length > 2);
  const second = await s.run({ action: "update", id: "arch", patch: { nodes: [{ id: "cache", label: "Cache" }] } });
  for (const width of WIDTHS) {
    assert.equal(first.draw(width).length, 1);
    assert.match(first.draw(width)[0]!, /^Arch · v1 · .*click or \/diagram arch$/);
    assert.match(second.draw(width).join("\n"), /Cache/);
  }
  assert.equal(first.click()?.handled, true);
  assert.match(s.shown(), /Cache/);
});

test("in regular mode drawn cards stay as they are and an update is one line", async () => {
  const s = await session(false);
  const first = await s.run({ action: "show", id: "arch", title: "Arch", spec: SPEC });
  const before = first.draw();
  const second = await s.run({ action: "update", id: "arch", patch: { nodes: [{ id: "cache", label: "Cache" }] } });
  await s.run({ action: "show", id: "other", spec: SPEC });
  assert.deepEqual(first.draw(), before);
  for (const width of WIDTHS) {
    assert.equal(second.draw(width).length, 1);
    assert.match(second.draw(width)[0]!, /^Arch · v2 · .*\/diagram arch$/);
  }
  assert.match(second.draw()[0]!, /Cache/);
});

test("/diagram with several lists them newest first, and a click opens one", async () => {
  const s = await session(true);
  await s.run({ action: "show", id: "first", title: "First one", spec: SPEC });
  await s.run({ action: "show", id: "second", title: "Second one", spec: SPEC });
  s.command("");
  for (const width of WIDTHS) {
    const lines: string[] = s.screens[0].render(width);
    assert.ok(lines.every((l) => visibleWidth(l) <= width));
    assert.ok(lines.findIndex((l) => l.includes("Second one")) < lines.findIndex((l) => l.includes("First one")));
  }
  const lines: string[] = s.screens[0].render(100);
  const y = lines.findIndex((l) => l.includes("First one"));
  const at = { button: "left", x: 4, y, screenX: 4, screenY: y, width: 100, height: lines.length, shift: false, alt: false, ctrl: false };
  for (const type of ["press", "release", "click"]) s.screens[0].handleMouse?.({ type, ...at });
  await tick();
  assert.equal(s.screens.length, 2);
  assert.match(s.shown(), /First one/);
});

test("enter on the list opens the newest", async () => {
  const s = await session(false);
  await s.run({ action: "show", id: "first", title: "First one", spec: SPEC });
  await s.run({ action: "show", id: "second", title: "Second one", spec: SPEC });
  s.command("");
  s.screens[0].handleInput("\r");
  await tick();
  assert.equal(s.screens.length, 2);
  assert.match(s.shown(), /Second one/);
});
