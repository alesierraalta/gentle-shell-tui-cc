import { PNG } from "../attach/pictures.ts";
// Row C12 of docs/parity.md: how many sessions need you, in Pi's footer while the Command Center is closed.
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Input, KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import commandCenter from "../../extensions/command-center.ts";
import { choiceQuestion, fakeInboxOwner, publish, snapshot, tempDir } from "../protocol/fixtures.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

/** Closes what a failed test left open: its watchers would keep the run alive. */
const opened: Array<() => void> = [];
afterEach(() => { for (const close of opened.splice(0)) close(); });

function setup() {
  const agentDir = tempDir();
  process.env.GENTLE_PI_AGENT_HOME = agentDir;
  process.env.GENTLE_TOWER_HOME = join(agentDir, "tower", "sessions");
  const events = new Map<string, Handler>();
  const commands = new Map<string, (args: string, ctx: unknown) => Promise<void>>();
  commandCenter({
    registerCommand: (name: string, { handler }: { handler: never }) => commands.set(name, handler),
    registerShortcut: () => {}, on: (name: string, handler: Handler) => events.set(name, handler),
    getCommands: () => [{ name: "deploy", source: "extension" }, { name: "skill:audit", source: "skill" }],
    sendUserMessage: (text: string, options: unknown) => told.push([text, options]),
  } as unknown as ExtensionAPI);
  const told: unknown[] = [];
  const shown: Array<string | undefined> = [];
  let finish = () => {};
  let overlayScreen = () => "";
  let current: unknown;
  const ctx = {
    mode: "tui",
    cwd: "/work/here",
    isIdle: () => true,
    sessionManager: { getSessionId: () => "mine", getSessionDir: () => "" },
    ui: {
      theme: { fg: (_color: string, text: string) => text },
      setStatus: (_key: string, text: string | undefined) => shown.push(text),
      // As Pi does: the factory builds the overlay, and it is disposed once done.
      custom: (factory: (...args: unknown[]) => { dispose(): void }) => new Promise<void>((resolve) => {
        const overlay = factory({ terminal: { rows: 40 }, requestRender: () => {} }, { fg: (_c: string, t: string) => t, bold: (t: string) => t }, new KeybindingsManager(TUI_KEYBINDINGS), () => finish());
        finish = () => { overlay.dispose(); resolve(); };
        opened.push(finish);
        current = overlay;
        overlayScreen = () => (overlay as unknown as { render(cols: number): string[] }).render(120).join("\n");
      }),
    },
  };
  const ask = (id: string) => publish(agentDir, snapshot({ pendingQuestion: choiceQuestion() } as never, id));
  return { ctx, agentDir, shown, told, ask, events, commands, finish: () => finish(), screen: () => overlayScreen(), overlay: () => current as { handleInput(data: string): void } };
}

test("C12 the footer counts the other sessions that need you, and shows nothing at zero", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const h = setup();
  try {
    h.ask("mine");
    h.events.get("session_start")!({}, h.ctx);
    assert.equal(h.shown.at(-1), undefined);
    h.ask("other");
    mock.timers.tick(10_000);
    assert.equal(h.shown.at(-1), "Command Center · 1 needs you");
    h.ask("third");
    mock.timers.tick(10_000);
    assert.equal(h.shown.at(-1), "Command Center · 2 need you");
  } finally {
    h.events.get("session_shutdown")!({}, h.ctx);
    mock.timers.reset();
  }
});

test("C12 it is not read while the Command Center is open, and ends with the session", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const h = setup();
  try {
    h.events.get("session_start")!({}, h.ctx);
    const open = h.commands.get("cc")!("", h.ctx);
    const before = h.shown.length;
    h.ask("other");
    mock.timers.tick(30_000);
    assert.equal(h.shown.length, before);
    h.finish();
    await open;
    assert.equal(h.shown.at(-1), "Command Center · 1 needs you");
    h.events.get("session_shutdown")!({}, h.ctx);
    assert.equal(h.shown.at(-1), undefined);
    const ended = h.shown.length;
    mock.timers.tick(30_000);
    assert.equal(h.shown.length, ended);
  } finally { mock.timers.reset(); }
});

test("C12 without Pi's terminal UI nothing is read or shown", () => {
  const h = setup();
  h.ask("other");
  h.events.get("session_start")!({}, { ...h.ctx, mode: "print" });
  assert.deepEqual(h.shown, []);
});

test("C13 what finishes while the Command Center is closed is listed when it opens", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const h = setup();
  try {
    const at = (state: string) => publish(h.agentDir, snapshot({ activity: { state, label: state }, agents: { items: [], omitted: 0 } } as never, "other"));
    at("working");
    h.events.get("session_start")!({}, h.ctx);
    at("idle");
    mock.timers.tick(10_000);
    const closed = h.commands.get("cc")!("", h.ctx);
    assert.match(h.screen(), /1 session finished/);
    h.finish();
    await closed;
  } finally {
    h.events.get("session_shutdown")!({}, h.ctx);
    mock.timers.reset();
  }
});

