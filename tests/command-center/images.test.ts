import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { attachStore, keepDrafts } from "../../src/command-center/launches.ts";
import { newDrafts } from "../../src/command-center/view.ts";
import { PNG } from "../attach/pictures.ts";
import { asking, KEY, open, session } from "./harness.ts";

const dir = mkdtempSync(join(tmpdir(), "cc-images-"));
const file = (name: string, bytes: Buffer | string = PNG) => { const path = join(dir, name); writeFileSync(path, bytes); return path; };
const shot = file("shot.png");
const other = file("other.png");
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const can = { sendMessage: true, answerQuestion: false, cancelSubagent: false, abortTurn: true, sendImages: true };
const taker = (id = "alpha", over = {}) => session(id, { capabilities: can, ...over });
const chosen = (sessions = [taker()], options: Parameters<typeof open>[1] = {}) => {
  const ui = open(sessions, options);
  ui.screen();
  ui.card(sessions[0]!.id);
  ui.screen();
  return ui;
};
const drop = async (ui: ReturnType<typeof open>, text: string) => { ui.press(paste(text)); await ui.tick(); ui.screen(); };
/** The screen with its wrapping undone, for a sentence longer than a line. */
const words = (ui: ReturnType<typeof open>) => ui.screen().replace(/\s+/g, " ");
const request = (ui: ReturnType<typeof open>, at = 0) => ui.sent[at]!.request as { kind: string; text: string; images?: Array<{ path: string; mimeType: string }> };

