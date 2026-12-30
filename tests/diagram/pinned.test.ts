import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import diagrams from "../../extensions/diagrams.ts";

const SPEC = { nodes: [{ id: "api", label: "API" }, { id: "db", label: "Orders", kind: "database" }], edges: [{ from: "api", to: "db" }] };
const theme = { fg: (_r: string, t: string) => t, bold: (t: string) => t };

function load(branch: any[] = [], settings: Record<string, unknown> = {}) {
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const shortcuts = new Map<string, any>();
  const handlers = new Map<string, any>();
  let widget: any;
  let placement: unknown;
  let screen: any;
  let active = ["read", "tui_diagram"];
  diagrams({
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: any) => commands.set(name, command),
    registerShortcut: (combo: string, shortcut: any) => shortcuts.set(combo, shortcut),
    on: (event: string, handler: any) => handlers.set(event, handler),
    appendEntry: (customType: string, data: unknown) => branch.push({ type: "custom", customType, data }),
    sendUserMessage: () => {},
    getSettings: () => settings,
    getActiveTools: () => active,
    setActiveTools: (next: string[]) => (active = next),
  } as never);
  const ctx: any = {
    mode: "tui",
    cwd: "/tmp",
    isIdle: () => true,
    sessionManager: { getBranch: () => branch },
    ui: {
      notify: () => {},
      getEditorText: () => "",
      setWidget: (_id: string, factory: any, options: any) => {
        widget = factory?.({ terminal: { rows: 32 } }, theme);
        placement = options?.placement;
      },
      custom: async (factory: any) => {
        screen = factory({ terminal: { rows: 30, columns: 120 }, requestRender: () => {} }, theme, { matches: () => false }, () => {});
      },
    },
  };
  return {
    branch,
    run: async (params: Record<string, unknown>) => {
      const result = await tools.get("tui_diagram").execute("call", params, undefined, undefined, ctx);
      branch.push({ type: "message", message: { role: "toolResult", toolName: "tui_diagram", toolCallId: "call", details: result.details } });
    },
    command: (args: string) => commands.get("diagram").handler(args, ctx),
    shortcut: (combo: string) => shortcuts.get(combo).handler(ctx),
    start: () => handlers.get("session_start")({}, ctx),
    pinned: (width = 80): string[] | undefined => widget?.render(width),
    screen: () => screen,
    placement: () => placement,
  };
}

const show = { action: "show", id: "arch", title: "Arch", spec: SPEC };

test("/diagram pin shows the diagram above the input in a few rows, and unpin takes it away", async () => {
  const app = load();
  await app.run(show);
  await app.command("pin");
  assert.equal(app.placement(), "aboveEditor");
  const lines = app.pinned()!;
  assert.ok(lines.length <= 8);
  assert.match(lines[0]!, /Arch · v1/);
  assert.match(lines.join("\n"), /API[\s\S]*Orders|Orders[\s\S]*API/);
  assert.doesNotMatch(lines.slice(1).join("\n"), /·/, "no grid dots");
  for (const width of [0, 1, 5, 18, 40, 80]) {
    const narrow = app.pinned(width)!;
    assert.equal(narrow.length, lines.length, `same height at ${width}`);
    for (const line of narrow) assert.ok(visibleWidth(line) <= width, `fits ${width}`);
  }
  assert.match(app.pinned(18)!.join(" "), /2 nodes/);
  await app.command("unpin");
  assert.equal(app.pinned(), undefined);
});

test("alt+i and P in the editor pin and unpin", async () => {
  const app = load();
  await app.run(show);
  await app.shortcut("alt+i");
  assert.ok(app.pinned());
  await app.shortcut("alt+i");
  assert.equal(app.pinned(), undefined);
  await app.command("arch");
  app.screen().render(120);
  app.screen().handleInput("P");
  assert.ok(app.pinned());
  assert.match(app.screen().render(120).join("\n"), /Pinned above the input/);
  app.screen().handleInput("P");
  assert.equal(app.pinned(), undefined);
});

test("the pinned view follows updates and sent edits, showing the part that changed last", async () => {
  const app = load();
  const nodes = Array.from({ length: 14 }, (_, i) => ({ id: `n${i}`, label: `Step ${i}` }));
  const edges = nodes.slice(1).map((n, i) => ({ from: `n${i}`, to: n.id }));
  await app.run({ action: "show", id: "long", spec: { nodes, edges } });
  await app.command("pin long");
  assert.doesNotMatch(app.pinned(60)!.join("\n"), /Step 13/);
  await app.run({ action: "update", id: "long", patch: { nodes: [{ id: "n13", label: "Last one" }] } });
  assert.match(app.pinned(60)!.join("\n"), /Last one/);
  assert.match(app.pinned(60)!.join("\n"), /✱/);
  await app.command("long");
  const screen = app.screen();
  screen.render(120);
  for (const data of ["e", "!", "\r", "s", "\r"]) screen.handleInput(data);
  assert.match(app.pinned(60)!.join("\n"), /v3[\s\S]*Step 0!/);
});

test("the pin survives resume, and goes with the diagram or when diagrams are off", async () => {
  const first = load();
  await first.run(show);
  await first.command("pin");
  const resumed = load(first.branch);
  await resumed.start();
  assert.match(resumed.pinned()![0]!, /Arch/);
  await resumed.command("mode off");
  assert.equal(resumed.pinned(), undefined);
  await resumed.command("mode proactive");
  assert.ok(resumed.pinned());
  await resumed.run({ action: "close", id: "arch" });
  assert.equal(resumed.pinned(), undefined);
  await resumed.run(show);
  assert.equal(resumed.pinned(), undefined, "a new diagram under the same id is not pinned");
  const again = load(resumed.branch);
  await again.start();
  assert.equal(again.pinned(), undefined);
  await again.command("pin");
  await again.command("mode off");
  await again.command("unpin");
  await again.command("mode proactive");
  assert.equal(again.pinned(), undefined, "unpinned while off");
});

test("a large diagram pinned before any change shows its boxes", async () => {
  const app = load();
  const nodes = Array.from({ length: 200 }, (_, i) => ({ id: `n${i}`, label: `Node ${i}` }));
  const edges = Array.from({ length: 400 }, (_, i) => ({ from: `n${i % 200}`, to: `n${(i * 7 + 1) % 200}` })).filter((e) => e.from !== e.to);
  await app.run({ ...show, spec: { nodes, edges } });
  await app.command("pin");
  assert.match(app.pinned()!.slice(1).join("\n"), /Node \d/);
});

test("pinning the pinned diagram again keeps it pinned, also while diagrams are off", async () => {
  const app = load();
  await app.run(show);
  await app.command("pin arch");
  await app.command("pin arch");
  assert.ok(app.pinned());
  await app.command("mode off");
  await app.command("pin arch");
  assert.equal(app.pinned(), undefined);
  await app.command("mode proactive");
  assert.ok(app.pinned());
});
