// Images to a new session: it starts without the message, which goes once that very session says it takes images.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { attachStore } from "../../src/command-center/launches.ts";
import { newDrafts } from "../../src/command-center/view.ts";
import { PNG } from "../attach/pictures.ts";
import { KEY, open, session } from "./harness.ts";

const dir = mkdtempSync(join(tmpdir(), "cc-new-images-"));
const shot = join(dir, "shot.png");
writeFileSync(shot, PNG);
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const can = { sendMessage: true, answerQuestion: false, cancelSubagent: false, abortTurn: true, sendImages: true };
const born = (id = "fresh", over: Parameters<typeof session>[1] = {}) => session(id, { pid: 50, herdr: { paneId: "w1:p2" } as never, capabilities: can, state: "idle", ...over });
const STARTED = { ok: true, tabId: "w1:t2", paneId: "w1:p2" } as const;
type Ui = ReturnType<typeof open>;
const words = (ui: Ui) => ui.screen().replace(/\s+/g, " ");
const request = (ui: Ui, at = 0) => ui.sent[at]!.request as { kind: string; text: string; images?: Array<{ path: string }> };
const settled = async (ui: Ui) => { await ui.tick(); await new Promise((r) => setImmediate(r)); ui.screen(); };

async function start(sessions = [] as ReturnType<typeof session>[], options: Parameters<typeof open>[1] = {}, text = "see ", result: Parameters<Ui["finishStart"]>[0] = STARTED) {
  const ui = open(sessions, options);
  ui.screen();
  ui.type(text);
  ui.press(paste(shot));
  await ui.tick();
  ui.screen();
  ui.hit(KEY.enter);
  await ui.finishStart(result);
  return ui;
}

