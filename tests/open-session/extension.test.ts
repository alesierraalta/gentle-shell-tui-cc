import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import openSession from "../../extensions/open-session.ts";

test("open_session registers once, does nothing at load, and throws without UI", async () => {
  const prev = process.env.GENTLE_PI_AGENTS_CHILD;
  delete process.env.GENTLE_PI_AGENTS_CHILD;
  try {
    const tools = new Map<string, { execute: (...args: any[]) => Promise<any> }>();
    const events: string[] = [];

    openSession({
      registerTool: (tool: any) => {
        assert.equal(tools.has(tool.name), false, `duplicate tool ${tool.name}`);
        tools.set(tool.name, tool);
      },
      on: (name: string) => {
        events.push(name);
      },
    } as unknown as ExtensionAPI);

    assert.equal(tools.size, 1);
    assert.ok(tools.has("open_session"));
    assert.ok(events.includes("input"));

    const tool = tools.get("open_session")!;
    await assert.rejects(
      () => tool.execute("call-1", { repository: "anything" }, undefined, undefined, { hasUI: false }),
      /interactive root session/i,
    );
  } finally {
    if (prev === undefined) delete process.env.GENTLE_PI_AGENTS_CHILD;
    else process.env.GENTLE_PI_AGENTS_CHILD = prev;
  }
});

test("open_session is not offered to GENTLE_PI_AGENTS_CHILD=1 or sessions without UI", async () => {
  const prev = process.env.GENTLE_PI_AGENTS_CHILD;
  try {
    process.env.GENTLE_PI_AGENTS_CHILD = "1";
    const childTools = new Map<string, any>();
    openSession({
      registerTool: (tool: any) => childTools.set(tool.name, tool),
      on: () => {},
    } as unknown as ExtensionAPI);
    assert.equal(childTools.has("open_session"), false);

    delete process.env.GENTLE_PI_AGENTS_CHILD;
    let active = ["read", "bash", "open_session"];
    const handlers = new Map<string, (...args: any[]) => any>();
    openSession({
      registerTool: () => {},
      on: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn),
      getActiveTools: () => active,
      setActiveTools: (next: string[]) => {
        active = next;
      },
    } as unknown as ExtensionAPI);

    const sessionStart = handlers.get("session_start");
    assert.ok(sessionStart, "expected session_start handler");
    await sessionStart({}, { hasUI: false });
    assert.deepEqual(active, ["read", "bash"]);
  } finally {
    if (prev === undefined) delete process.env.GENTLE_PI_AGENTS_CHILD;
    else process.env.GENTLE_PI_AGENTS_CHILD = prev;
  }
});
