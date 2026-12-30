// T51: files as attachments, as GPUI sends them.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { asking, KEY, open, session } from "./harness.ts";

const dir = mkdtempSync(join(tmpdir(), "t51-"));
const notes = join(dir, "notes.txt");
writeFileSync(notes, "twelve bytes");
mkdirSync(join(dir, "src"));
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const here = (id = "alpha", over: Parameters<typeof session>[1] = {}) => session(id, { project: { cwd: dir, branch: null, dirty: null }, ...over });
const row = /notes\.txt · 12 B +Remove/;

const start = (sessions = [here()], options: Parameters<typeof open>[1] = {}) => {
  const h = open(sessions, { cols: 120, ...options });
  h.card("alpha");
  h.screen();
  return h;
};
/** Drops a file on the terminal and waits for it to be read. */
const drop = async (h: ReturnType<typeof open>, path: string) => { h.hit(paste(path)); for (let i = 0; i < 3; i++) await h.tick(); h.screen(); };
const texts = (h: ReturnType<typeof open>) => h.sent.map((s) => (s.request as { text: string }).text);

test("Attach asks for a path in the box; Escape drops the question and Enter attaches", async () => {
  const h = start();
  h.type("see this");
  h.click("Attach");
  assert.match(h.screen(), /Path of the file to attach:/);
  h.hit(KEY.esc);
  assert.doesNotMatch(h.screen(), /Path of the file/);
  assert.match(h.screen(), /❯ see this/);
  h.click("Attach");
  h.type(notes);
  h.hit(KEY.enter);
  for (let i = 0; i < 3; i++) await h.tick();
  assert.match(h.screen(), row);
  assert.match(h.screen(), /❯ see this/);
  assert.equal(h.sent.length, 0);
});

test("a dropped file is a row, and alone it is sent as GPUI's block", async () => {
  const h = start();
  await drop(h, notes);
  assert.match(h.screen(), row);
  h.hit(KEY.enter);
  assert.deepEqual(texts(h), ["Attached files:\n- notes.txt"]);
  assert.doesNotMatch(h.screen(), row);
});

test("text and a file go together, and Remove takes the file away", async () => {
  const h = start();
  h.type("read it");
  await drop(h, notes);
  h.click("Remove");
  assert.doesNotMatch(h.screen(), /notes\.txt/);
  await drop(h, notes);
  h.hit(KEY.enter);
  assert.deepEqual(texts(h), ["read it\n\nAttached files:\n- notes.txt"]);
});

test("files don't go to another machine, and nothing is lost", async () => {
  const h = start([here("alpha", { machine: "laptop" })]);
  await drop(h, notes);
  h.type("read it");
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen().replace(/\s+/g, " "), /Files can't go to another machine yet\. Remove them to send your message, which is still here\./);
  assert.match(h.screen(), row);
});

test("an answer is only text", async () => {
  const h = start([{ ...asking("alpha"), project: { cwd: dir, branch: null, dirty: null } }]);
  h.type("yes");
  await drop(h, notes);
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen().replace(/\s+/g, " "), /An answer is only text\. Remove the images and files, or send them as a message\./);
});

test("a folder is refused in GPUI's words", async () => {
  const h = start();
  await drop(h, join(dir, "src"));
  assert.match(h.screen(), /src is a folder; attach files instead\./);
});

test("a message that came back keeps its file, shown in its row", async () => {
  const h = start([here(), here("beta")]);
  await drop(h, notes);
  h.hit(KEY.enter);
  h.hit(KEY.esc);
  h.type("other");
  await h.settle({ status: "rejected", code: "busy", message: "Busy" });
  assert.match(h.screen(), /notes\.txt +Put it back/);
  h.click("Put it back");
  assert.match(h.screen(), row);
});

test("a new session gets the file with its first message", async () => {
  const h = open([here()], { cols: 120 });
  await drop(h, notes);
  h.hit(KEY.enter);
  assert.deepEqual(h.started.map((s) => s.text), [`Attached files:\n- ${notes}`]);
});
