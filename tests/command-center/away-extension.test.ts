import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import commandCenter from "../../extensions/command-center.ts";
import { choiceQuestion, publish, snapshot, tempDir } from "../protocol/fixtures.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

const opened: Array<() => void> = [];
afterEach(() => { for (const close of opened.splice(0)) close(); });

function setup(agentDir: string, id: string, opts?: { checkHerdr?: (paneId: string) => Promise<boolean> }) {
  process.env.GENTLE_PI_AGENT_HOME = agentDir;
  process.env.GENTLE_TOWER_HOME = join(agentDir, "tower", "sessions");
  const events = new Map<string, Handler>();
  const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
  commandCenter({
    registerCommand: (name: string, { handler }: { handler: never }) => commands.set(name, handler),
    registerShortcut: () => {},
    on: (name: string, handler: Handler) => events.set(name, handler),
    getCommands: () => [],
    sendUserMessage: () => {},
  } as unknown as ExtensionAPI, opts);
  const notices: Array<{ text: string; level: string }> = [];
  let finish = () => {};
  const ctx = {
    mode: "tui",
    cwd: "/work/here",
    isIdle: () => true,
    sessionManager: { getSessionId: () => id, getSessionDir: () => "" },
    ui: {
      theme: { fg: (_color: string, text: string) => text },
      setStatus: () => {},
      notify: (text: string, level: string) => notices.push({ text, level }),
      custom: (factory: (...args: unknown[]) => { dispose(): void }) => new Promise<void>((resolve) => {
        const overlay = factory(
          { terminal: { rows: 40 }, requestRender: () => {} },
          { fg: (_c: string, t: string) => t, bold: (t: string) => t },
          new KeybindingsManager(TUI_KEYBINDINGS),
          () => finish(),
        );
        finish = () => { overlay.dispose(); resolve(); };
        opened.push(finish);
      }),
    },
  };
  return { ctx, notices, events, commands, finish: () => finish() };
}

test("extension notifies on new question when cc is closed and focused, silent while cc is open", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"] });
  const prevPane = process.env.HERDR_PANE_ID;
  delete process.env.HERDR_PANE_ID;
  const agentDir = tempDir();
  const h = setup(agentDir, "mine");
  try {
    h.events.get("session_start")!({}, h.ctx);
    h.events.get("input")!({ source: "interactive" }, h.ctx);
    assert.equal(h.notices.length, 0);

    // Other session asks a question -> notified
    publish(agentDir, snapshot({ pendingQuestion: choiceQuestion() } as never, "other"));
    mock.timers.tick(10_000);
    assert.equal(h.notices.length, 1);
    assert.match(h.notices[0]!.text, /needs you/i);
    assert.match(h.notices[0]!.text, /\/cc/);

    // Same question again -> silent
    mock.timers.tick(10_000);
    assert.equal(h.notices.length, 1);

    // Open cc -> silent even when another session asks
    const open = h.commands.get("cc")!("", h.ctx);
    publish(agentDir, snapshot({ pendingQuestion: choiceQuestion() } as never, "third"));
    mock.timers.tick(10_000);
    assert.equal(h.notices.length, 1);
    h.finish();
    await open;
  } finally {
    h.events.get("session_shutdown")!({}, h.ctx);
    if (prevPane !== undefined) process.env.HERDR_PANE_ID = prevPane;
    mock.timers.reset();
  }
});

test("two sessions sharing one agent dir: hidden polls first, focused session gets the notice", () => {
  mock.timers.enable({ apis: ["setInterval", "Date"] });
  const prevPane = process.env.HERDR_PANE_ID;
  delete process.env.HERDR_PANE_ID;
  const agentDir = tempDir();
  const hidden = setup(agentDir, "hidden");
  const front = setup(agentDir, "front");
  try {
    // Hidden started first; front received interactive input; non-interactive input does NOT steal focus.
    hidden.events.get("session_start")!({}, hidden.ctx);
    front.events.get("session_start")!({}, front.ctx);
    front.events.get("input")!({ source: "interactive" }, front.ctx);
    hidden.events.get("input")!({ source: "extension" }, hidden.ctx);

    publish(agentDir, snapshot({ pendingQuestion: choiceQuestion() } as never, "other"));
    // Hidden polls first (it started first, so its interval ticks first): must NOT steal the claim
    mock.timers.tick(10_000);
    assert.equal(hidden.notices.length, 0);
    assert.equal(front.notices.length, 1);
  } finally {
    hidden.events.get("session_shutdown")!({}, hidden.ctx);
    front.events.get("session_shutdown")!({}, front.ctx);
    if (prevPane !== undefined) process.env.HERDR_PANE_ID = prevPane;
    mock.timers.reset();
  }
});

test("front session claims its own question silently so hidden session does not tell it on tab switch", () => {
  mock.timers.enable({ apis: ["setInterval", "Date"] });
  const prevPane = process.env.HERDR_PANE_ID;
  delete process.env.HERDR_PANE_ID;
  const agentDir = tempDir();
  const front = setup(agentDir, "front");
  const hidden = setup(agentDir, "hidden");
  try {
    front.events.get("session_start")!({}, front.ctx);
    hidden.events.get("session_start")!({}, hidden.ctx);
    front.events.get("input")!({ source: "interactive" }, front.ctx);

    // Front itself asks a question
    publish(agentDir, snapshot({ pendingQuestion: choiceQuestion() } as never, "front"));
    mock.timers.tick(10_000);
    assert.equal(front.notices.length, 0);
    assert.equal(hidden.notices.length, 0);

    // User switches to hidden tab: hidden must NOT announce front's already-claimed question
    hidden.events.get("input")!({ source: "interactive" }, hidden.ctx);
    mock.timers.tick(10_000);
    assert.equal(hidden.notices.length, 0);
  } finally {
    front.events.get("session_shutdown")!({}, front.ctx);
    hidden.events.get("session_shutdown")!({}, hidden.ctx);
    if (prevPane !== undefined) process.env.HERDR_PANE_ID = prevPane;
    mock.timers.reset();
  }
});

test("waiting session with its own claim already on disk does not ask Herdr again", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"] });
  const prevPane = process.env.HERDR_PANE_ID;
  process.env.HERDR_PANE_ID = "w1:p1";
  const agentDir = tempDir();
  let calls = 0;
  const h = setup(agentDir, "mine", { checkHerdr: async () => { calls++; return true; } });
  try {
    h.events.get("session_start")!({}, h.ctx);
    publish(agentDir, snapshot({ pendingQuestion: choiceQuestion() } as never, "mine"));
    mock.timers.tick(10_000);
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);

    // Subsequent polls while still waiting must NOT call Herdr again
    mock.timers.tick(10_000);
    await new Promise((r) => setImmediate(r));
    mock.timers.tick(10_000);
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1);
  } finally {
    h.events.get("session_shutdown")!({}, h.ctx);
    if (prevPane !== undefined) process.env.HERDR_PANE_ID = prevPane;
    else delete process.env.HERDR_PANE_ID;
    mock.timers.reset();
  }
});
