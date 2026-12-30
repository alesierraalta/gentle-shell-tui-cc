import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { attachedFile, droppedPaths } from "../../src/attach/files.ts";

const dir = mkdtempSync(join(tmpdir(), "pcc-files-"));
process.env.HOME = dir;
const make = (name: string, body = "12345") => { const path = join(dir, name); writeFileSync(path, body); return path; };
const paths = (text: string) => droppedPaths(text)?.map((f) => f.path) ?? null;

const plain = make("plain.txt");
const spaced = make("My File (1).txt");
const quoted = make("it's here.txt");
const accented = make("año 100%.txt");

test("finds a plain absolute path, with the text that names it", () => {
  assert.deepEqual(droppedPaths(`${plain} `), [{ path: plain, raw: plain }]);
});

test("finds quoted paths, with a quote inside them, and escaped spaces", () => {
  assert.deepEqual(paths(`'${spaced}' '${quoted.replaceAll("'", "'\\''")}' `), [spaced, quoted]);
  assert.deepEqual(paths(`"${spaced}" ${plain}`), [spaced, plain]);
  assert.deepEqual(paths(spaced.replace(/[ ()]/g, "\\$&")), [spaced]);
});

test("takes a whole pasted line for one file when it is one, spaces and all", () => {
  assert.deepEqual(paths(spaced), [spaced]);
});

test("finds file:// addresses, decoded", () => {
  const address = pathToFileURL(accented).href;
  assert.deepEqual(paths(`${address}\n'${address.replace("file://", "file://localhost")}'`), [accented, accented]);
  assert.equal(paths("file://otherhost/etc/hosts"), null);
  assert.equal(paths("file:///bad%zz"), null);
});

test("expands ~/", () => {
  assert.deepEqual(paths("~/plain.txt '~/My File (1).txt'"), [plain, spaced]);
});

test("a paste that holds anything besides paths is text", () => {
  for (const text of [`see ${plain}`, "/reload", "./x", "src/a.ts", "~user/a", "https://a.com/b/c", "//comment", "/", ""]) assert.equal(droppedPaths(text), null, text);
});

test("a root-level path counts when it was quoted", () => {
  assert.deepEqual(paths("'/tmp'"), ["/tmp"]);
});

test("refuses to attach a path with a line break, and names it clean", () => {
  const got = attachedFile(make("a\u001b[31m‮gnp.exe\nb"));
  assert.deepEqual(got, { ok: false, words: "agnp.exe b has a line break in its path; rename it to attach it." });
});

test("copes with a huge or broken paste", () => {
  for (const text of ["'/".repeat(100_000), `"/${"\\".repeat(100_001)}`, "/a\u0000b/c"]) assert.doesNotThrow(() => droppedPaths(text));
});
