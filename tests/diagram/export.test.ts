import assert from "node:assert/strict";
import { existsSync, mkdirSync, linkSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KEY, open, SPEC } from "./harness.ts";

/** Menu positions, top to bottom. */
const MENU = { copyMermaid: 0, copyText: 1, copyJson: 2, saveMermaid: 3, saveText: 4, saveJson: 5, docs: 6 };
const choose = (ui: ReturnType<typeof open>, entry: keyof typeof MENU) => ui.press("E", ...Array(MENU[entry]).fill(KEY.down), KEY.enter);
const project = () => realpathSync(mkdtempSync(join(tmpdir(), "diagram-export-")));
const type = (ui: ReturnType<typeof open>, text: string) => ui.press("e", ..."\u007f".repeat(80), ...text, KEY.enter);

const copying = () => {
  const copied: string[] = [];
  return { copied, copy: async (text: string) => void copied.push(text) };
};

test("the export menu copies Mermaid, the drawn text and JSON", async () => {
  const { copied, copy } = copying();
  const ui = open(SPEC, { copy });
  for (const entry of ["copyMermaid", "copyText", "copyJson"] as const) choose(ui, entry);
  await new Promise((resolve) => setImmediate(resolve));
  const [mermaid, drawn, json] = copied as [string, string, string];
  assert.match(mermaid, /^---\ntitle: "Architecture"\n---\nflowchart LR\n/);
  assert.match(mermaid, /n_web\(\["Web"\]\)/);
  assert.match(mermaid, /n_db\[\("DB"\)\]/);
  assert.match(mermaid, /n_api -->\|"reads"\| n_db/);
  assert.match(drawn, /Web[\s\S]*reads/);
  assert.doesNotMatch(drawn, /[╔○●]/);
  assert.deepEqual(JSON.parse(json), ui.spec);
  assert.match(ui.screen(), /Copied as JSON/);
});

