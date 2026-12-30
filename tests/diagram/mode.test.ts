import assert from "node:assert/strict";
import { test } from "node:test";
import diagrams from "../../extensions/diagrams.ts";

const TOOL = "tui_diagram";
const SPEC = { nodes: [{ id: "api", label: "API" }] };

function load(settings: Record<string, unknown> = {}, branch: unknown[] = [], active = ["read", TOOL]) {
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const handlers = new Map<string, ((event: any, ctx: any) => unknown)[]>();
  const entries: [string, unknown][] = [];
  const notes: string[] = [];
  let choice: string | undefined;
  const sent: string[] = [];
  diagrams({
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: any) => commands.set(name, command),
    on: (event: string, handler: any) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    sendUserMessage: (content: string) => sent.push(content),
    appendEntry: (type: string, data: unknown) => entries.push([type, data]),
    getSettings: () => settings,
    getActiveTools: () => [...active],
    setActiveTools: (names: string[]) => {
      active = names;
    },
  } as never);
  const ctx = {
    mode: "tui",
    hasUI: true,
    sessionManager: { getBranch: () => branch },
    ui: { notify: (m: string) => notes.push(m), select: async (_title: string, options: string[]) => options.find((o) => o.startsWith(choice!)) },
  };
  const emit = async (name: string, event: any = {}) => {
    for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
  };
  const run = async () => {
    const options = { promptGuidelines: [] as string[], toolGuidelines: {} as Record<string, string[]> };
    await emit("before_agent_start", { systemPromptOptions: options });
    return options;
  };
  const command = (args: string, pick?: string) => {
    choice = pick;
    return commands.get("diagram").handler(args, ctx);
  };
  return { tool: tools.get(TOOL), entries, notes, sent, emit, run, command, ctx, active: () => active, disable: () => { active = active.filter((name) => name !== TOOL); } };
}

test("proactive is the default and changes nothing", async () => {
  const pi = load();
  await pi.emit("session_start");
  assert.deepEqual(await pi.run(), { promptGuidelines: [], toolGuidelines: {} });
  assert.deepEqual(pi.active(), ["read", TOOL]);
});

test("off removes the tool from what the agent sees, refuses a call and says so; proactive brings it back", async () => {
  const pi = load();
  await pi.emit("session_start");
  await pi.command("mode off");
  assert.deepEqual(pi.active(), ["read"]);
  assert.match((await pi.run()).promptGuidelines[0]!, /turned .*off.*tui_diagram is unavailable/i);
  await assert.rejects(pi.tool.execute("c", { action: "show", spec: SPEC }, undefined, undefined, pi.ctx), /tui_diagram is off/);
  await pi.command("mode proactive");
  assert.deepEqual(pi.active(), ["read", TOOL]);
});

test("on request replaces the own-initiative guideline and keeps the rest", async () => {
  const pi = load();
  await pi.emit("session_start");
  await pi.command("mode", "on-request");
  const guidelines = (await pi.run()).toolGuidelines[TOOL]!;
  assert.match(guidelines[0]!, /only when they ask/);
  assert.equal(guidelines.length, pi.tool.promptGuidelines.length);
  assert.doesNotMatch(guidelines.join("\n"), /on your own initiative/);
});

test("the mode comes from settings.json, and a choice made in the session wins and survives it", async () => {
  const off = load({ diagramUiMode: "off" });
  await off.emit("session_start");
  assert.deepEqual(off.active(), ["read"]);
  await off.command("mode on-request");
  const resumed = load({ diagramUiMode: "off" }, off.entries.map(([customType, data]) => ({ type: "custom", customType, data })));
  await resumed.emit("session_start");
  assert.deepEqual(resumed.active(), ["read", TOOL]);
  assert.ok((await resumed.run()).toolGuidelines[TOOL]);
});

test("a tool the user disabled elsewhere is not turned back on", async () => {
  const pi = load({}, [], ["read"]);
  await pi.emit("session_start");
  await pi.command("mode off");
  await pi.command("mode proactive");
  assert.deepEqual(pi.active(), ["read"]);
});