test("after /reload into this version, what an earlier one kept in memory still opens and works", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const key = Symbol.for("pi-command-center.drafts");
  const kept = globalThis as unknown as Record<symbol, unknown>;
  const before = kept[key];
  try {
    // As 385b51b keeps it: one-line inputs, and nothing about what was put off or finished.
    const input = new Input({ prompt: "❯ " });
    input.setValue("PRECIOUS");
    kept[key] = { composers: new Map([["message:web", { kind: "message", sessionId: "web", name: "web", question: null, row: 0, input, sending: false }]]), lastActions: new Map() };
    const h = setup();
    const owner = fakeInboxOwner(h.agentDir, "web");
    publish(h.agentDir, snapshot({}, "web"));
    h.events.get("session_start")!({}, h.ctx);
    mock.timers.tick(10_000);
    const open = h.commands.get("cc")!("", h.ctx);
    const overlay = h.overlay();
    // The one kept draft is in the field, for whom it was written.
    assert.match(h.screen(), /PRECIOUS/);
    assert.match(h.screen(), /Main ⌄/);
    overlay.handleInput("!");
    assert.match(h.screen(), /PRECIOUS!/);
    h.finish();
    await open;
    owner.close();
    h.events.get("session_shutdown")!({}, h.ctx);
  } finally {
    kept[key] = before;
    mock.timers.reset();
  }
});

// As gentle-pi publishes the session whose Command Center is open: Pi reports the overlay as a prompt without words.
const OVERLAY = { kind: "prompt", tool: null, toolCallId: null, question: "", header: null, options: [], multi: false, custom: false, context: null,
  questions: [{ question: "", header: null, options: [], multi: false }], terminalOnly: true, promptKind: "custom", openedAt: Date.now() - 120_000 };

test("the open Command Center is no question of its own session, which can be written to from it", async () => {
  const h = setup();
  publish(h.agentDir, snapshot({ activity: { state: "blocked", label: "" }, pendingQuestion: OVERLAY } as never, "mine"));
  const closed = h.commands.get("cc")!("", h.ctx);
  assert.doesNotMatch(h.screen(), /\d (session )?needs? you/);
  const type = (text: string) => { for (const key of text) h.overlay().handleInput(key); h.screen(); };
  // Its card is chosen with the keys, then the message is written.
  type("\t\r");
  type("check the three chats");
  h.overlay().handleInput("\r");
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(h.told, [["check the three chats", { deliverAs: "steer", expandPromptTemplates: false }]]);
  assert.doesNotMatch(h.screen(), /rejected|still waits/);
  h.finish();
  await closed;
});

test("a message to the own session keeps gentle-pi's rules: no shell, no commands, not while compacting; a skill expands", async () => {
  const h = setup();
  publish(h.agentDir, snapshot({ pendingQuestion: OVERLAY } as never, "mine"));
  const closed = h.commands.get("cc")!("", h.ctx);
  const send = async (text: string) => {
    for (const key of ["\t", "\r"]) { h.screen(); h.overlay().handleInput(key); }
    h.screen();
    // Pasted: `/` typed into an empty field finds a session instead.
    h.overlay().handleInput(`\x1b[200~${text}\x1b[201~`);
    h.screen();
    h.overlay().handleInput("\r");
    await new Promise((done) => setImmediate(done));
    const screen = h.screen();
    for (const _ of text) h.overlay().handleInput("\x7f");
    h.overlay().handleInput("\x1b");
    return screen;
  };
  assert.match(await send("!ls"), /agent didn't take your message[^\n]*shell/);
  assert.match(await send("/deploy now"), /agent didn't take your message[^\n]*command/);
  h.events.get("session_before_compact")!({}, h.ctx);
  assert.match(await send("hello"), /agent didn't take your message[^\n]*compacting/i);
  assert.deepEqual(h.told, []);
  h.events.get("session_compact_failed")!({}, h.ctx);
  await send("/skill:audit src");
  assert.deepEqual(h.told, [["/skill:audit src", { deliverAs: "steer", expandPromptTemplates: true }]]);
  h.finish();
  await closed;
});

test("a real question of the own session still shows, and other sessions keep theirs", async () => {
  const h = setup();
  publish(h.agentDir, snapshot({ pendingQuestion: choiceQuestion() } as never, "mine"));
  h.ask("other");
  const closed = h.commands.get("cc")!("", h.ctx);
  assert.match(h.screen(), /2 need you/);
  h.finish();
  await closed;
});

test("an image to the own session goes as image content, and a model without image input is refused in GPUI's words", async () => {
  const h = setup();
  publish(h.agentDir, snapshot({ capabilities: { sendImages: true } } as never, "mine"));
  const path = join(h.agentDir, "shot.png");
  writeFileSync(path, PNG);
  const inbox = fakeInboxOwner(h.agentDir, "mine");
  const model: { id: string; input: string[] } = { id: "tiny", input: ["text"] };
  (h.ctx as { model?: unknown }).model = model;
  const closed = h.commands.get("cc")!("", h.ctx);
  const tick = () => new Promise((done) => setImmediate(done));
  for (const key of ["\t", "\r"]) { h.screen(); h.overlay().handleInput(key); }
  h.screen();
  h.overlay().handleInput(`\x1b[200~${path}\x1b[201~`);
  await tick();
  h.screen();
  h.overlay().handleInput("\r");
  await tick();
  assert.match(h.screen().replace(/\s+/g, " "), /tiny does not accept images\./);
  assert.deepEqual(h.told, []);
  model.input.push("image");
  h.screen();
  h.overlay().handleInput("\r");
  await tick();
  const [content] = h.told[0] as unknown as [Array<{ type: string; data?: string }>];
  assert.deepEqual(content.map((part) => part.type), ["text", "image"]);
  assert.equal(content[1]!.data, PNG.toString("base64"));
  inbox.close();
  h.finish();
  await closed;
});
