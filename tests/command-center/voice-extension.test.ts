// Dictation through the extension (T54): pi.events, shutdown, and the draft on disk.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { createEventBus, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, stripTerminalSequences, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import commandCenter from "../../extensions/command-center.ts";
import { tempDir } from "../protocol/fixtures.ts";

const env = { ...process.env };
after(() => { process.env = env; });
/** A failed test would leave the overlay and its watchers open. */
let close = () => {};
afterEach(() => close());

test("the extension asks on pi.events, stores what is dictated, and a shutdown cancels it", async () => {
  const agentDir = tempDir();
  Object.assign(process.env, { GENTLE_PI_AGENT_HOME: agentDir, PI_CODING_AGENT_DIR: agentDir, GENTLE_TOWER_HOME: join(agentDir, "tower", "sessions") });
  const events = createEventBus();
  let cancels = 0;
  type Request = { accept(h: unknown): void; onState(s: string): void; onText(t: unknown): void };
  let request: Request | undefined;
  events.on("gentle:voice:dictate", (data) => { request = data as Request; request.accept({ stop: () => {}, cancel: () => { cancels++; } }); });
  const hooks = new Map<string, (event: unknown, ctx: unknown) => Promise<void>>();
  const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
  commandCenter({
    events, registerCommand: (name: string, { handler }: { handler: never }) => commands.set(name, handler),
    registerShortcut: () => {}, on: (name: string, handler: never) => hooks.set(name, handler), getCommands: () => [], sendUserMessage: () => {},
  } as unknown as ExtensionAPI);
  let overlay: { render(cols: number): string[]; handleInput(data: string): void; dispose(): void } | undefined;
  const ctx = {
    mode: "tui", cwd: "/work/here", isIdle: () => true,
    sessionManager: { getSessionId: () => "mine", getSessionDir: () => "" },
    ui: {
      theme: { fg: (_color: string, text: string) => text }, setStatus: () => {},
      custom: (factory: (...args: unknown[]) => NonNullable<typeof overlay>) => new Promise<void>((resolve) => {
        overlay = factory({ terminal: { rows: 40 }, requestRender: () => {} }, { fg: (_c: string, t: string) => t, bold: (t: string) => t }, new KeybindingsManager(TUI_KEYBINDINGS), () => { overlay!.dispose(); resolve(); });
      }),
    },
  };
  const opened = commands.get("cc")!("", ctx);
  close = () => overlay?.dispose();
  const screen = () => overlay!.render(100).map(stripTerminalSequences).join("\n");
  screen();
  overlay!.handleInput("\x1bt");
  request!.onState("recording");
  request!.onText({ text: "dictated words", final: false });
  assert.match(screen(), /dictated words/);
  assert.ok(screen().includes(`Microphone of ${hostname()}`));
  await hooks.get("session_shutdown")!({ reason: "reload" }, ctx);
  await opened;
  assert.equal(cancels, 1);
  request!.onText({ text: "late", final: true });
  const folder = join(agentDir, "desktop", "pi-command-center-drafts");
  const stored = readdirSync(folder, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(join(folder, f.name), "utf8")).join("");
  assert.match(stored, /dictated words/);
  assert.doesNotMatch(stored, /late/);
});
