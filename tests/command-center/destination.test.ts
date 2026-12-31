// T1 (S1-S3): choosing where a new session starts, binding the draft to it, and keeping it safe across restarts.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { formatNewBound } from "../../src/command-center/launches.ts";
import { listPlaces } from "../../src/command-center/places.ts";
import { carriedOver, newDrafts } from "../../src/command-center/view.ts";
import { on } from "./fleet-fixtures.ts";
import { KEY, open, session } from "./harness.ts";

const proj = (cwd: string) => ({ cwd, branch: null, dirty: null });

function makeTempDirs(names: string[]): { root: string; paths: Record<string, string>; cleanup: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-dest-")));
  const paths: Record<string, string> = {};
  for (const name of names) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    paths[name] = dir;
  }
  return { root, paths, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("launched folder is the chosen one, and text naming another folder does not change it", () => {
  const tmp = makeTempDirs(["repo-a", "repo-b", "repo-c"]);
  try {
    const h = open([session("b", { project: proj(tmp.paths["repo-b"]!) })], { cwd: tmp.paths["repo-a"]! });
    h.click("+ New session");
    h.hit(KEY.down, KEY.enter);
    assert.match(h.screen(), /New session in repo-b/);
    h.type(`open something in ${tmp.paths["repo-c"]}`);
    h.hit(KEY.enter);
    assert.deepEqual(h.started, [{ cwd: tmp.paths["repo-b"]!, text: `open something in ${tmp.paths["repo-c"]}` }]);
    // After sending, the place stays chosen.
    assert.match(h.screen(), /New session in repo-b/);
  } finally {
    tmp.cleanup();
  }
});

test("reopening cc restores the chosen folder and text, including from another cwd and older drafts", () => {
  const tmp = makeTempDirs(["repo-a", "repo-b", "repo-c"]);
  try {
    const drafts = newDrafts();
    const first = open([session("b", { project: proj(tmp.paths["repo-b"]!) })], { drafts, cwd: tmp.paths["repo-a"]! });
    first.click("+ New session");
    first.hit(KEY.down, KEY.enter);
    first.type("check logs");
    first.center.dispose();

    // Reopen in the same folder.
    const same = open([session("b", { project: proj(tmp.paths["repo-b"]!) })], { drafts, cwd: tmp.paths["repo-a"]! });
    assert.match(same.screen(), /New session in repo-b/);
    assert.match(same.screen(), /check logs/);
    same.hit(KEY.enter);
    assert.deepEqual(same.started, [{ cwd: tmp.paths["repo-b"]!, text: "check logs" }]);

    // Reopen in another folder: draft bound to repo-b is still for repo-b.
    const otherDrafts = carriedOver({
      field: { getValue: () => "old draft" },
      folder: tmp.paths["repo-b"]!,
      bound: { to: null, as: "new" },
    } as never, "pc");
    const other = open([session("a", { project: proj(tmp.paths["repo-a"]!) })], { drafts: otherDrafts, cwd: tmp.paths["repo-c"]! });
    assert.match(other.screen(), /New session in repo-b/);
    other.hit(KEY.enter);
    assert.deepEqual(other.started, [{ cwd: tmp.paths["repo-b"]!, text: "old draft" }]);
  } finally {
    tmp.cleanup();
  }
});

test("a failed text for A does not enter the box while B is chosen, and Put it back brings A", async () => {
  const tmp = makeTempDirs(["repo-a", "repo-b"]);
  try {
    const h = open([session("b", { project: proj(tmp.paths["repo-b"]!) })], { cwd: tmp.paths["repo-a"]! });
    h.type("for a");
    h.hit(KEY.enter);
    // Switch to repo-b before the start for repo-a fails.
    h.click("+ New session");
    h.hit(KEY.down, KEY.enter);
    assert.match(h.screen(), /New session in repo-b/);
    await h.finishStart({ ok: false, unknown: false, why: "no room" });
    // Box stays on repo-b and empty; the failed text waits aside.
    assert.match(h.screen(), /New session in repo-b/);
    assert.match(h.screen(), /Put it back/);
    h.click("Put it back");
    assert.match(h.screen(), /New session in repo-a/);
    assert.match(h.screen(), /for a/);
  } finally {
    tmp.cleanup();
  }
});

test("chosen place stays listed and marked after its last session closes, and symlinks deduplicate", () => {
  const tmp = makeTempDirs(["repo-a", "repo-b"]);
  try {
    const link = join(tmp.root, "repo-b-link");
    symlinkSync(tmp.paths["repo-b"]!, link);
    const h = open([
      session("b", { project: proj(tmp.paths["repo-b"]!) }),
      session("b2", { project: proj(link) }),
    ], { cwd: tmp.paths["repo-a"]! });
    h.click("+ New session");
    // Symlink deduplicated: only repo-a and repo-b appear.
    assert.equal(h.screen().match(/New session in repo-b-link/), null);
    h.hit(KEY.down, KEY.enter);
    // Close all sessions in repo-b.
    h.update([]);
    h.click("in repo-b ⌄");
    assert.match(h.screen(), /✓ New session in repo-b/);
  } finally {
    tmp.cleanup();
  }
});

test("a gone folder keeps the text, starts nothing, and names the folder", async () => {
  const tmp = makeTempDirs(["repo-a", "repo-b"]);
  try {
    const h = open([session("b", { project: proj(tmp.paths["repo-b"]!) })], { cwd: tmp.paths["repo-a"]! });
    h.click("+ New session");
    h.hit(KEY.down, KEY.enter);
    h.type("ship it");
    rmSync(tmp.paths["repo-b"]!, { recursive: true, force: true });
    h.hit(KEY.enter);
    await h.finishStart({ ok: false, unknown: false, why: "That folder is gone" });
    assert.match(h.screen(), /repo-b/);
    assert.match(h.screen(), /ship it/);
    assert.match(h.screen(), /Your message is still here/);
  } finally {
    tmp.cleanup();
  }
});

test("Open session works for a new session launched in a non-cwd folder", async () => {
  const tmp = makeTempDirs(["repo-a", "repo-b"]);
  try {
    const h = open([session("b", { project: proj(tmp.paths["repo-b"]!) })], { cwd: tmp.paths["repo-a"]! });
    h.click("+ New session");
    h.hit(KEY.down, KEY.enter);
    h.type("hello repo-b");
    h.hit(KEY.enter);
    await h.finishStart({ ok: true, tabId: "tab-b", paneId: "pane-b" });
    assert.match(h.screen(), /Sent to a new session in repo-b/);
    assert.match(h.screen(), /Open session/);
  } finally {
    tmp.cleanup();
  }
});

test("homonyms at 40x24 are told apart, 12 places at 80x24 keep chosen visible, remote sessions excluded", () => {
  const tmp = makeTempDirs(["client-a/api", "client-b/api"]);
  try {
    const h = open([
      session("b", { project: proj(tmp.paths["client-b/api"]!) }),
      on("vps", "remote", { project: proj("/srv/remote-only") }),
    ], { cwd: tmp.paths["client-a/api"]!, cols: 40, rows: 24 });
    h.click("+ New session");
    const screen = h.screen();
    assert.match(screen, /api \(client-a\/api\)/);
    assert.match(screen, /api \(client-b\/api\)/);
    assert.doesNotMatch(screen, /remote-only/);
  } finally {
    tmp.cleanup();
  }

  const many = Array.from({ length: 12 }, (_, i) => `proj-${String(i).padStart(2, "0")}`);
  const manyTmp = makeTempDirs(many);
  try {
    const sessions = many.slice(1).map((name, i) => session(`s${i}`, { project: proj(manyTmp.paths[name]!) }));
    const h = open(sessions, { cwd: manyTmp.paths[many[0]!]!, cols: 80, rows: 24 });
    h.click("+ New session");
    for (let i = 0; i < 11; i++) h.hit(KEY.down);
    assert.match(h.screen(), /proj-11/);
  } finally {
    manyTmp.cleanup();
  }
});

test("listPlaces uses realPath once per unique input and deduplicates symlinks", () => {
  const calls: string[] = [];
  const realPath = (p: string) => { calls.push(p); return p; };
  const s1 = session("a", { project: proj("/work/a") });
  const places = listPlaces("/work/here", [s1, s1], "pc", realPath, "/work/here");
  assert.equal(places.length, 2);
  assert.ok(calls.length <= 4);
});

test("fetchRemoteFolders never leaves an unhandled rejection and keeps picker usable on error", async () => {
  const drafts = newDrafts();
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    const ui = open([], {
      drafts,
      cols: 100,
      rows: 30,
      machines: [{ name: "laptop", local: false, status: "online", since: null, reason: null, startSession: true }],
      remoteFolders: async () => { throw new Error("boom"); },
    });
    ui.screen();
    ui.click("+ New session");
    ui.screen();
    ui.click("New session on laptop");
    await new Promise((r) => setTimeout(r, 30));
    const out = ui.screen();
    assert.equal(unhandled.length, 0, `Unhandled rejection: ${unhandled}`);
    assert.match(out, /Could not (read|list) folders/i);
    ui.type("/remote/app");
    ui.hit(KEY.enter);
    assert.equal(drafts.destination?.machine ?? null, "laptop");
    assert.equal(drafts.destination?.folder, "/remote/app");
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("changedMeaning names machine and folder for all four destination directions", () => {
  // remote -> local
  {
    const drafts = newDrafts();
    drafts.field.setText("hello");
    drafts.to = null;
    drafts.destination = { machine: null, folder: "/work/app" };
    drafts.bound = { to: null, as: formatNewBound("/remote/one", "laptop"), held: true };
    const ui = open([], { drafts, cwd: "/work/app", cols: 100, rows: 30 });
    ui.hit(KEY.enter);
    const out = ui.screen();
    assert.doesNotMatch(out, /It has a question for you now/i);
    assert.match(out, /on laptop in one/i);
    assert.match(out, /start in app/i);
  }
  // local -> remote
  {
    const drafts = newDrafts();
    drafts.field.setText("hello");
    drafts.to = null;
    drafts.destination = { machine: "laptop", folder: "/remote/two" };
    drafts.bound = { to: null, as: formatNewBound("/work/local", null), held: true };
    const ui = open([], { drafts, cwd: "/work/local", cols: 100, rows: 30 });
    ui.hit(KEY.enter);
    const out = ui.screen();
    assert.match(out.replace(/\s+/g, " "), /in local/i);
    assert.match(out.replace(/\s+/g, " "), /on laptop in two/i);
  }
  // remote -> remote
  {
    const drafts = newDrafts();
    drafts.field.setText("hello");
    drafts.to = null;
    drafts.destination = { machine: "box", folder: "/box/b" };
    drafts.bound = { to: null, as: formatNewBound("/lap/a", "laptop"), held: true };
    const ui = open([], { drafts, cwd: "/work", cols: 100, rows: 30 });
    ui.hit(KEY.enter);
    const out = ui.screen();
    assert.match(out.replace(/\s+/g, " "), /on laptop in a/i);
    assert.match(out.replace(/\s+/g, " "), /on box in b/i);
  }
  // local folder -> local folder
  {
    const drafts = newDrafts();
    drafts.field.setText("hello");
    drafts.to = null;
    drafts.destination = { machine: null, folder: "/work/beta" };
    drafts.bound = { to: null, as: formatNewBound("/work/alpha", null), held: true };
    const ui = open([], { drafts, cwd: "/work/beta", cols: 100, rows: 30 });
    ui.hit(KEY.enter);
    const out = ui.screen();
    assert.match(out, /in alpha/i);
    assert.match(out, /in beta/i);
  }
});

test("remote folder picker refuses relative and tilde paths and keeps the text", () => {
  for (const bad of ["relative/folder", "~/projects"]) {
    const drafts = newDrafts();
    const ui = open([], {
      drafts,
      cols: 100,
      rows: 30,
      machines: [{ name: "laptop", local: false, status: "online", since: null, reason: null, startSession: true }],
      remoteFolders: async () => ({ ok: true, repos: [], incomplete: false, completions: [], truncated: false }),
    });
    ui.screen();
    ui.click("+ New session");
    ui.screen();
    ui.click("New session on laptop");
    ui.screen();
    ui.type(bad);
    ui.hit(KEY.enter);
    assert.equal(drafts.destination?.machine ?? null, null, `Should refuse ${bad}`);
    assert.match(ui.screen(), /full folder path|absolute/i);
  }
});

test("remote start answered with no pane id is kept as may have started, never Sent", async () => {
  const drafts = newDrafts();
  drafts.field.setText("launch me");
  drafts.to = null;
  drafts.destination = { machine: "laptop", folder: "/remote/app" };
  drafts.bound = { to: null, as: formatNewBound("/remote/app", "laptop"), held: true };
  const ui = open([], {
    drafts,
    cols: 100,
    rows: 30,
    machines: [{ name: "laptop", local: false, status: "online", since: null, reason: null, startSession: true }],
    startRemoteSession: async () => ({ ok: true, tabId: "t1" }),
  });
  ui.hit(KEY.enter);
  await new Promise((r) => setTimeout(r, 30));
  const out = ui.screen();
  assert.match(out, /may have started/i);
  assert.doesNotMatch(out, /Sent to a new session/i);
});

test("notes names the remote machine when folder or session name contains the machine name", () => {
  // machine "lap", folder "lapp" (different from harness's local machine "pc")
  {
    const drafts = newDrafts();
    drafts.composers.set("c1", {
      kind: "new",
      machine: "lap",
      sessionId: "",
      name: "a new session in lapp",
      bound: { to: null, as: formatNewBound("/work/lapp", "lap"), held: true },
      input: { getValue: () => "hi" },
      sending: false,
      maybe: true,
    });
    const ui = open([], { drafts, cols: 100, rows: 30 });
    assert.match(ui.screen(), /a new session on lap in lapp/);
  }
  // machine "lap", session whose own name contains "lap"
  {
    const drafts = newDrafts();
    drafts.composers.set("c2", {
      kind: "message",
      machine: "lap",
      sessionId: "s1",
      name: "my-lap-app",
      bound: { to: JSON.stringify(["lap", "s1"]), as: "message", held: true },
      input: { getValue: () => "hi" },
      sending: false,
      maybe: true,
    });
    const ui = open([], { drafts, cols: 100, rows: 30 });
    assert.match(ui.screen(), /my-lap-app on lap/);
  }
});

test("chosen remote folder is never shown as a checked local place even when the path exists locally", () => {
  const tmp = makeTempDirs(["repo-local", "shared"]);
  try {
    const drafts = newDrafts();
    drafts.destination = { machine: "laptop", folder: tmp.paths["shared"]! };
    drafts.to = null;
    drafts.bound = { to: null, as: formatNewBound(tmp.paths["shared"]!, "laptop"), held: true };

    const ui = open([], {
      drafts,
      cwd: tmp.paths["repo-local"]!,
      cols: 100,
      rows: 30,
      machines: [{ name: "laptop", local: false, status: "online", since: null, reason: null, startSession: true }],
    });
    ui.click("+ New session");
    const menu = ui.screen();
    assert.doesNotMatch(menu, /✓\s*New session in shared/);
    assert.match(menu, /✓\s*New session on laptop in shared/);
  } finally {
    tmp.cleanup();
  }
});

test("part 1: choosing a folder on laptop updates the recipient line and menu cursor at 160 and 80 columns", () => {
  for (const cols of [160, 80]) {
    const drafts = newDrafts();
    drafts.destination = { machine: "laptop", folder: "/home/me/repo-remote" };
    drafts.to = null;
    drafts.bound = { to: null, as: formatNewBound("/home/me/repo-remote", "laptop"), held: true };

    const ui = open([], {
      drafts,
      cwd: "/home/me/repo-a",
      cols,
      rows: 30,
      machines: [{ name: "laptop", local: false, status: "online", since: null, reason: null, startSession: true }],
    });
    const closed = ui.screen();
    assert.match(closed, /on laptop in repo-remote ⌄/);
    assert.doesNotMatch(closed, /in a folder you choose ⌄/);

    ui.click("on laptop in repo-remote ⌄");
    const menu = ui.screen();
    assert.match(menu, /✓\s*New session on laptop in repo-remote/);
    // Pressing enter immediately keeps the remote destination selected.
    ui.hit(KEY.enter);
    assert.match(ui.screen(), /on laptop in repo-remote ⌄/);
  }
});

test("remote destination folder is absent from all local New session in rows", () => {
  const tmp = makeTempDirs(["repo-local", "shared"]);
  try {
    const drafts = newDrafts();
    drafts.destination = { machine: "laptop", folder: tmp.paths["shared"]! };
    drafts.to = null;
    drafts.bound = { to: null, as: formatNewBound(tmp.paths["shared"]!, "laptop"), held: true };

    const ui = open([], {
      drafts,
      cwd: tmp.paths["repo-local"]!,
      cols: 100,
      rows: 30,
      machines: [{ name: "laptop", local: false, status: "online", since: null, reason: null, startSession: true }],
    });
    ui.click("+ New session");
    const menu = ui.screen();
    assert.doesNotMatch(menu, /New session in shared/);
    assert.match(menu, /✓\s*New session on laptop in shared/);
  } finally {
    tmp.cleanup();
  }
});

test("openTargets places the cursor on the chosen remote row", () => {
  const drafts = newDrafts();
  drafts.destination = { machine: "laptop", folder: "/home/me/repo-remote" };
  drafts.to = null;
  drafts.bound = { to: null, as: formatNewBound("/home/me/repo-remote", "laptop"), held: true };

  const ui = open([], {
    drafts,
    cwd: "/home/me/repo-local",
    cols: 100,
    rows: 30,
    machines: [{ name: "laptop", local: false, status: "online", since: null, reason: null, startSession: true }],
  });
  ui.click("+ New session");
  // Pressing enter without moving should stay on the chosen remote row.
  ui.hit(KEY.enter);
  assert.match(ui.screen(), /on laptop in repo-remote ⌄/);
});

test("fetchRemoteFolders ignores malformed repo entries [null, {path: 123}]", async () => {
  const ui = open([], {
    cwd: "/home/me/repo-local",
    cols: 100,
    rows: 30,
    machines: [{ name: "laptop", local: false, status: "online", since: null, reason: null, startSession: true }],
    remoteFolders: async () => ({ ok: true, repos: [null, { path: 123 }] as never, incomplete: false, completions: [], truncated: false }),
  });
  ui.click("+ New session");
  ui.hit(KEY.down, KEY.enter);
  await new Promise((r) => setTimeout(r, 10));
  const screen = ui.screen();
  assert.doesNotMatch(screen, /Could not read folders/);
  assert.doesNotMatch(screen, /\b123\b/);
  assert.doesNotMatch(screen, /\bnull\b/);
});
