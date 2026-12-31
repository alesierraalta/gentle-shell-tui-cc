// Unknown remote folder held draft (S3, S4, L20): choosing a place frees it, nothing else does.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { attachStore, keepDrafts } from "../../src/command-center/launches.ts";
import { carriedOver, newDrafts } from "../../src/command-center/view.ts";
import { KEY, open, session } from "./harness.ts";

const ONLINE_REMOTE = { name: "laptop", local: false, status: "online" as const, since: null, reason: null, startSession: true };
const SENTENCE = "This was written for a new session on laptop, and no folder is known for it. Choose a place before sending.";

const remoteFolders = async () => ({
  ok: true as const,
  repos: [{ path: "/home/me/api", name: "api", label: "api" }],
  incomplete: false,
  completions: ["/home/me/api/"],
  truncated: false,
});

function tempDir(): { root: string; cleanup: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-unknown-remote-")));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function unknownRemoteDraft(text = "hello laptop") {
  const d = newDrafts();
  d.field.setText(text);
  d.bound = { to: null, as: "new-on laptop", held: true };
  return d;
}

const settle = () => new Promise((r) => setImmediate(r));
const flat = (s: string) => s.replace(/\s+/g, " ");

test("1. choose a folder on laptop through the picker, Enter: starts once on laptop in that folder, nothing here", async () => {
  const remoteStarts: Array<{ machine: string; folder: string; text: string | null }> = [];
  const tmp = tempDir();
  try {
    const h = open([session("s1")], {
      cols: 100,
      rows: 24,
      cwd: tmp.root,
      drafts: unknownRemoteDraft(),
      machines: [ONLINE_REMOTE],
      remoteFolders,
      startRemoteSession: async (machine, folder, text) => {
        remoteStarts.push({ machine, folder, text });
        return { ok: true as const, tabId: "t1", paneId: "p1" };
      },
    });
    h.screen();
    h.press(KEY.enter);
    assert.ok(flat(h.screen()).includes(SENTENCE), "expected held sentence before choosing");
    assert.equal(h.started.length, 0);
    assert.equal(remoteStarts.length, 0);

    h.press("\x1bw");
    h.screen();
    h.click("New session on laptop, in a folder you choose");
    await settle();
    h.type("/home/me/api");
    h.press(KEY.enter);
    assert.equal(flat(h.screen()).includes(SENTENCE), false, "sentence should clear after choosing remote folder");

    await new Promise((r) => setTimeout(r, 650));
    h.press(KEY.enter);
    await settle();
    assert.equal(remoteStarts.length, 1, "should start once on laptop");
    assert.equal(remoteStarts[0]!.machine, "laptop");
    assert.equal(remoteStarts[0]!.folder, "/home/me/api");
    assert.equal(h.started.length, 0, "should start nothing locally");
  } finally {
    tmp.cleanup();
  }
});

test("2. choose a local folder in the menu, Enter: starts once here in that folder, nothing on laptop", async () => {
  const remoteStarts: string[] = [];
  const tmp = tempDir();
  try {
    const h = open([session("s1")], {
      cols: 100,
      rows: 24,
      cwd: tmp.root,
      drafts: unknownRemoteDraft("hello local"),
      machines: [ONLINE_REMOTE],
      remoteFolders,
      startRemoteSession: async (machine) => {
        remoteStarts.push(machine);
        return { ok: true as const, tabId: "t1", paneId: "p1" };
      },
    });
    h.screen();
    h.press(KEY.enter);
    assert.ok(flat(h.screen()).includes(SENTENCE));

    h.press("\x1bw");
    const menu = h.screen();
    assert.ok(menu.includes("New session in"));
    h.press(KEY.enter);
    assert.equal(flat(h.screen()).includes(SENTENCE), false, "sentence should clear after choosing local folder");

    await new Promise((r) => setTimeout(r, 650));
    h.press(KEY.enter);
    await settle();
    assert.equal(h.started.length, 1, "should start once locally");
    assert.equal(h.started[0]!.cwd, tmp.root);
    assert.equal(remoteStarts.length, 0, "should start nothing on laptop");
  } finally {
    tmp.cleanup();
  }
});

test("3. choose the row already marked as chosen: it frees the text too", async () => {
  const tmp = tempDir();
  try {
    const d = unknownRemoteDraft("hello chosen");
    const h = open([session("s1")], {
      cols: 100,
      rows: 24,
      cwd: tmp.root,
      drafts: d,
      machines: [ONLINE_REMOTE],
    });
    h.screen();
    h.press(KEY.enter);
    assert.ok(flat(h.screen()).includes(SENTENCE));

    // Open menu and select the first (already chosen) row.
    h.press("\x1bw");
    h.screen();
    h.press(KEY.enter);
    assert.equal(flat(h.screen()).includes(SENTENCE), false, "choosing the already-marked row must free the text");

    await new Promise((r) => setTimeout(r, 650));
    h.press(KEY.enter);
    await settle();
    assert.equal(h.started.length, 1);
  } finally {
    tmp.cleanup();
  }
});

