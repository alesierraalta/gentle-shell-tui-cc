// T51, the check on a real screen: what was found there, each through the drawn screen.
import assert from "node:assert/strict";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createFirstPromptTitles } from "../../src/command-center/titles.ts";
import { newDrafts } from "../../src/command-center/view.ts";
import { saveMinimal } from "../../src/remote/config.ts";
import { asking, KEY, open, session } from "./harness.ts";

type UI = ReturnType<typeof open>;
type Options = Parameters<typeof open>[1];

const clock = (t: TestContext) => { t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 }); return (ms = 1000) => t.mock.timers.tick(ms); };
const temp = (t: TestContext) => { const dir = mkdtempSync(join(tmpdir(), "t51f-")); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const file = (t: TestContext, content = "twelve bytes") => { const dir = temp(t); const path = join(dir, "notes.txt"); writeFileSync(path, content); return { dir, path }; };
const settle = async (ui: UI) => { for (let i = 0; i < 3; i++) await ui.tick(); ui.screen(); };
const attach = async (ui: UI, path: string) => {
  ui.screen();
  ui.click("Attach");
  ui.screen();
  ui.type(path);
  ui.hit(KEY.enter);
  await settle(ui);
};
const texts = (ui: UI) => ui.sent.map((s) => (s.request as { text: string }).text);

// 1. A file can be sent alone whatever the box held before.

for (const [cols, rows] of [[160, 45], [80, 24]] as const) {
  for (const live of [true, false]) {
    for (const before of ["a Backspace", "an earlier send", "reopening"] as const) {
      test(`a file alone is sent after ${before}, to ${live ? "a session" : "a new session"}, at ${cols}x${rows}`, async (t) => {
        const { dir, path } = file(t);
        const tick = clock(t);
        const drafts = newDrafts();
        const options: Options = { cols, rows, drafts, cwd: dir };
        const fleet = () => [session("alpha", { project: { cwd: dir, branch: null, dirty: null } })];
        const choose = (ui: UI) => { ui.screen(); if (live) ui.card("alpha"); ui.screen(); };
        let ui = open(fleet(), options);
        choose(ui);
        ui.type("x");
        if (before === "an earlier send") {
          ui.hit(KEY.enter);
          if (live) await ui.settle({ status: "accepted", data: {} }); else await ui.finishStart({ ok: false, unknown: false, why: "no" });
          await settle(ui);
          while (!/❯ (Write to|New session in)/.test(ui.screen())) ui.hit("\x7f");
        } else ui.hit("\x7f");
        if (before === "reopening") { ui.center.dispose(); ui = open(fleet(), options); choose(ui); }
        const already = [ui.sent.length, ui.started.length];
        tick();
        await attach(ui, path);
        tick();
        ui.hit(KEY.enter);
        assert.doesNotMatch(ui.screen(), /Scroll to read the whole text/);
        if (live) assert.deepEqual(texts(ui).slice(already[0]), ["Attached files:\n- notes.txt"]);
        else assert.deepEqual(ui.started.slice(already[1]).map((s) => s.text), ["Attached files:\n- notes.txt"]);
      });
    }
  }
}

test("a lone file deleted after it was attached gives its own refusal", async (t) => {
  const { dir, path } = file(t);
  const ui = open([session("alpha")], { cwd: dir });
  ui.screen();
  ui.card("alpha");
  ui.screen();
  ui.type("x");
  ui.hit("\x7f");
  await attach(ui, path);
  rmSync(path);
  ui.hit(KEY.enter);
  assert.match(ui.screen(), /Could not read notes\.txt/);
  assert.equal(ui.sent.length, 0);
});

// 2. Enter and a click on an answer never scroll, and never count as reading.

const steps = Array.from({ length: 60 }, (_, i) => `step${i}x`);
const permission = () => asking("alpha", {
  toolCallId: "dialog-1", question: "Allow bash?", custom: false, remoteKind: "tool_permission", digest: "sha256:p", allowedOptions: [0, 1],
  actionText: steps.map((s) => `echo ${s}`).join("\n"),
  options: [{ label: "Allow once", description: null }, { label: "Deny", description: null }],
});
/** The rows of the panel: under the line that follows the box, down to the map. */
const panel = (ui: UI) => {
  const rows = ui.screen().split("\n");
  return rows.slice(rows.findIndex((line) => line.includes("+ New session")) + 1, rows.findIndex((line) => line.startsWith("┄"))).join("\n");
};
const unseen = (frames: string) => steps.filter((s) => !frames.includes(s));

/** By the keyboard alone: the first question of the list, then its first answer. */
function permissionAt(cols: number, rows: number) {
  const ui = open([permission()], { cols, rows });
  ui.screen();
  ui.hit("1", "1");
  return ui;
}

test("Enter on a permission longer than the window never scrolls it nor approves it", (t) => {
  const tick = clock(t);
  const ui = permissionAt(80, 24);
  tick();
  const before = panel(ui);
  for (let i = 0; i < 40; i++) { ui.hit(KEY.enter); tick(); }
  assert.equal(ui.sent.length, 0);
  assert.equal(panel(ui), before);
  assert.match(ui.screen(), /Scroll to read the whole question/);
});

test("a click on a permission's answer does not scroll it", (t) => {
  const tick = clock(t);
  const ui = open([permission()], { cols: 80, rows: 24 });
  ui.screen();
  ui.hit("1");
  ui.wheel(5, 15, 1000);
  tick();
  const before = panel(ui);
  ui.click("Allow once");
  assert.equal(panel(ui), before);
  assert.equal(ui.sent.length, 0);
  assert.match(ui.screen(), /Scroll to read the whole question/);
});

test("the page keys alone read a long permission at 80x24, and the wait still follows its last lines", (t) => {
  const tick = clock(t);
  const ui = permissionAt(80, 24);
  let frames = ui.screen();
  tick();
  for (let i = 0; i < 40; i++) ui.hit(KEY.pageUp);
  frames += ui.screen();
  for (let i = 0; i < 40 && unseen(frames).length; i++) { ui.hit(KEY.pageDown); frames += ui.screen(); }
  assert.deepEqual(unseen(frames), []);
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 0, "the last lines have only just appeared");
  tick();
  // The answer with the keyboard may be off screen: back to it by the page keys, never by Enter.
  for (let i = 0; i < 10 && !ui.screen().includes("Allow once"); i++) ui.hit(KEY.pageDown);
  tick();
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 1);
});