test("the card says Drawing… until the call ends, and closed by the agent after close", async () => {
  const pi = load();
  const theme = { fg: (_r: string, t: string) => t, bold: (t: string) => t };
  const call = (isPartial: boolean, action = "show") => pi.tool.renderCall({ action, title: "Arch" }, theme, { isPartial }).render(80).join("\n");
  assert.match(call(true), /Arch.*Drawing…/);
  assert.doesNotMatch(call(false), /Drawing…/);
  assert.doesNotMatch(call(true, "close"), /Drawing…/);
  await pi.tool.execute("a", { action: "show", id: "arch", title: "Arch", spec: SPEC }, undefined, undefined, pi.ctx);
  const closed = await pi.tool.execute("b", { action: "close", id: "arch" }, undefined, undefined, pi.ctx);
  assert.match(pi.tool.renderResult(closed, { expanded: false }, theme, {}).render(80).join("\n"), /Arch.*closed by the agent/);
});

test("edits sent while off tell the agent not to draw", async () => {
  const pi = load();
  await pi.tool.execute("a", { action: "show", id: "arch", spec: SPEC }, undefined, undefined, pi.ctx);
  await pi.command("mode off");
  Object.assign(pi.ctx, { isIdle: () => true, cwd: "/nowhere" });
  Object.assign(pi.ctx.ui, {
    custom: (factory: any) =>
      new Promise((resolve) => {
        const view = factory({ terminal: { rows: 30 }, requestRender: () => {} }, { fg: (_r: string, t: string) => t, bold: (t: string) => t }, { matches: () => false }, resolve);
        for (const key of ["a", "Cache", "\r", "s", "q"]) view.handleInput(key);
      }),
  });
  await pi.command("arch");
  assert.match(pi.sent[0]!, /<\/diagram-data>\nDiagrams are off/);
});

const stored = (from: ReturnType<typeof load>) => from.entries.map(([customType, data]) => ({ type: "custom", customType, data }));

test("after a resume, the tool the mode removed comes back with the mode", async () => {
  for (const [settings, wanted] of [[{}, "proactive"], [{}, "on-request"], [{ diagramUiMode: "off" }, "on-request"]] as const) {
    const first = load(settings);
    await first.emit("session_start");
    if (!("diagramUiMode" in settings)) await first.command("mode off");
    // Pi restores the active tools from the transcript, without the removed one.
    const resumed = load(settings, stored(first), ["read"]);
    await resumed.emit("session_start");
    assert.deepEqual(resumed.active(), ["read"]);
    await resumed.command(`mode ${wanted}`);
    assert.deepEqual(resumed.active(), ["read", TOOL], `${JSON.stringify(settings)} ${wanted}`);
  }
});

test("in a resumed session, moving to a branch from before the mode was off brings the tool back", async () => {
  const first = load();
  await first.emit("session_start");
  await first.command("mode off");
  const branch: unknown[] = stored(first);
  const resumed = load({}, branch, ["read"]);
  await resumed.emit("session_start");
  branch.length = 0;
  await resumed.emit("session_tree");
  assert.deepEqual(resumed.active(), ["read", TOOL]);
});

test("after a resume, a tool the user disabled elsewhere stays disabled", async () => {
  const first = load({}, [], ["read"]);
  await first.emit("session_start");
  await first.command("mode off");
  const resumed = load({}, stored(first), ["read"]);
  await resumed.emit("session_start");
  await resumed.command("mode proactive");
  assert.deepEqual(resumed.active(), ["read"]);
});

test("a tool disabled elsewhere stays disabled when moving through a branch where the mode was off", async () => {
  const branch: unknown[] = [];
  const s = load({}, branch);
  await s.emit("session_start");
  await s.command("mode off");
  const off = stored(s);
  await s.emit("session_tree");
  await s.command("mode proactive");
  const on = stored(s).slice(off.length);
  s.disable();
  branch.push(...off);
  await s.emit("session_tree");
  branch.splice(0, branch.length, ...on);
  await s.emit("session_tree");
  assert.deepEqual(s.active(), ["read"]);
});
