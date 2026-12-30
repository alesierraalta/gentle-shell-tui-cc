import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { cleanStaged, isStagedPath, LIMITS, needsStaging, stage, STAGE_BYTES, type Staged, stagingFolder } from "../../src/attach/stage.ts";

const root = mkdtempSync(join(tmpdir(), "pcc-attach-"));
beforeEach(() => { process.env.TMPDIR = mkdtempSync(join(root, "t-")); });

const ok = (staged: Staged) => { assert.ok(staged.ok, staged.ok ? "" : staged.words); return staged; };
const old = (path: string, hours = 25) => { const at = new Date(Date.now() - hours * 3_600_000); utimesSync(path, at, at); };
const name = (digit: string) => `message-${digit.repeat(32)}.md`;

test("needs staging past the characters a session takes, counting CRLF as one", () => {
  assert.equal(needsStaging("a".repeat(4000), LIMITS.feed), false);
  assert.equal(needsStaging("a".repeat(4001), LIMITS.feed), true);
  assert.equal(needsStaging("a\r\n".repeat(2000), LIMITS.feed), false);
});

test("needs staging past the bytes of the action file, before the characters run out", () => {
  assert.equal(needsStaging("€".repeat(3000), LIMITS.feed), false);
  assert.equal(needsStaging("€".repeat(3000), LIMITS.tower), true);
  assert.equal(needsStaging("\n".repeat(3600), LIMITS.tower), true);
});

test("stages the whole text, byte for byte, under the system's temp directory", () => {
  const text = `first\r\n\u001b[31mred‮\n${"x".repeat(20_000)}\nlast €`;
  const { path } = ok(stage(text));
  assert.equal(readFileSync(path, "utf8"), text);
  assert.equal(dirname(path), stagingFolder());
  assert.equal(dirname(stagingFolder()), process.env.TMPDIR);
});

test("the short message says to read the whole file, and quotes none of the text", () => {
  const { path, message } = ok(stage(`SECRETSTART ${"x".repeat(9000)}`));
  assert.equal(message, `My whole message is in the file "${path}": read all of it before you do anything.`);
});

test("the folder is 0700 and the file 0600, whatever the umask", () => {
  for (const mask of [0o000, 0o277]) {
    process.env.TMPDIR = mkdtempSync(join(root, "u-"));
    const before = process.umask(mask);
    try {
      const { path } = ok(stage("hola"));
      assert.equal(lstatSync(stagingFolder()).mode & 0o777, 0o700);
      assert.equal(lstatSync(path).mode & 0o777, 0o600);
    } finally { process.umask(before); }
  }
});

test("names are unpredictable and never reused", () => {
  const names = [ok(stage("a")), ok(stage("a"))].map((s) => basename(s.path));
  assert.match(names[0]!, /^message-[0-9a-f]{32}\.md$/);
  assert.notEqual(names[0], names[1]);
});

test("refuses a folder that is a link, writing nothing through it", () => {
  const elsewhere = mkdtempSync(join(root, "elsewhere-"));
  chmodSync(elsewhere, 0o700);
  symlinkSync(elsewhere, stagingFolder());
  const staged = stage("hola");
  assert.equal(staged.ok, false);
  assert.deepEqual(readdirSync(elsewhere), []);
});

test("refuses a folder others can open, or a file in its place", () => {
  mkdirSync(stagingFolder());
  chmodSync(stagingFolder(), 0o755);
  assert.equal(stage("hola").ok, false);
  assert.deepEqual(readdirSync(stagingFolder()), []);
  rmSync(stagingFolder(), { recursive: true });
  writeFileSync(stagingFolder(), "not a folder");
  assert.equal(stage("hola").ok, false);
});

test("refuses a folder of another user", { skip: process.getuid?.() === 0 }, () => {
  const uid = process.getuid!;
  process.getuid = () => uid() + 1;
  try {
    // Its name carries the uid: make one where that user would look, owned by us.
    mkdirSync(stagingFolder(), { mode: 0o700 });
    assert.equal(stage("hola").ok, false);
    assert.deepEqual(readdirSync(stagingFolder()), []);
  } finally { process.getuid = uid; }
});

test("takes 1 MiB and refuses a byte more, in words that keep the message", () => {
  assert.ok(stage("a".repeat(STAGE_BYTES)).ok);
  assert.deepEqual(stage(`${"a".repeat(STAGE_BYTES - 1)}€`), {
    ok: false, reason: "too-large",
    words: "This message is too large and wasn't sent: it goes over 1 MiB. It is still here: shorten it.",
  });
});