test("Enter does not scroll back to a permission's answer that was paged away from", (t) => {
  const tick = clock(t);
  const ui = permissionAt(80, 24);
  for (let i = 0; i < 40; i++) ui.hit(KEY.pageDown);
  for (let i = 0; i < 40; i++) ui.hit(KEY.pageUp);
  assert.doesNotMatch(ui.screen(), /Allow once/);
  tick();
  const before = panel(ui);
  for (let i = 0; i < 3; i++) { ui.hit(KEY.enter); tick(); }
  assert.equal(panel(ui), before);
  assert.equal(ui.sent.length, 0);
});

const words = Array.from({ length: 600 }, (_, i) => `w${i}`);
const long = () => asking("alpha", { question: `${words.join(" ")}?` });
const shownWords = (ui: UI) => ui.screen().match(/\bw\d+\b/g)?.join(" ");

test("Enter on a long question's answer never scrolls it nor sends", (t) => {
  const tick = clock(t);
  const ui = open([long()], { cols: 80, rows: 24 });
  ui.screen();
  ui.hit("1", "1");
  tick();
  const before = shownWords(ui);
  for (let i = 0; i < 40; i++) { ui.hit(KEY.enter); tick(); }
  assert.equal(shownWords(ui), before);
  assert.equal(ui.sent.length, 0);
});

test("a long question is read by the page keys with an answer written, and Enter then sends it", (t) => {
  const tick = clock(t);
  const ui = open([long()], { cols: 80, rows: 24 });
  ui.screen();
  ui.hit("1");
  ui.type("go ahead");
  tick();
  const before = shownWords(ui);
  for (let i = 0; i < 3; i++) { ui.hit(KEY.enter); tick(); }
  assert.equal(shownWords(ui), before);
  assert.equal(ui.sent.length, 0);
  let frames = ui.screen();
  for (let i = 0; i < 40 && words.some((w) => !new RegExp(`\\b${w}\\b`).test(frames)); i++) { ui.hit(KEY.pageDown); frames += ui.screen(); }
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 0, "the last lines have only just appeared");
  tick();
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 1);
});

