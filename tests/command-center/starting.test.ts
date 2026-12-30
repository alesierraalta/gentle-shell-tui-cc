// A new session's first message is kept until there is proof the session has it (T31, L120).
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { KEY, open, session } from "./harness.ts";

const born = (overrides: Parameters<typeof session>[1] = {}) =>
  session("new", { herdr: { paneId: "w1:p2" }, name: "agree", state: "idle", project: { cwd: "/work/here", branch: null, dirty: 0 }, ...overrides });
const turn = { from: "user", to: null, text: "make the two chats agree", at: 1 } as const;

async function start(t: TestContext, options: Parameters<typeof open>[1] = {}, result = { ok: true as const, tabId: "w1:t2", paneId: "w1:p2" }) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  const ui = open([session("aaa")], { cols: 120, rows: 40, ...options });
  ui.type("make the two chats agree");
  ui.hit(KEY.enter);
  await ui.finishStart(result);
  return ui;
}
/** The check made while a new session has not shown anything. */
const later = async (ui: ReturnType<typeof open>, t: TestContext) => { t.mock.timers.tick(2000); await ui.tick(); await ui.tick(); };

test("after Herdr answers, the text is still shown, as starting", async (t) => {
  const ui = await start(t);
  assert.match(ui.screen(), /Starting a session in here: “make the two chats agree”/);
});

test("a session that is up but idle without a turn has not taken it: the text stays and it can be opened", async (t) => {
  const ui = await start(t);
  ui.update([session("aaa"), born()]);
  assert.doesNotMatch(ui.screen(), /took your message/);
  assert.match(ui.screen(), /“agree” is up but hasn't shown your message: “make the two/);
  t.mock.timers.tick(1000);
  ui.click("Open it");
  await ui.tick();
  assert.deepEqual(ui.asked, ["focus here w1:p2 1"]);
});

test("a published turn is the proof, and only then is the text dropped", async (t) => {
  const ui = await start(t);
  ui.update([session("aaa"), born({ state: "working", messages: [turn] })]);
  assert.doesNotMatch(ui.screen(), /make the two chats agree/);
});

test("its session file is proof too", async (t) => {
  let file: string | null = null;
  const ui = await start(t, { file: () => file });
  ui.update([session("aaa"), born({ state: "working" })]);
  assert.match(ui.screen(), /make the two chats agree/);
  file = "/sessions/new.jsonl";
  await later(ui, t);
  assert.doesNotMatch(ui.screen(), /make the two chats agree|took your message/);
});

test("a pane gone before the session showed anything gives the text back", async (t) => {
  let pane: "there" | "gone" = "there";
  const ui = await start(t, { pane: () => pane });
  await later(ui, t);
  assert.match(ui.screen(), /Starting a session in here/);
  pane = "gone";
  await later(ui, t);
  assert.match(ui.screen(), /A session couldn't start in this workspace's folder\. Your message is still here\./);
  assert.match(ui.screen(), /❯ make the two chats agree/);
  assert.equal(ui.started.length, 1);
});

test("a session that was up and went without a turn may have got it: never “Not sent”", async (t) => {
  const ui = await start(t, { pane: () => "gone" });
  ui.update([session("aaa"), born()]);
  ui.update([session("aaa")]);
  await later(ui, t);
  assert.match(ui.screen(), /May have arrived at a new session in here: “make the two chats agree”/);
  assert.doesNotMatch(ui.screen(), /Not sent/);
  assert.equal(ui.started.length, 1);
});

test("when nothing can be told, it says to look there before sending again", async (t) => {
  const ui = await start(t, { pane: () => "unknown" });
  await later(ui, t);
  assert.match(ui.screen(), /Herdr didn't say whether the session started\. Look there before you send it again/);
  assert.match(ui.screen(), /May have arrived at a new session in here/);
  assert.doesNotMatch(ui.screen(), /Not sent/);
});

test("an answer without a pane leaves the text as one that may have arrived", async (t) => {
  const ui = await start(t, {}, { ok: true, tabId: "w1:t2" } as never);
  assert.match(ui.screen(), /May have arrived at a new session in here: “make the two chats agree”/);
  assert.doesNotMatch(ui.screen(), /Sent to a new session/);
  assert.doesNotMatch(ui.screen(), /Open session/);
});