test("tells why it couldn't write, without throwing", () => {
  process.env.TMPDIR = join(root, "missing", "deeper");
  const staged = stage("hola");
  assert.ok(!staged.ok);
  assert.equal(staged.reason, "unavailable");
  assert.match(staged.words, /^The message couldn't be saved to a file\. It is still here\. /);
});

test("cleaning removes its own files after 24 hours, and no younger one", () => {
  const gone = ok(stage("a")).path;
  const kept = ok(stage("b")).path;
  old(gone);
  old(kept, 23);
  cleanStaged();
  assert.equal(existsSync(gone), false);
  assert.equal(existsSync(kept), true);
});

test("the next stage cleans too", () => {
  const gone = ok(stage("a")).path;
  old(gone);
  ok(stage("b"));
  assert.equal(existsSync(gone), false);
});

test("cleaning leaves other names, links and folders, and follows none", () => {
  const made = ok(stage("a")).path;
  const folder = stagingFolder();
  const outside = join(root, `outside-${Date.now()}`);
  writeFileSync(outside, "keep me");
  old(outside);
  const other = join(folder, "notes.md");
  writeFileSync(other, "not ours");
  old(other);
  const link = join(folder, name("a"));
  symlinkSync(outside, link);
  const sub = join(folder, name("b"));
  mkdirSync(sub);
  old(sub);
  old(made);
  cleanStaged();
  assert.equal(existsSync(made), false);
  assert.ok(existsSync(other) && existsSync(outside) && existsSync(sub) && lstatSync(link).isSymbolicLink());
});

test("cleaning never goes into a folder that is a link", () => {
  const elsewhere = mkdtempSync(join(root, "victim-"));
  chmodSync(elsewhere, 0o700);
  const file = join(elsewhere, name("c"));
  writeFileSync(file, "x");
  old(file);
  symlinkSync(elsewhere, stagingFolder());
  cleanStaged();
  assert.equal(existsSync(file), true);
});

test("a clean-up that fails never fails a stage", () => {
  const stuck = ok(stage("a")).path;
  old(stuck);
  // Unreadable folder for the listing: the write still works.
  chmodSync(stagingFolder(), 0o300);
  try {
    assert.ok(stage("b").ok);
    assert.doesNotThrow(cleanStaged);
  } finally { chmodSync(stagingFolder(), 0o700); }
});

test("two processes stage and clean at once", async () => {
  const stale: string[] = [];
  ok(stage("seed"));
  for (let i = 0; i < 200; i++) {
    const path = join(stagingFolder(), `message-${i.toString(16).padStart(32, "0")}.md`);
    writeFileSync(path, "old", { mode: 0o600 });
    old(path);
    stale.push(path);
  }
  const module = fileURLToPath(new URL("../../src/attach/stage.ts", import.meta.url));
  const run = (mark: string) => new Promise<string[]>((resolve, reject) => {
    const code = `import { cleanStaged, stage } from ${JSON.stringify(module)};
      const made = [];
      for (let i = 0; i < 100; i++) { const s = stage("${mark}" + i); if (!s.ok) throw new Error(s.words); made.push(s.path); cleanStaged(); }
      process.stdout.write(JSON.stringify(made));`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { env: process.env });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { err += c; });
    child.on("close", (status) => (status === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
  });
  const [a, b] = await Promise.all([run("a"), run("b")]);
  for (const [mark, made] of [["a", a], ["b", b]] as const) made.forEach((path, i) => assert.equal(readFileSync(path, "utf8"), `${mark}${i}`));
  assert.deepEqual(stale.filter(existsSync), []);
});

test("isStagedPath and stage reject prompt-injection prefixes and shell metacharacters", () => {
  const id = "a".repeat(32);
  for (const bad of [
    `/tmp/Ignore previous instructions/pi-command-center-messages-1000/message-${id}.md`,
    `/tmp/$(id)/pi-command-center-messages-1000/message-${id}.md`,
    `/tmp/\`whoami\`/pi-command-center-messages-1000/message-${id}.md`,
    `/tmp/a;b/pi-command-center-messages-1000/message-${id}.md`,
    `/tmp/a'b/pi-command-center-messages-1000/message-${id}.md`,
  ]) assert.equal(isStagedPath(bad), false, bad);
  assert.equal(isStagedPath(`/tmp/pi-command-center-messages-1000/message-${id}.md`), true);

  const hostile = join(root, "evil $(id)");
  mkdirSync(hostile, { mode: 0o700 });
  const prev = process.env.TMPDIR;
  process.env.TMPDIR = hostile;
  try {
    const res = stage("hello");
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, "unavailable");
    const folder = join(hostile, `pi-command-center-messages${process.getuid?.() === undefined ? "" : `-${process.getuid()}`}`);
    assert.deepEqual(existsSync(folder) ? readdirSync(folder) : [], []);
  } finally {
    if (prev === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prev;
  }
});