test("a long typed answer over a long question still leaves the page keys to the question", (t) => {
  const tick = clock(t);
  const ui = open([long()], { cols: 80, rows: 24 });
  ui.screen();
  ui.hit("1");
  ui.type("because of the reasons ".repeat(40));
  let frames = ui.screen();
  const unread = () => words.filter((w) => !new RegExp(`\\b${w}\\b`).test(frames));
  for (let i = 0; i < 60 && unread().length; i++) { ui.hit(KEY.pageDown); frames += ui.screen(); }
  assert.deepEqual(unread(), []);
  tick();
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 1);
});

// 3. A file that changed after it was attached is not sent unnoticed.

const changes = {
  "another size": (path: string) => writeFileSync(path, "now it is longer than that"),
  "another modification time": (path: string) => utimesSync(path, new Date(2_000_000_000_000), new Date(2_000_000_000_000)),
  "a path leading to another file": (path: string, dir: string) => { rmSync(path); symlinkSync(join(dir, "other.txt"), path); },
};
const size = (change: string) => (change === "another modification time" ? "12 B" : "26 B");

for (const [change, apply] of Object.entries(changes)) {
  for (const live of [true, false]) {
    test(`a file with ${change} is not sent to ${live ? "a session" : "a new session"} until its row has said so`, async (t) => {
      const { dir, path } = file(t);
      writeFileSync(join(dir, "other.txt"), "now it is longer than that");
      utimesSync(path, new Date(1_000_000_000_000), new Date(1_000_000_000_000));
      const tick = clock(t);
      const ui = open([session("alpha", { project: { cwd: dir, branch: null, dirty: null } })], { cwd: dir });
      ui.screen();
      if (live) ui.card("alpha");
      ui.screen();
      ui.type("look");
      await attach(ui, path);
      apply(path, dir);
      tick();
      const went = () => (live ? texts(ui) : ui.started.map((s) => s.text));
      ui.hit(KEY.enter, KEY.enter);
      assert.deepEqual(went(), []);
      assert.match(ui.screen(), /notes\.txt changed since you attached it/);
      assert.match(ui.screen(), new RegExp(`notes\\.txt · ${size(change)}`));
      assert.match(ui.screen(), /❯ look/);
      tick();
      ui.hit(KEY.enter);
      assert.deepEqual(went(), ["look\n\nAttached files:\n- notes.txt"]);
    });
  }
}

// 4. A session started with files only is titled by their names, as GPUI titles it.

test("a session whose first prompt was only files is titled by their names, and one with text by the text", (t) => {
  const dir = temp(t);
  const prompt = (name: string, content: string) => writeFileSync(join(dir, name), `${JSON.stringify({ type: "message", message: { role: "user", content } })}\n`);
  prompt("a", "Attached files:\n- report.pdf\n- /work/notes.txt");
  prompt("b", "Fix the build\n\nAttached files:\n- src/main.rs");
  const titled = createFirstPromptTitles((id) => join(dir, id));
  const ui = open(titled([session("a", { name: null }), session("b", { name: null })]), { cols: 160 });
  assert.match(ui.screen(), /report\.pdf, notes\.txt/);
  assert.match(ui.screen(), /Fix the build(?! …)/);
  assert.doesNotMatch(ui.screen(), /Attached files/);
});

// 5. A linked settings file stays linked.

for (const there of [true, false]) {
  test(`saving the Minimal view writes through a linked settings file ${there ? "keeping its permissions" : "that is not there yet"}`, (t) => {
    const dir = temp(t);
    const target = join(dir, "dotfile.json");
    const link = join(dir, "pi-command-center.json");
    if (there) { writeFileSync(target, `{"reachable":true}`); chmodSync(target, 0o664); }
    symlinkSync("dotfile.json", link);
    const ui = open([session("alpha")], { cols: 120, saveMinimal: (on) => saveMinimal(link, on) });
    ui.screen();
    ui.click("Minimal view");
    ui.screen();
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.deepEqual(JSON.parse(readFileSync(target, "utf8")), { ...(there ? { reachable: true } : {}), commandCenterMinimal: true });
    assert.equal(statSync(target).mode & 0o777, there ? 0o664 : 0o600);
  });
}
