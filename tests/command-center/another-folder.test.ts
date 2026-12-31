// T2 (S4): "Another folder…" on this machine — menu placement, bounded completion, validation, and draft binding.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkFolder, completeFolders, expandHome, resolveFolderInput } from "../../src/command-center/folder-picker.ts";
import { newDrafts } from "../../src/command-center/view.ts";
import { KEY, open, session } from "./harness.ts";

const proj = (cwd: string) => ({ cwd, branch: null, dirty: null });

function makeTree(dirs: string[], files: string[] = []): { root: string; cleanup: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-folder-")));
  for (const d of dirs) mkdirSync(join(root, d), { recursive: true });
  for (const f of files) writeFileSync(join(root, f), "content");
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("folder-picker expands ~, resolves relative to chosen folder, and checks existence without creating", () => {
  const tree = makeTree(["repo-a", "repo-b"], ["plain.txt"]);
  try {
    assert.equal(expandHome("~", tree.root), tree.root);
    assert.equal(expandHome("~/repo-a", tree.root), join(tree.root, "repo-a"));
    assert.equal(resolveFolderInput("../repo-b", join(tree.root, "repo-a"), tree.root), join(tree.root, "repo-b"));

    const ok = checkFolder("../repo-b", join(tree.root, "repo-a"), tree.root);
    assert.deepEqual(ok, { ok: true, path: join(tree.root, "repo-b") });

    const missing = join(tree.root, "nope");
    const err = checkFolder(missing, tree.root, tree.root);
    assert.equal(err.ok, false);
    assert.equal(existsSync(missing), false);

    const fileErr = checkFolder("plain.txt", tree.root, tree.root);
    assert.equal(fileErr.ok, false);
  } finally {
    tree.cleanup();
  }
});

test("completeFolders returns folders only, hides dotfiles unless dot typed, and finds last match in 3000 entries", () => {
  const tree = makeTree(["alpha", "beta", ".hidden"], ["file.txt"]);
  try {
    const basic = completeFolders("", tree.root);
    assert.deepEqual(basic.matches, ["alpha/", "beta/"]);

    const hidden = completeFolders(".", tree.root);
    assert.deepEqual(hidden.matches, [".hidden/"]);

    const hugeNames = Array.from({ length: 3000 }, (_, i) => `d${String(i).padStart(4, "0")}`);
    hugeNames.push("zzz-last-match");
    const huge = makeTree(hugeNames);
    try {
      const last = completeFolders("zzz", huge.root);
      assert.deepEqual(last.matches, ["zzz-last-match/"]);
      const all = completeFolders("", huge.root);
      assert.equal(all.matches.length, 6);
      assert.equal(all.matches[0], "d0000/");
      assert.equal(all.truncated, true);
    } finally {
      huge.cleanup();
    }
  } finally {
    tree.cleanup();
  }
});

test("completeFolders expands bare '~' to home directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "cc-tilde-"));
  try {
    const fakeHome = join(dir, "home");
    const base = join(dir, "base");
    mkdirSync(join(fakeHome, "projects"), { recursive: true });
    mkdirSync(join(base, "other"), { recursive: true });
    const res = completeFolders("~", base, { home: fakeHome });
    assert.equal(res.dir, fakeHome);
    assert.ok(res.matches.some((m) => m.includes("projects")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("single known place still opens + New session menu with Another folder… apart", () => {
  const tree = makeTree(["only"]);
  try {
    const h = open([], { cwd: join(tree.root, "only"), cols: 80, rows: 24 });
    h.click("+ New session");
    const screen = h.screen();
    assert.match(screen, /New session in only/);
    assert.match(screen, /─+/);
    assert.match(screen, /Another folder…/);
  } finally {
    tree.cleanup();
  }
});

test("recipient menu places Another folder… after places and before sessions", () => {
  const tree = makeTree(["repo-a", "repo-b"]);
  try {
    const h = open([session("b", { project: proj(join(tree.root, "repo-b")) })], {
      cwd: join(tree.root, "repo-a"),
      cols: 80,
      rows: 24,
    });
    h.click("New session in repo-a ⌄");
    const lines = h.screen().split("\n");
    const placeIdx = lines.findIndex((l) => l.includes("New session in repo-b"));
    const sepIdx = lines.findIndex((l, i) => i > placeIdx && l.startsWith("────"));
    const anotherIdx = lines.findIndex((l) => l.includes("Another folder…"));
    const sessionIdx = lines.findIndex((l, i) => i > anotherIdx && l.includes("repo-b"));
    assert.ok(placeIdx >= 0 && sepIdx > placeIdx && anotherIdx > sepIdx && sessionIdx > anotherIdx);
  } finally {
    tree.cleanup();
  }
});

test("typing in Another folder… completes with Tab, rejects missing, cancels on Esc, and keeps message text", () => {
  const tree = makeTree(["repo-a", "target-dir"], ["not-a-dir.txt"]);
  try {
    const drafts = newDrafts();
    const h = open([], { cwd: join(tree.root, "repo-a"), drafts, cols: 80, rows: 24 });
    h.type("keep my draft");
    h.click("+ New session");
    h.click("Another folder…");
    assert.match(h.screen(), /Folder:/);
    // Nonexistent folder stays open and says so.
    h.type("../does-not-exist");
    h.hit(KEY.enter);
    assert.match(h.screen(), /does not exist/);
    assert.equal(existsSync(join(tree.root, "does-not-exist")), false);
    // Esc returns without changing text or folder.
    h.hit(KEY.esc);
    assert.match(h.screen(), /(New session )?in repo-a/);
    assert.match(h.screen(), /keep my draft/);
    // Tab completes ../t to ../target-dir/, Enter chooses it and keeps text.
    h.click("+ New session");
    h.click("Another folder…");
    h.type("../t");
    h.hit("\t");
    assert.match(h.screen(), /\.\.\/target-dir\//);
    h.hit(KEY.enter);
    assert.match(h.screen(), /(New session )?in target-dir/);
    assert.match(h.screen(), /keep my draft/);
    assert.equal(drafts.destination?.folder, join(tree.root, "target-dir"));
    // Chosen folder stays in the list on reopen.
    h.center.dispose();
    const reopened = open([], { cwd: join(tree.root, "repo-a"), drafts, cols: 80, rows: 24 });
    assert.match(reopened.screen(), /(New session )?in target-dir/);
    reopened.click("+ New session");
    assert.match(reopened.screen(), /(New session )?in target-dir/);
  } finally {
    tree.cleanup();
  }
});

test("Another folder… is whole at 80x24 and 40x24", () => {
  const tree = makeTree(["repo-a", "repo-b"]);
  try {
    for (const [cols, rows] of [[80, 24], [40, 24]] as const) {
      const h = open([], { cwd: join(tree.root, "repo-a"), cols, rows });
      h.click("+ New session");
      assert.match(h.screen(), /Another folder…/);
      h.click("Another folder…");
      assert.match(h.screen(), /Folder:/);
    }
  } finally {
    tree.cleanup();
  }
});

test("completeFolders expands bare '~' to home directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "cc-tilde-"));
  try {
    const fakeHome = join(dir, "home");
    const base = join(dir, "base");
    mkdirSync(join(fakeHome, "projects"), { recursive: true });
    mkdirSync(join(base, "other"), { recursive: true });
    const res = completeFolders("~", base, { home: fakeHome });
    assert.equal(res.dir, fakeHome);
    assert.ok(res.matches.some((m) => m.includes("projects")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
