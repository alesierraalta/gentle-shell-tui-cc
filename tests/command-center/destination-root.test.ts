import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { attachStore, formatNewBound } from "../../src/command-center/launches.ts";
import { carriedOver, newDrafts } from "../../src/command-center/view.ts";
import { DRAFTS_SCHEMA, draftsDir } from "../../src/drafts/store.ts";
import { KEY, open } from "./harness.ts";

const cleanDir = (prefix: string) => mkdtempSync(join(process.env.TMPDIR || tmpdir(), prefix));

// Local folder picker uses local cwd, not remote drafts.folder, when drafts.machine is set
test("local folder picker uses local cwd, not remote drafts.folder, when drafts.machine is set", () => {
  const dir = cleanDir("r2-picker-");
  try {
    const localCwd = join(dir, "local-cwd");
    const remoteTwin = join(dir, "remote-twin");
    mkdirSync(join(localCwd, "local-sub"), { recursive: true });
    mkdirSync(join(remoteTwin, "remote-only-sub"), { recursive: true });

    const drafts = newDrafts();
    drafts.to = null;
    drafts.destination = { machine: "laptop", folder: remoteTwin };

    const ui = open([], { drafts, cwd: localCwd, cols: 100, rows: 30 });
    ui.click("+ New session");
    ui.screen();
    // Move past local-cwd and remote-place to "Another folder or machine…".
    ui.hit(KEY.down);
    ui.hit(KEY.enter);
    ui.screen();
    ui.type("local-sub");
    ui.hit(KEY.enter);

    assert.equal(drafts.destination?.machine ?? null, null, `Expected local machine (null), got ${drafts.destination?.machine}`);
    assert.equal(drafts.destination?.folder, join(localCwd, "local-sub"), `Expected local cwd child, got ${drafts.destination?.folder}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Local file attach resolves relative path against local cwd, not remote drafts.folder
test("relative file attach resolves against local cwd, not remote drafts.folder", async () => {
  const dir = cleanDir("r2-attach-");
  try {
    const localCwd = join(dir, "local-cwd");
    const remoteTwin = join(dir, "remote-twin");
    mkdirSync(localCwd, { recursive: true });
    mkdirSync(remoteTwin, { recursive: true });
    writeFileSync(join(localCwd, "note.txt"), "local content");
    writeFileSync(join(remoteTwin, "note.txt"), "remote twin content");

    const drafts = newDrafts();
    drafts.to = null;
    drafts.destination = { machine: "laptop", folder: remoteTwin };

    const ui = open([], { drafts, cwd: localCwd, cols: 100, rows: 30 });
    ui.screen();
    ui.click("Attach");
    ui.screen();
    ui.type("note.txt");
    ui.hit(KEY.enter);
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(drafts.field.files.length, 1, "Expected note.txt to be attached");
    assert.equal(drafts.field.files[0]?.path, join(localCwd, "note.txt"), `Expected local path, got ${drafts.field.files[0]?.path}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// keep() called during putBack preserves drafts.machine on kept remote new-session draft
test("keep() via putBack preserves remote machine and label on displaced remote new-session draft", () => {
  const drafts = newDrafts();
  drafts.to = null;
  drafts.destination = { machine: "laptop", folder: "/remote/app" };
  drafts.field.setText("for laptop");
  drafts.bound = { to: null, as: formatNewBound("/remote/app", "laptop"), held: false };
  drafts.composers.set("other", {
    kind: "new",
    sessionId: "",
    name: "a new session in local",
    bound: { to: null, as: formatNewBound("/local/one", null), held: true },
    input: { getValue: () => "for local" },
    sending: false,
    returned: true,
  });

  const ui = open([], { drafts, cwd: "/local/one", cols: 100, rows: 30 });
  ui.screen();
  ui.click("Put it back");
  const out = ui.screen();
  assert.match(out, /on laptop in app/, `Displaced remote draft lost machine name in kept list:\n${out}`);
});

// restore() else-if branch preserves target.machine and target.folder when field is non-empty
test("attachStore preserves remote machine and folder when restoring a remote box while field is non-empty", () => {
  const dir = cleanDir("r2-restore-");
  try {
    const storeDir = draftsDir(dir);
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(storeDir, "999999.11111111-1111-4111-8111-111111111111.json"),
      JSON.stringify({
        schema: DRAFTS_SCHEMA,
        box: { text: "for laptop", to: null, bound: { to: null, as: formatNewBound("/remote/app", "laptop") } },
        messages: [],
      }),
      { mode: 0o600 },
    );

    const drafts = newDrafts();
    drafts.field.setText("already typing");
    attachStore(drafts, dir, "pc");

    const restored = [...drafts.composers.values()];
    assert.equal(restored.length, 1);
    assert.equal(restored[0]!.machine, "laptop", `Expected machine 'laptop', got ${restored[0]!.machine}`);
    assert.match(restored[0]!.name ?? "", /laptop/, `Expected name to include 'laptop', got '${restored[0]!.name}'`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// bringBack does not use local realPathOf on remote folder paths
test("bringBack does not equate two distinct remote paths via a local symlink", async () => {
  const dir = cleanDir("r2-bringback-");
  try {
    const realA = join(dir, "dir-a");
    const linkB = join(dir, "dir-b");
    mkdirSync(realA, { recursive: true });
    symlinkSync(realA, linkB);

    const drafts = newDrafts();
    drafts.to = null;
    drafts.destination = { machine: "laptop", folder: realA };
    drafts.field.setText("msg for dir-a");
    drafts.bound = { to: null, as: formatNewBound(realA, "laptop"), held: true };

    const ui = open([], {
      drafts,
      cwd: realA,
      cols: 100,
      rows: 30,
      machines: [{ name: "laptop", local: false, status: "online", since: null, reason: null, startSession: true }],
      startRemoteSession: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return { ok: false, unknown: false, code: "refused", message: "nope" };
      },
    });
    ui.hit(KEY.enter);
    // Switch destination to linkB (on laptop, linkB is NOT a symlink to realA)
    drafts.destination = { machine: "laptop", folder: linkB };
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(drafts.field.getValue(), "", `Message for remote ${realA} was silently placed back into draft for ${linkB}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// carriedOver() preserves legacy 3a5f004 remote shape and 5a9b945 local shape
test("carriedOver preserves 3a5f004 remote shape (with bound, bound null, empty box) and 5a9b945 local shape", () => {
  const input = (value: string) => ({ getValue: () => value });

  // 1. 3a5f004 shape with text and remote bound
  const withBound = carriedOver({
    folder: "/remote/x",
    machine: "laptop",
    bound: { to: null, as: formatNewBound("/remote/x", "laptop") },
    field: input("hi laptop"),
  } as never, "pc");
  assert.deepEqual(withBound.destination, { machine: "laptop", folder: "/remote/x" });
  assert.equal(withBound.bound?.as, formatNewBound("/remote/x", "laptop"));
  const ui1 = open([], { drafts: withBound, cwd: "/local/cwd", cols: 80, rows: 24, machines: [] });
  ui1.hit(KEY.enter);
  assert.equal(ui1.started.length, 0, "Must not start a session locally for a 3a5f004 remote draft");

  // 2. 3a5f004 shape with text and bound: null
  const withNullBound = carriedOver({
    folder: "/remote/x",
    machine: "laptop",
    bound: null,
    field: input("hi laptop"),
  } as never, "pc");
  assert.deepEqual(withNullBound.destination, { machine: "laptop", folder: "/remote/x" });
  assert.equal(withNullBound.bound?.as, formatNewBound("/remote/x", "laptop"));

  // 3. 3a5f004 shape with empty box
  const emptyBox = carriedOver({
    folder: "/remote/x",
    machine: "laptop",
    bound: null,
    field: input(""),
  } as never, "pc");
  assert.deepEqual(emptyBox.destination, { machine: "laptop", folder: "/remote/x" });

  // 4. 5a9b945 shape with only a local folder
  const localOnly = carriedOver({
    folder: "/work/other",
    bound: { to: null, as: "new" },
    field: input("fix it"),
  } as never, "pc");
  assert.deepEqual(localOnly.destination, { machine: null, folder: "/work/other" });
  assert.equal(localOnly.bound?.as, "new /work/other");
});