const kept = (ui: Ui) => assert.match(ui.screen(), /\[Image #1\] shot\.png/);

test("it starts without the message, says it waits, and sends text and image once to that session", async () => {
  const ui = await start();
  assert.equal(ui.started.length, 1);
  assert.equal(ui.started[0]!.text, null);
  assert.equal(ui.sent.length, 0);
  assert.match(words(ui), /Starting a session in here\. Your message and images are not sent yet: they go once it is up, while cc stays open\./);
  assert.match(words(ui), /Starting a session in here; not sent yet, keep cc open: “see \[Image #1/);
  ui.update([born()]);
  await settled(ui);
  ui.update([born("fresh", { contextPercent: 1 })]);
  await settled(ui);
  assert.equal(ui.sent.length, 1);
  assert.equal(ui.sent[0]!.target.id, "fresh");
  assert.equal(request(ui).kind, "send_prompt");
  assert.equal(request(ui).text, "see [Image #1]");
  assert.deepEqual(readFileSync(request(ui).images![0]!.path), PNG);
  await ui.settle({ status: "accepted", data: {} });
  assert.match(words(ui), /Sent to “fresh”/);
  assert.doesNotMatch(ui.screen(), /not sent yet|Not sent/);
});

test("only the session whose process is in the pane this press started gets it", async () => {
  const asked: number[] = [];
  const ui = await start([], { inspect: ({ pid }) => { asked.push(pid as number); return pid === 50 ? "session" : "not-that-session"; } });
  const elsewhere = born("elsewhere", { pid: 50, herdr: { paneId: "w1:p9" } as never });
  const stale = born("stale", { pid: 7 });
  const far = born("far", { machine: "laptop" });
  ui.update([elsewhere, stale, far]);
  await settled(ui);
  assert.equal(ui.sent.length, 0);
  ui.update([elsewhere, stale, far, born()]);
  await settled(ui);
  assert.equal(ui.sent.length, 1);
  assert.equal(ui.sent[0]!.target.id, "fresh");
  assert.ok(asked.includes(7) && asked.includes(50));
});

test("someone who typed there first changes nothing: it is still sent, not taken as already there", async () => {
  const ui = await start();
  ui.update([born("fresh", { state: "working", said: { text: "hello", at: 2 } as never })]);
  await settled(ui);
  assert.equal(ui.sent.length, 1);
  await ui.settle({ status: "accepted", data: { queued: true } });
  assert.doesNotMatch(ui.screen(), /Not sent/);
});

test("a model without images refuses: all is kept for that session, and said", async () => {
  const ui = await start();
  ui.update([born()]);
  await settled(ui);
  await ui.settle({ status: "rejected", code: "no_image_input", message: "gpt-x does not accept images." });
  assert.match(words(ui), /Its agent didn't take your message, which is still here\. gpt-x does not accept images\./);
  assert.match(words(ui), /fresh: Its agent didn't take your message.*“see \[Image #1\]”/);
  ui.hit("\x1bi");
  kept(ui);
  assert.match(ui.screen(), /fresh ⌄/);
});

test("an answer that never came may have arrived, and is not sent again", async () => {
  const ui = await start();
  ui.update([born()]);
  await settled(ui);
  await ui.settle({ status: "timeout" } as never);
  ui.update([born("fresh", { contextPercent: 2 })]);
  await settled(ui);
  assert.equal(ui.sent.length, 1);
  assert.match(words(ui), /May have arrived at fresh/);
  assert.doesNotMatch(ui.screen(), /Not sent/);
});

test("an old publisher without sendImages: nothing is sent, and all is kept for that session", async () => {
  const ui = await start();
  ui.update([born("fresh", { capabilities: { ...can, sendImages: false } })]);
  await settled(ui);
  assert.equal(ui.sent.length, 0);
  assert.match(words(ui), /“fresh” can't take images, so nothing was sent\. Your message is still here\./);
  assert.match(words(ui), /fresh: “fresh” can't take images.*Put it back/);
});

const clock = (t: TestContext) => t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1_800_000_000_000 });

test("a session that never shows up: after a minute all comes back to the box", async (t) => {
  clock(t);
  const ui = await start();
  t.mock.timers.tick(58_000);
  await settled(ui);
  assert.match(words(ui), /not sent yet/);
  t.mock.timers.tick(4_000);
  await settled(ui);
  assert.match(words(ui), /The new session in here didn't show up in 60 seconds\. Your message and images were not sent and are still here\./);
  kept(ui);
  ui.update([born()]);
  await settled(ui);
  assert.equal(ui.sent.length, 0);
});

test("a session that ends before it shows up: all comes back", async (t) => {
  clock(t);
  const ui = await start([], { pane: () => "gone" });
  t.mock.timers.tick(2_000);
  await settled(ui);
  assert.match(words(ui), /The new session in here ended before your message was sent\. It is still here\./);
  kept(ui);
  assert.equal(ui.sent.length, 0);
});

test("cc closed first: nothing is sent later, and the draft comes back held, naming where it was going", async () => {
  const drafts = newDrafts();
  const ui = await start([], { drafts });
  ui.center.dispose();
  const again = open([born()], { drafts });
  await settled(again);
  assert.equal(again.sent.length, 0);
  assert.match(words(again), /Not sent to a new session in here: “see \[Image #1\]”/);
  again.hit("\x1bi");
  kept(again);
  again.hit(KEY.enter);
  assert.equal(again.sent.length + again.started.length, 0);
});

test("Pi killed while it waits, or while Herdr is still starting it: the store brings it back held", async () => {
  const child = fileURLToPath(new URL("./kept-child.ts", import.meta.url));
  for (const action of ["image", "image-starting"]) {
    const store = mkdtempSync(join(dir, "agent-"));
    assert.throws(() => execFileSync(process.execPath, [child, store, action, shot], { stdio: "pipe", timeout: 20_000 }), (error: { signal?: string }) => error.signal === "SIGKILL");
    const drafts = newDrafts();
    attachStore(drafts, store, "pc");
    const again = open([born()], { drafts });
    await settled(again);
    assert.equal(again.sent.length, 0, action);
    assert.match(words(again), /Not sent to a new session in here: “do not lose me ?\[Image #1\]”/, action);
    again.hit("\x1bi");
    kept(again);
  }
});

test("Herdr not saying whether it started: the message was not sent, and is not called maybe", async () => {
  const ui = await start([], {}, "see ", { ok: false, unknown: true, why: "Herdr didn't answer" });
  assert.match(words(ui), /Herdr didn't say whether the session started\. Your message and images were not sent and are still here\./);
  assert.doesNotMatch(ui.screen(), /May have arrived|Starting a session/);
  kept(ui);
});

test("without a pane it cannot be told apart, so nothing is sent", async () => {
  const ui = await start([], {}, "see ", { ok: true, tabId: "w1:t2" });
  assert.match(words(ui), /It started, but Herdr didn't say which pane, so your message and images were not sent\. They are still here\./);
  kept(ui);
  ui.update([born()]);
  await settled(ui);
  assert.equal(ui.sent.length, 0);
});

test("a text over the limit goes staged, with its images", async () => {
  const ui = open([]);
  ui.screen();
  ui.press(paste("x".repeat(40_000)));
  ui.press(paste(shot));
  await ui.tick();
  ui.screen();
  for (let i = 0; i < 400 && ui.screen().includes("more above"); i++) ui.hit(KEY.pageUp);
  ui.hit(KEY.enter);
  await ui.finishStart(STARTED);
  ui.update([born()]);
  await settled(ui);
  assert.equal(ui.sent.length, 1);
  assert.match(request(ui).text, /My whole message is in the file/);
  assert.equal(request(ui).images!.length, 1);
});

test("a file that changed while the new session came up is not sent with the message, which is kept", async () => {
  const notes = join(dir, "notes.txt");
  writeFileSync(notes, "as attached");
  const ui = open([]);
  ui.screen();
  ui.type("see ");
  ui.press(paste(shot));
  await settled(ui);
  ui.press(paste(notes));
  await settled(ui);
  ui.hit(KEY.enter);
  await ui.finishStart(STARTED);
  writeFileSync(notes, "changed while it started");
  ui.update([born()]);
  await settled(ui);
  ui.update([born("fresh", { contextPercent: 1 })]);
  await settled(ui);
  assert.equal(ui.sent.length, 0);
  assert.match(words(ui), /notes\.txt changed since you attached it/);
});