test("a dropped image is a token in the text and a row with name, size and Remove", async () => {
  const ui = chosen();
  ui.type("look ");
  await drop(ui, `'${shot}'`);
  const screen = ui.screen();
  assert.match(screen, /\[Image #1\] shot\.png · \d+ B +Remove/);
  assert.match(screen, /❯ look \[Image #1\]/);
  assert.ok(!screen.includes(shot));
});

test("it is sent with a private copy, one send for one Enter", async () => {
  const ui = chosen();
  await drop(ui, shot);
  ui.hit(KEY.enter, KEY.enter);
  assert.equal(ui.sent.length, 1);
  const sent = request(ui);
  assert.equal(sent.text, "[Image #1]");
  assert.equal(sent.images!.length, 1);
  assert.notEqual(sent.images![0]!.path, shot);
  assert.deepEqual(readFileSync(sent.images![0]!.path), PNG);
  assert.equal(statSync(sent.images![0]!.path).mode & 0o777, 0o600);
  assert.equal(ui.sent[0]!.target.capabilities?.sendImages, true);
});

test("a symbolic link the user names is followed", async () => {
  const link = join(dir, "link.png");
  symlinkSync(shot, link);
  const ui = chosen();
  await drop(ui, link);
  assert.match(ui.screen(), /\[Image #1\] link\.png/);
});

test("a path to something else stays as text", async () => {
  const notes = file("notes.txt", "hello");
  const ui = chosen();
  await drop(ui, notes);
  assert.match(ui.screen(), /notes\.txt/);
  assert.ok(!ui.screen().includes("[Image"));
});

test("Remove takes the image and its token away, and the others are numbered again", async () => {
  const ui = chosen();
  await drop(ui, `${shot} ${other}`);
  assert.match(ui.screen(), /\[Image #2\] other\.png/);
  ui.click("Remove");
  const screen = ui.screen();
  assert.match(screen, /\[Image #1\] other\.png/);
  assert.ok(!screen.includes("shot.png") && !screen.includes("[Image #2]"));
});

test("deleting the token drops the image", async () => {
  const ui = chosen();
  await drop(ui, shot);
  ui.hit("\x7f");
  assert.ok(!ui.screen().includes("shot.png"));
});

test("Ctrl+V takes the clipboard image, or says why not", async () => {
  const ui = chosen([taker()], { clipboard: async () => ({ ok: true, image: { name: "The pasted image", size: PNG.length, mimeType: "image/png", bytes: PNG } }) });
  ui.hit("\x16");
  await ui.tick();
  assert.match(ui.screen(), /\[Image #1\] The pasted image · \d+ B/);
  const none = chosen([taker()], { clipboard: async () => ({ ok: false, reason: "no-image", words: "There is no image on the clipboard." }) });
  none.hit("\x16");
  await none.tick();
  assert.match(words(none), /There is no image on the clipboard\./);
});

test("nothing is sent while an image is still being read", async () => {
  const ui = chosen([taker()], { clipboard: () => new Promise(() => {}) });
  ui.type("hi");
  ui.hit("\x16", KEY.enter);
  assert.equal(ui.sent.length, 0);
  assert.match(words(ui), /Something you attached was still being read/);
});

test("a session without sendImages is refused, and everything stays", async () => {
  const ui = chosen([session("alpha")]);
  await drop(ui, shot);
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 0);
  assert.match(words(ui), /This session can't take images/);
  assert.match(ui.screen(), /\[Image #1\] shot\.png/);
});

test("the publisher's refusal is shown in GPUI's sentence and all is kept", async () => {
  const ui = chosen();
  await drop(ui, shot);
  ui.hit(KEY.enter);
  await ui.settle({ status: "rejected", code: "no_image_input", message: "gpt-x does not accept images." });
  assert.match(words(ui), /Its agent didn't take your message, which is still here\. gpt-x does not accept images\./);
  assert.ok(!ui.screen().includes("no_image_input"));
  assert.match(ui.screen(), /\[Image #1\] shot\.png/);
});

test("a command refusal has no code", async () => {
  const ui = chosen();
  ui.type("/compact");
  ui.hit(KEY.enter);
  await ui.settle({ status: "rejected", code: "terminal_command", message: "Open that session's terminal to run /commands." });
  assert.match(words(ui), /Its agent didn't take your message, which is still here\. Open that session's terminal to run \/commands\./);
  assert.ok(!ui.screen().includes("terminal_command"));
  assert.match(ui.screen(), /❯ \/compact/);
});

test("a bare ! says there is nothing to run", () => {
  for (const bare of ["!", "!!", "! "]) {
    const ui = chosen();
    ui.type(bare);
    ui.hit(KEY.enter);
    assert.equal(ui.sent.length, 0);
    assert.match(words(ui), /There is nothing to run after the !/);
  }
});

test("a shell command carries no image", async () => {
  const ui = chosen();
  ui.type("!ls ");
  await drop(ui, shot);
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 0);
  assert.match(words(ui), /Shell commands cannot carry attachments/);
});

test("Send it as a message keeps the same rules", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const ui = chosen([asking("alpha")]);
  ui.type("!");
  ui.update([taker()]);
  ui.screen();
  ui.click("Send it as a message");
  t.mock.timers.tick(1000);
  ui.screen();
  ui.press(KEY.enter);
  assert.equal(ui.sent.length, 0);
  assert.match(words(ui), /There is nothing to run after the !/);
});

test("an answer refuses images in GPUI's words", async () => {
  const ui = chosen([asking("alpha")]);
  await drop(ui, shot);
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 0);
  assert.match(words(ui), /An answer is only text\. Remove the images and files, or send them as a message\./);
});

test("over 32 MiB together is refused before anything is added to it", async () => {
  const big = (name: string) => { const path = file(name); truncateSync(path, 17 * 1024 * 1024); return path; };
  const ui = chosen();
  await drop(ui, `${big("a.png")} ${big("b.png")}`);
  assert.match(words(ui), /Images must be 32 MB or smaller together\./);
  assert.ok(!ui.screen().includes("[Image #2]"));
});

test("a long text with an image stages both and the action stays under 16 KiB", async () => {
  const ui = chosen([taker()], { rows: 60 });
  await drop(ui, shot);
  ui.press(paste("x".repeat(40_000)));
  ui.screen();
  for (let i = 0; i < 400 && ui.screen().includes("more above"); i++) ui.hit(KEY.pageUp);
  ui.hit(KEY.enter);
  const sent = request(ui);
  assert.equal(sent.images!.length, 1);
  assert.match(sent.text, /My whole message is in the file/);
  assert.ok(Buffer.byteLength(JSON.stringify(sent)) < 16 * 1024);
});

test("another machine gets one upload at a time, then one send", async () => {
  const waiting: Array<() => void> = [];
  const uploaded: string[] = [];
  const ui = chosen([taker("alpha", { machine: "box" })], {
    stageImage: (machine) => new Promise((resolve) => waiting.push(() => { uploaded.push(machine); resolve({ ok: true, path: `/r/${uploaded.length}.png` }); })),
  });
  await drop(ui, `${shot} ${other}`);
  ui.hit(KEY.enter, KEY.enter);
  await ui.tick();
  assert.equal(waiting.length, 1);
  waiting[0]!();
  await ui.tick();
  assert.equal(waiting.length, 2);
  assert.equal(ui.sent.length, 0);
  waiting[1]!();
  await ui.tick();
  assert.equal(ui.sent.length, 1);
  assert.deepEqual(request(ui).images!.map((i) => i.path), ["/r/1.png", "/r/2.png"]);
});

test("a failed upload keeps text and images", async () => {
  const ui = chosen([taker("alpha", { machine: "box" })], { stageImage: async () => ({ ok: false, reason: "old-helper", words: "The helper on box is too old to take images. Update it there. Your message is still here." }) });
  await drop(ui, shot);
  ui.hit(KEY.enter);
  await ui.tick();
  assert.equal(ui.sent.length, 0);
  assert.match(words(ui), /too old to take images/);
  assert.match(ui.screen(), /\[Image #1\] shot\.png/);
});

test("nothing is sent after cc closes during an upload", async () => {
  let finish = () => {};
  const ui = chosen([taker("alpha", { machine: "box" })], { stageImage: () => new Promise((resolve) => { finish = () => resolve({ ok: true, path: "/r/1.png" }); }) });
  await drop(ui, shot);
  ui.hit(KEY.enter);
  await ui.tick();
  ui.center.dispose();
  finish();
  await ui.tick();
  assert.equal(ui.sent.length, 0);
});

test("images a short screen can't all show are not sent", async () => {
  const ui = chosen([taker()], { rows: 24 });
  await drop(ui, Array(12).fill(shot).join(" "));
  assert.match(ui.screen(), /… 3 more images/);
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 0);
  assert.match(words(ui), /Make the terminal taller to see every image/);
});

const agentDir = () => { const at = mkdtempSync(join(tmpdir(), "cc-drafts-")); chmodSync(at, 0o700); mkdirSync(join(at, "desktop"), { mode: 0o700 }); return at; };
const imagesDir = (at: string) => join(at, "desktop", "pi-command-center-drafts", "images");
/** As a new process would: nothing carried over but what is on disk. */
const restart = (at: string) => { delete (globalThis as Record<symbol, unknown>)[Symbol.for("pi-command-center.drafts-process")]; const drafts = newDrafts(); attachStore(drafts, at, "pc"); return drafts; };

test("drafts keep their images across a restart, privately, and drop them once sent", async () => {
  const at = agentDir();
  const drafts = restart(at);
  const ui = chosen([taker()], { drafts });
  await drop(ui, shot);
  keepDrafts(drafts, "pc", true);
  const [kept] = readdirSync(imagesDir(at));
  assert.equal(statSync(join(imagesDir(at), kept!)).mode & 0o777, 0o600);
  const again = restart(at);
  assert.equal(again.field.getValue(), "[Image #1]");
  assert.deepEqual(again.field.images.map((i) => [i.name, i.bytes.equals(PNG)]), [["shot.png", true]]);
  const next = chosen([taker()], { drafts: again });
  assert.match(next.screen(), /\[Image #1\] shot\.png/);
  again.field.setText("");
  keepDrafts(again, "pc", true);
  assert.deepEqual(readdirSync(imagesDir(at)), []);
});

test("an image that can't be read again is said, never sent without a word", async () => {
  const at = agentDir();
  const drafts = restart(at);
  const ui = chosen([taker()], { drafts });
  ui.type("see ");
  await drop(ui, shot);
  keepDrafts(drafts, "pc", true);
  unlinkSync(join(imagesDir(at), readdirSync(imagesDir(at))[0]!));
  const again = restart(at);
  const next = open([taker()], { drafts: again });
  assert.match(words(next), /An image of your message couldn't be read again\. Attach it once more if you need it\./);
  assert.equal(again.field.getValue(), "see");
  assert.equal(again.field.images.length, 0);
});