test("a hostile label cannot leave its Mermaid string", async () => {
  const { copied, copy } = copying();
  const hostile = 'a"]; click n_a "javascript:x" %%{init: {}}%% <img> `md` |x| #35;';
  const ui = open({ nodes: [{ id: "a", label: hostile, tech: hostile, ref: { path: "%%{init: {}}%%.ts" } }, { id: "b", label: "B", group: "g" }], groups: [{ id: "g", label: hostile }], edges: [{ from: "a", to: "b", label: hostile }] }, { copy });
  choose(ui, "copyMermaid");
  await new Promise((resolve) => setImmediate(resolve));
  const text = copied[0]!;
  assert.doesNotMatch(text, /%%\{/);
  assert.doesNotMatch(text, /<img|`|javascript:x"/);
  for (const line of text.split("\n").filter((l) => /^\s*(n_|subgraph)/.test(l))) assert.equal(line.split('"').length, 3, line);
});

test("saving shows the exact path first and writes only when confirmed, in docs/ when there is one", () => {
  const root = project();
  mkdirSync(join(root, "docs"));
  const ui = open(SPEC, { root });
  const file = join(root, "docs", "architecture.mmd");
  choose(ui, "saveMermaid");
  assert.ok(ui.screen().replaceAll("\n", "").includes(file), ui.screen());
  assert.equal(existsSync(file), false);
  ui.press(KEY.esc);
  assert.equal(existsSync(file), false);
  choose(ui, "saveMermaid");
  ui.screen();
  ui.press(KEY.enter);
  assert.match(readFileSync(file, "utf8"), /flowchart LR/);
  assert.match(ui.screen(), /Saved /);
});

test("an existing file is overwritten only after y", () => {
  const root = project();
  const file = join(root, "architecture.json");
  writeFileSync(file, "mine");
  const ui = open(SPEC, { root });
  choose(ui, "saveJson");
  assert.match(ui.screen(), /already exists/);
  ui.press(KEY.enter);
  assert.equal(readFileSync(file, "utf8"), "mine");
  ui.press("y");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), ui.spec);
});

test("saving never leaves the project folder, by path or by symlink", () => {
  const root = project();
  const outside = project();
  writeFileSync(join(outside, "victim.txt"), "keep");
  symlinkSync(outside, join(root, "link"));
  symlinkSync(join(outside, "victim.txt"), join(root, "file.txt"));
  symlinkSync(join(outside, "new.txt"), join(root, "dangling.txt"));
  const ui = open(SPEC, { root });
  for (const path of ["../x.txt", join(outside, "x.txt"), "link/victim.txt", "link/new.txt", "file.txt", "dangling.txt", "."]) {
    choose(ui, "saveText");
    type(ui, path);
    assert.match(ui.screen(), /Cannot save there/, path);
    ui.press(KEY.enter, "y", KEY.esc);
  }
  assert.equal(readFileSync(join(outside, "victim.txt"), "utf8"), "keep");
  for (const path of [join(outside, "x.txt"), join(outside, "new.txt"), join(root, "..", "x.txt")]) assert.equal(existsSync(path), false, path);
});

test("a path typed by the user is saved there", () => {
  const root = project();
  const ui = open(SPEC, { root });
  choose(ui, "saveText");
  type(ui, "drawing.txt");
  ui.screen();
  ui.press(KEY.enter);
  assert.match(readFileSync(join(root, "drawing.txt"), "utf8"), /reads/);
});

test("ask agent to add to docs leaves the request in Pi's input, unsent", () => {
  const sent: unknown[] = [];
  const ui = open(SPEC, { send: (s) => (sent.push(s), { ok: false, error: "no" }) });
  choose(ui, "docs");
  assert.match(ui.closed[0]!, /^Add the diagram “Architecture” \(arch\) to the project's documentation, as Mermaid.*docs\/[\s\S]*```mermaid\n[\s\S]*flowchart LR[\s\S]*```\n$/);
  assert.equal(sent.length, 0);
});

test("the menu and the save confirmation work by mouse", () => {
  const root = project();
  const ui = open(SPEC, { root });
  ui.click("[export]");
  ui.click("Save to file: Mermaid");
  ui.click("[write]");
  assert.ok(existsSync(join(root, "architecture.mmd")));
});

test("nothing is written while the whole path and the warning are not on screen", () => {
  const root = join(project(), "a-project-with-a-rather-long-folder-name".repeat(2));
  mkdirSync(root);
  const file = join(root, "architecture.json");
  writeFileSync(file, "mine");
  const size = { width: 120, height: 30 };
  const ui = open(SPEC, { root }, size);
  choose(ui, "saveJson");
  ui.screen();
  Object.assign(size, { width: 24, height: 7 });
  assert.match(ui.screen(), /too small/);
  assert.doesNotMatch(ui.screen(), /\[overwrite\]|\[write\]/);
  ui.press("y", KEY.enter);
  ui.mouse("press", { x: 0, y: 6 });
  ui.mouse("click", { x: 0, y: 6 });
  assert.equal(readFileSync(file, "utf8"), "mine");
  // The first button is now [change path]: enter comes back to the confirmation.
  ui.press(KEY.enter);

  Object.assign(size, { width: 40, height: 30 });
  assert.ok(ui.screen().replaceAll("\n", "").includes(file), ui.screen());
  assert.match(ui.screen().replaceAll("\n", " "), /It already exists: y overwrites it\./);
  ui.press("y");
  assert.notEqual(readFileSync(file, "utf8"), "mine");
});

test("a new file is not written either on a screen too small to show its path", () => {
  const root = project();
  const ui = open(SPEC, { root }, { width: 24, height: 4 });
  choose(ui, "saveMermaid");
  ui.screen();
  ui.press(KEY.enter);
  assert.equal(existsSync(join(root, "architecture.mmd")), false);
});

test("a file with another hard link is not overwritten", () => {
  const root = project();
  const victim = join(project(), "victim.txt");
  writeFileSync(victim, "keep");
  linkSync(victim, join(root, "architecture.txt"));
  const ui = open(SPEC, { root });
  choose(ui, "saveText");
  assert.match(ui.screen(), /Cannot save there: .*hard link/);
  ui.press("y");
  assert.equal(readFileSync(victim, "utf8"), "keep");
});

test("a typed path with bidi or zero-width characters is refused", () => {
  const root = project();
  const ui = open(SPEC, { root });
  for (const hidden of ["\u202e", "\u2066", "\u200b", "\ufeff"]) {
    choose(ui, "saveText");
    type(ui, `a${hidden}b.txt`);
    assert.match(ui.screen(), /Cannot save there: not a file name/, JSON.stringify(hidden));
    ui.press(KEY.esc);
    assert.equal(existsSync(join(root, `a${hidden}b.txt`)), false);
  }
});

test("a typed name with a joined emoji or a Persian word is an ordinary name", () => {
  const root = project();
  const ui = open(SPEC, { root });
  for (const name of ["👩‍💻.md", "می‌خواهم.md"]) {
    choose(ui, "saveText");
    type(ui, name);
    assert.doesNotMatch(ui.screen(), /not a file name/, name);
    ui.press(KEY.esc);
  }
  choose(ui, "saveText");
  type(ui, "a‍b.txt");
  assert.match(ui.screen(), /Cannot save there: not a file name/);
});
