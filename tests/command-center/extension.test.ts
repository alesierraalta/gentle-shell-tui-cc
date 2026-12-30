import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import commandCenter from "../../extensions/command-center.ts";

test("/cc opens the same Command Center as /command-center", async () => {
  type Handler = (args: string, ctx: unknown) => Promise<void>;
  const commands = new Map<string, Handler>();
  commandCenter({ registerCommand: (name: string, { handler }: { handler: Handler }) => commands.set(name, handler), registerShortcut: () => {}, on: () => {} } as unknown as ExtensionAPI);
  for (const name of ["command-center", "cc"]) {
    let opened = 0;
    await commands.get(name)?.("", { mode: "tui", sessionManager: { getSessionDir: () => "" }, ui: { custom: async () => { opened++; } } });
    assert.equal(opened, 1, name);
  }
});