test("4. Enter twice, /reload (carriedOver) and Enter, session -> Escape, and + New session -> Escape: nothing starts, sentence still there", async () => {
  const remoteStarts: string[] = [];
  const tmp = tempDir();
  try {
    const d = unknownRemoteDraft("stay held");
    const h = open([session("s1", { name: "alpha" })], {
      cols: 100,
      rows: 24,
      cwd: tmp.root,
      drafts: d,
      machines: [ONLINE_REMOTE],
      startRemoteSession: async () => { remoteStarts.push("remote"); return { ok: true as const, tabId: "t1", paneId: "p1" }; },
    });

    // Enter twice without choosing
    h.screen();
    h.press(KEY.enter);
    assert.ok(flat(h.screen()).includes(SENTENCE));
    await new Promise((r) => setTimeout(r, 650));
    h.press(KEY.enter);
    assert.ok(flat(h.screen()).includes(SENTENCE));

    // /reload (carriedOver) and Enter
    const carried = carriedOver(d, "pc");
    const h2 = open([session("s1", { name: "alpha" })], {
      cols: 100,
      rows: 24,
      cwd: tmp.root,
      drafts: carried,
      machines: [ONLINE_REMOTE],
      startRemoteSession: async () => { remoteStarts.push("remote"); return { ok: true as const, tabId: "t1", paneId: "p1" }; },
    });
    h2.screen();
    h2.press(KEY.enter);
    assert.ok(flat(h2.screen()).includes(SENTENCE));

    // Choose existing session "alpha" from the menu, then press Escape to leave it
    h2.press("\x1bw");
    h2.screen();
    h2.click("alpha");
    h2.screen();
    h2.press("\x1b");
    await new Promise((r) => setTimeout(r, 650));
    h2.screen();
    h2.press(KEY.enter);
    assert.equal(h2.started.length, 0, "must not start after choosing session + Escape");
    assert.equal(remoteStarts.length, 0, "must not start remotely after choosing session + Escape");

    // "+ New session" itself, before any row is chosen, followed by Escape: frees nothing
    h2.click("+ New session");
    h2.screen();
    h2.press("\x1b");
    await new Promise((r) => setTimeout(r, 650));
    h2.screen();
    h2.press(KEY.enter);
    assert.ok(flat(h2.screen()).includes(SENTENCE), "sentence must stay after + New session -> Escape");
    assert.deepEqual(carried.bound, { to: null, as: "new-on laptop", held: true });

    assert.equal(h.started.length, 0);
    assert.equal(h2.started.length, 0);
    assert.equal(remoteStarts.length, 0);
  } finally {
    tmp.cleanup();
  }
});

test("5. the same freed text saved to disk after choosing and restored: bound to the chosen place, sends there once", async () => {
  const remoteStarts: Array<{ machine: string; folder: string; text: string | null }> = [];
  const tmp = tempDir();
  try {
    const writer = `
      import { attachStore, keepDrafts } from "./src/command-center/launches.ts";
      import { newDrafts } from "./src/command-center/view.ts";
      const d = newDrafts();
      attachStore(d, ${JSON.stringify(tmp.root)}, "pc");
      d.field.setText("persisted laptop");
      d.bound = { to: null, as: "new-on laptop\\0/home/me/api" };
      d.destination = { machine: "laptop", folder: "/home/me/api" };
      keepDrafts(d, "pc", true);
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", writer], { cwd: process.cwd() });

    const restored = newDrafts();
    attachStore(restored, tmp.root, "pc");
    assert.equal(restored.destination?.machine, "laptop");
    assert.equal(restored.destination?.folder, "/home/me/api");
    const h2 = open([session("s1")], {
      cols: 100,
      rows: 24,
      cwd: tmp.root,
      drafts: restored,
      machines: [ONLINE_REMOTE],
      remoteFolders,
      startRemoteSession: async (machine, folder, text) => {
        remoteStarts.push({ machine, folder, text });
        return { ok: true as const, tabId: "t1", paneId: "p1" };
      },
    });
    const screen = h2.screen();
    assert.equal(flat(screen).includes(SENTENCE), false, "restored freed draft must not show held sentence");
    assert.match(screen, /New session on laptop, in api/);
    h2.press(KEY.enter);
    await settle();
    assert.equal(remoteStarts.length, 1);
    assert.equal(remoteStarts[0]!.machine, "laptop");
    assert.equal(remoteStarts[0]!.folder, "/home/me/api");
  } finally {
    tmp.cleanup();
  }
});
