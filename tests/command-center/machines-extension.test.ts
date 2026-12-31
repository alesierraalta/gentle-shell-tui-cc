// The extension with a machines file: fixture machines behind real child processes, never SSH (S9).
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, stripTerminalSequences, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { KEY } from "./harness.ts";
import commandCenter from "../../extensions/command-center.ts";
import { fakeInboxOwner, publish, snapshot, tempDir } from "../protocol/fixtures.ts";
import { fake, machineDirs, SERVE, until } from "../remote/helpers.ts";

const env = { ...process.env };
after(() => { process.env = env; });

/** serve.ts itself, on a fixture machine that answers to another hostname. */
function fixtureMachine(dirs: ReturnType<typeof machineDirs>) {
  const rename = 'import os from "node:os"; import { syncBuiltinESMExports } from "node:module"; os.hostname = () => "elsewhere"; syncBuiltinESMExports();';
  return ["env", ...Object.entries(dirs.env).map(([k, v]) => `${k}=${v}`), process.execPath, "--import", `data:text/javascript,${encodeURIComponent(rename)}`, SERVE];
}

/** A machine that writes down its process id and never says anything. */
const silent = (pidFile: string) => fake('require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);', pidFile);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

type Handler = (event: unknown, ctx: unknown) => void;

/** Closes what a failed test left open: its children and watchers would keep the run alive. */
const closers: Array<() => void> = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

function setup(config: string | object | null, before?: (agentDir: string) => void) {
  const agentDir = tempDir();
  Object.assign(process.env, { GENTLE_PI_AGENT_HOME: agentDir, PI_CODING_AGENT_DIR: agentDir, GENTLE_TOWER_HOME: join(agentDir, "tower", "sessions") });
  if (config !== null) writeFileSync(join(agentDir, "pi-command-center.json"), typeof config === "string" ? config : JSON.stringify(config));
  before?.(agentDir);
  const events = new Map<string, Handler>();
  const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
  commandCenter({
    registerCommand: (name: string, { handler }: { handler: never }) => commands.set(name, handler),
    registerShortcut: () => {}, on: (name: string, handler: Handler) => events.set(name, handler), getCommands: () => [], sendUserMessage: () => {},
  } as unknown as ExtensionAPI);
  let overlay: { render(cols: number): string[]; handleInput(data: string): void; dispose(): void } | undefined;
  let finish = () => {};
  const ctx = {
    mode: "tui", cwd: "/work/here", isIdle: () => true,
    sessionManager: { getSessionId: () => "mine", getSessionDir: () => "" },
    ui: {
      theme: { fg: (_color: string, text: string) => text }, setStatus: () => {},
      custom: (factory: (...args: unknown[]) => NonNullable<typeof overlay>) => new Promise<void>((resolve) => {
        finish = () => { overlay!.dispose(); resolve(); };
        closers.push(() => finish());
        overlay = factory({ terminal: { rows: 40 }, requestRender: () => {} }, { fg: (_c: string, t: string) => t, bold: (t: string) => t }, new KeybindingsManager(TUI_KEYBINDINGS), () => finish());
      }),
    },
  };
  const screen = () => overlay!.render(150).map(stripTerminalSequences).join("\n");
  const opened = commands.get("cc")!("", ctx);
  return { agentDir, screen, opened, events, ctx, press: (...keys: string[]) => { for (const key of keys) { overlay!.handleInput(key); screen(); } }, close: () => finish() };
}

test("with no machines file the screen is as before, and a bad one is told without taking anything away", async () => {
  const none = setup(null);
  assert.match(none.screen(), /What are you going to do today\?/);
  assert.doesNotMatch(none.screen(), /pi-command-center\.json/);
  none.close();
  await none.opened;
  const bad = setup("{ not json");
  const normalized = bad.screen().replace(/[│╭╮╰╯]+/g, " ").replace(/\s+/g, " ");
  assert.match(normalized, /pi-command-center\.json: not valid JSON/);
  bad.close();
  await bad.opened;
});

test("this machine shows at once while another has not answered, and closing the view ends its process", async () => {
  const pidFile = join(tempDir(), "pid");
  const h = setup({ machines: [{ name: "slow", command: silent(pidFile) }] }, (agentDir) => publish(agentDir, snapshot()));
  assert.match(h.screen(), /This computer[\s\S]*slow\s+0 sessions · connecting…/);
  const pid = await until(() => existsSync(pidFile) && Number(readFileSync(pidFile, "utf8")), 8000, "child");
  h.close();
  await h.opened;
  await until(() => !alive(pid), 8000, "the child to end");
});

test("a reload or quit ends the other machines' processes at once", async () => {
  const pidFile = join(tempDir(), "pid");
  const h = setup({ machines: [{ name: "slow", command: silent(pidFile) }] });
  const pid = await until(() => existsSync(pidFile) && Number(readFileSync(pidFile, "utf8")), 8000, "child");
  h.events.get("session_shutdown")!({}, h.ctx);
  await until(() => !alive(pid), 8000, "the child to end");
  await h.opened;
});

test("another machine's session is shown in its box, and a message to it goes there and not to the same id here", async () => {
  const there = machineDirs();
  publish(there.agentDir, snapshot({}, "twin"));
  const remoteOwner = fakeInboxOwner(there.agentDir, "twin", () => ({ ok: true, data: {} }));
  let localOwner: ReturnType<typeof fakeInboxOwner> | undefined;
  const h = setup({ machines: [{ name: "faraway", command: fixtureMachine(there) }] }, (agentDir) => {
    publish(agentDir, snapshot({}, "twin"));
    localOwner = fakeInboxOwner(agentDir, "twin", () => ({ ok: true, data: {} }));
  });
  try {
    // The helper now says its system (GPUI map.rs:1770-1773).
    await until(() => /faraway\s+\w+, 1 session /.test(h.screen()) && /This computer\s.*1 session/.test(h.screen()), 8000, "both machines");
    h.press("\t", "/", ..."faraway", KEY.enter, KEY.enter);
    assert.match(h.screen(), /Main · faraway · [^⌄]+⌄/);
    for (const char of "over there") h.press(char);
    h.press("\r");
    await until(() => /Sent to “Main · faraway · [^”]+”/.test(h.screen()), 8000, "the outcome");
    assert.equal(remoteOwner.seen.length, 1);
    assert.equal(localOwner!.seen.length, 0);
  } finally {
    remoteOwner.close();
    localOwner!.close();
    h.close();
    await h.opened;
  }
});
