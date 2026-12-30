// Unsent text survives cc and Pi (L127): real files, and processes that are killed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { attachStore } from "../../src/command-center/launches.ts";
import { type Drafts, newDrafts } from "../../src/command-center/view.ts";
import { draftsDir, openDrafts, type SavedDrafts } from "../../src/drafts/store.ts";
import { asking, KEY, open, session } from "./harness.ts";

const temp = () => mkdtempSync(join(tmpdir(), "cc-kept-"));
const child = fileURLToPath(new URL("./kept-child.ts", import.meta.url));
const killed = (agentDir: string, action: string) => {
  assert.throws(() => execFileSync(process.execPath, [child, agentDir, action], { stdio: "pipe", timeout: 20_000 }), (error: { signal?: string }) => error.signal === "SIGKILL");
};
const restart = (agentDir: string, sessions = [session("alpha")], options: Parameters<typeof open>[1] = {}) => {
  const drafts = newDrafts();
  attachStore(drafts, agentDir, "pc");
  return { drafts, ui: open(sessions, { drafts, ...options }) };
};

test("text typed for a session comes back to it after the process is killed, and nothing is sent", () => {
  const dir = temp();
  killed(dir, "typed");
  const { ui } = restart(dir);
  assert.match(ui.screen(), /❯ do not lose me/);
  assert.match(ui.screen(), /alpha ⌄/);
  assert.equal(ui.sent.length + ui.started.length, 0);
});

test("text being sent when the process was killed comes back as one that may have arrived", () => {
  const dir = temp();
  killed(dir, "sent");
  const { ui } = restart(dir);
  assert.match(ui.screen(), /May have arrived at alpha: “do not lose me”/);
  assert.equal(ui.sent.length, 0);
});

test("a new session still starting when the process was killed is still starting, and none is started again", () => {
  const dir = temp();
  killed(dir, "starting");
  const { ui } = restart(dir);
  assert.match(ui.screen(), /Starting a session in here: “do not lose me”/);
  assert.equal(ui.started.length, 0);
});

test("a restored text whose session is gone has no recipient, says so and goes nowhere", () => {
  const dir = temp();
  killed(dir, "typed");
  const { ui } = restart(dir, [session("beta")]);
  assert.match(ui.screen(), /alpha — This session closed\./);
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length + ui.started.length, 0);
  assert.match(ui.screen(), /do not lose me/);
});

test("a restored answer is not given to the question that took its place", () => {
  const dir = temp();
  killed(dir, "answer");
  const { ui } = restart(dir, [asking("alpha", { toolCallId: "call-2", question: "Delete everything?" })]);
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 0);
  assert.match(ui.screen(), /do not lose me/);
});

test("a restored text that may have arrived still goes elsewhere only by its button", async () => {
  const dir = temp();
  killed(dir, "sent");
  const { ui } = restart(dir, [session("alpha"), session("beta")]);
  ui.click("Write it again");
  ui.card("beta-repo");
  await new Promise((r) => setTimeout(r, 700));
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 0);
  assert.match(ui.screen(), /written for “alpha”, not for “beta”/);
});

test("a restored text that was refused still goes elsewhere only by its button", async () => {
  const dir = temp();
  killed(dir, "refused");
  const { ui } = restart(dir, [session("alpha"), session("beta")]);
  assert.match(ui.screen(), /❯ do not lose me/);
  ui.card("beta-repo");
  await new Promise((r) => setTimeout(r, 700));
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 0);
  assert.match(ui.screen(), /written for “alpha”, not for “beta”/);
});

test("closing cc writes what is there at once", () => {
  const dir = temp();
  const { ui } = restart(dir);
  ui.screen();
  ui.type("just typed");
  ui.center.dispose();
  const found = execFileSync(process.execPath, ["-e", `process.stdout.write(require("node:fs").readdirSync(${JSON.stringify(draftsDir(dir))}).join())`]);
  assert.match(String(found), /\.json/);
});

/** A store that records what was on its way to disk when something left the process. */
const recording = () => {
  const events: string[] = [];
  let last: SavedDrafts = { box: null, messages: [] };
  const drafts: Drafts = { ...newDrafts(), store: { restored: { box: null, messages: [] }, set: (saved) => { last = saved; }, flush: () => { events.push(`flush ${last.messages.map((m) => m.state).join()}`); return true; } } };
  return { drafts, events, last: () => last };
};

test("the text is on disk before it is sent or a session is started, and starting only once there is a pane", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const record = recording();
  const ui = open([session("alpha")], { drafts: record.drafts });
  ui.screen();
  ui.type("first");
  assert.equal(record.last().box?.text, "first");
  ui.hit(KEY.enter);
  assert.equal(record.events.at(-1), "flush sending");
  assert.equal(ui.started.length, 1);
  await ui.finishStart({ ok: true, tabId: "w1:t2", paneId: "w1:p2" });
  assert.equal(record.last().messages[0]!.state, "starting");
  assert.equal(record.last().messages[0]!.pane, "w1:p2");
  ui.card("alpha-repo");
  ui.type("second");
  ui.hit(KEY.enter);
  assert.match(record.events.at(-1)!, /sending/);
  assert.equal(ui.sent.length, 1);
});

test("a problem of the store is shown", () => {
  const dir = temp();
  openDrafts(dir, () => {});
  mkdirSync(draftsDir(dir), { recursive: true, mode: 0o700 });
  writeFileSync(join(draftsDir(dir), `999999999.${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}.json`), "{broken", { mode: 0o600 });
  const { ui } = restart(dir);
  assert.match(ui.screen(), /A saved draft file is damaged/);
});

test("session_shutdown writes the text typed just before", async () => {
  const dir = temp();
  Object.assign(process.env, { GENTLE_PI_AGENT_HOME: dir, PI_CODING_AGENT_DIR: dir, GENTLE_TOWER_HOME: join(dir, "tower", "sessions") });
  const { default: commandCenter } = await import("../../extensions/command-center.ts");
  const events = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  let command!: (args: string, ctx: unknown) => Promise<void>;
  commandCenter({ registerCommand: (name: string, options: { handler: typeof command }) => { if (name === "cc") command = options.handler; }, registerShortcut: () => {}, on: (name: string, handler: never) => events.set(name, handler), getCommands: () => [] } as unknown as ExtensionAPI);
  const plain = { fg: (_: string, text: string) => text, bold: (text: string) => text };
  const ctx = {
    mode: "tui", cwd: dir, isIdle: () => true,
    sessionManager: { getSessionDir: () => "", getSessionId: () => "own" },
    ui: {
      notify: () => {}, setStatus: () => {},
      custom: (factory: (...args: unknown[]) => { handleInput(data: string): void; dispose(): void }) => new Promise<void>((done) => {
        const view = factory({ terminal: { rows: 40 }, requestRender: () => {} }, plain, { matches: () => false }, () => { view.dispose(); done(); });
        for (const key of "kept on quit") view.handleInput(key);
      }),
    },
  };
  const opened = command("", ctx);
  const kept = (globalThis as Record<symbol, any>)[Symbol.for("pi-command-center.drafts")];
  let finished = 0;
  kept.launches.finish = async () => { finished++; return []; };
  await events.get("session_shutdown")!({ type: "session_shutdown", reason: "reload" }, ctx);
  assert.equal(finished, 0, "a reload keeps waiting");
  await events.get("session_shutdown")!({ type: "session_shutdown", reason: "quit" }, ctx);
  await opened;
  assert.equal(finished, 1, "a quit closes what waits");
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("pi-command-center.drafts")];
  const restored = openDrafts(dir, () => {}).restored;
  const { readdirSync, readFileSync } = await import("node:fs");
  const written = readdirSync(draftsDir(dir)).map((name) => readFileSync(join(draftsDir(dir), name), "utf8")).join();
  assert.match(written + JSON.stringify(restored), /kept on quit/);
});
