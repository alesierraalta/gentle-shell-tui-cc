import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findGitRoot, listKnownRepos, listSavedSessionDirs } from "../../src/open-session/repos.ts";

function makeTemp(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "pcc-os-repos-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("known repos include this machine's sessions and saved Pi sessions, deduplicated, existing only", async (t) => {
  const root = makeTemp(t);
  const alpha = join(root, "alpha");
  const beta = join(root, "beta");
  const gone = join(root, "gone");
  mkdirSync(alpha);
  mkdirSync(beta);

  const result = await listKnownRepos({
    machine: "pc",
    sessions: [
      { machine: "pc", project: { cwd: alpha } },
      { machine: "laptop", project: { cwd: beta } },
      { machine: "pc", project: { cwd: gone } },
    ] as any[],
    listSaved: async () => [{ cwd: alpha }, { cwd: beta }, { cwd: gone }],
  });

  assert.deepEqual(
    result.repos.map((r) => r.path),
    [realpathSync(alpha), realpathSync(beta)],
  );
  assert.equal(result.incomplete, false);
});

test("subfolder resolves to its Git root; worktree stays its own place", (t) => {
  const root = makeTemp(t);
  const mainRepo = join(root, "main-repo");
  const sub = join(mainRepo, "src", "nested");
  const worktree = join(root, "main-repo-wt");
  const wtSub = join(worktree, "packages", "a");
  const plain = join(root, "no-git");

  mkdirSync(join(mainRepo, ".git"), { recursive: true });
  mkdirSync(sub, { recursive: true });
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(worktree, ".git"), "gitdir: ../main-repo/.git/worktrees/wt\n");
  mkdirSync(wtSub, { recursive: true });
  mkdirSync(plain, { recursive: true });

  assert.equal(findGitRoot(sub), mainRepo);
  assert.equal(findGitRoot(wtSub), worktree);
  assert.equal(findGitRoot(plain), plain);
});

test("findGitRoot does not walk up into a home folder that is itself a Git repo", (t) => {
  const home = makeTemp(t);
  mkdirSync(join(home, ".git"), { recursive: true });
  const loose = join(home, "notes");
  mkdirSync(loose);
  assert.equal(findGitRoot(loose, home), loose);
});

test("findGitRoot does not walk into a git repo in a symlinked home directory", (t) => {
  const dir = makeTemp(t);
  const realHome = join(dir, "real-home");
  const linkHome = join(dir, "link-home");
  const loose = join(realHome, "loose-folder");
  mkdirSync(join(realHome, ".git"), { recursive: true });
  mkdirSync(loose, { recursive: true });
  symlinkSync(realHome, linkHome);
  assert.equal(findGitRoot(loose, linkHome), loose);
});

test("listKnownRepos reports incomplete when maxRepos bound is reached", async (t) => {
  const root = makeTemp(t);
  const dirs: string[] = [];
  for (let i = 0; i < 5; i++) {
    const d = join(root, `repo-${i}`);
    mkdirSync(d);
    dirs.push(d);
  }
  const result = await listKnownRepos({
    machine: "pc",
    sessions: dirs.map((cwd) => ({ machine: "pc", project: { cwd } })) as any[],
    listSaved: async () => [],
    maxRepos: 2,
  });
  assert.equal(result.repos.length, 2);
  assert.equal(result.incomplete, true);
});

test("listSavedSessionDirs picks newer mtime over name, and later name on equal mtime", (t) => {
  const sessionsDir = makeTemp(t);

  // Case 1: different mtimes against name order (earlier name is newer)
  const projDiff = join(sessionsDir, "proj-diff");
  mkdirSync(projDiff);
  const earlierNewer = join(projDiff, "2026-01-01.jsonl");
  const laterOlder = join(projDiff, "2026-01-02.jsonl");
  writeFileSync(earlierNewer, JSON.stringify({ type: "session", cwd: "/newer-mtime" }) + "\n");
  writeFileSync(laterOlder, JSON.stringify({ type: "session", cwd: "/older-mtime" }) + "\n");
  utimesSync(earlierNewer, 2_000, 2_000);
  utimesSync(laterOlder, 1_000, 1_000);

  // Case 2: equal mtimes -> later filename wins
  const projTie = join(sessionsDir, "proj-tie");
  mkdirSync(projTie);
  const tieA = join(projTie, "2026-01-01.jsonl");
  const tieB = join(projTie, "2026-01-02.jsonl");
  writeFileSync(tieA, JSON.stringify({ type: "session", cwd: "/tie-a" }) + "\n");
  writeFileSync(tieB, JSON.stringify({ type: "session", cwd: "/tie-b" }) + "\n");
  utimesSync(tieA, 3_000, 3_000);
  utimesSync(tieB, 3_000, 3_000);

  const res = listSavedSessionDirs(sessionsDir);
  assert.equal(res.incomplete, false);
  const cwds = new Set(res.dirs.map((d) => d.cwd));
  assert.ok(cwds.has("/newer-mtime"));
  assert.ok(cwds.has("/tie-b"));
});

test("listSavedSessionDirs falls back to next file when newest header is damaged (up to 3)", (t) => {
  const sessionsDir = makeTemp(t);
  const proj = join(sessionsDir, "proj");
  mkdirSync(proj);
  const f1 = join(proj, "2026-01-01.jsonl");
  const f2 = join(proj, "2026-01-02.jsonl");
  const f3 = join(proj, "2026-01-03.jsonl");
  writeFileSync(f1, JSON.stringify({ type: "session", cwd: "/good" }) + "\n");
  writeFileSync(f2, "{not json\n");
  writeFileSync(f3, "");
  utimesSync(f1, 1_000, 1_000);
  utimesSync(f2, 2_000, 2_000);
  utimesSync(f3, 3_000, 3_000);

  const res = listSavedSessionDirs(sessionsDir);
  assert.deepEqual(res.dirs, [{ cwd: "/good" }]);
});

test("listSavedSessionDirs reports incomplete at maxDirs and at deadline, propagated by listKnownRepos", async (t) => {
  const sessionsDir = makeTemp(t);
  for (let i = 0; i < 3; i++) {
    const p = join(sessionsDir, `p-${i}`);
    mkdirSync(p);
    writeFileSync(join(p, "s.jsonl"), JSON.stringify({ type: "session", cwd: `/repo-${i}` }) + "\n");
  }

  const byCount = listSavedSessionDirs(sessionsDir, { maxDirs: 1 });
  assert.equal(byCount.dirs.length, 1);
  assert.equal(byCount.incomplete, true);

  const byTime = listSavedSessionDirs(sessionsDir, { timeoutMs: -1 });
  assert.equal(byTime.incomplete, true);

  const propagated = await listKnownRepos({
    machine: "pc",
    sessions: [],
    listSaved: async () => byCount,
  });
  assert.equal(propagated.incomplete, true);
});

test("listSavedSessionDirs reads 500 folders x 3 files under 500 ms", (t) => {
  const sessionsDir = makeTemp(t);
  for (let i = 0; i < 500; i++) {
    const p = join(sessionsDir, `proj-${String(i).padStart(4, "0")}`);
    mkdirSync(p);
    for (let j = 0; j < 3; j++) {
      writeFileSync(join(p, `2026-01-0${j + 1}.jsonl`), JSON.stringify({ type: "session", cwd: `/r/${i}` }) + "\n");
    }
  }
  const start = performance.now();
  const res = listSavedSessionDirs(sessionsDir, { maxDirs: 500, timeoutMs: 2000 });
  const elapsed = performance.now() - start;
  console.log(`500 folders x 3 files: ${elapsed.toFixed(1)} ms`);
  assert.equal(res.dirs.length, 500);
  assert.equal(res.incomplete, false);
  assert.ok(elapsed < 500, `expected <500ms, got ${elapsed.toFixed(1)}ms`);
});

test("listKnownRepos includes Herdr workspace folders, disambiguates same-name folders, and flags incomplete on failure", async (t) => {
  const root = makeTemp(t);
  const a = join(root, "client-a", "api");
  const b = join(root, "client-b", "api");
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });

  const ok = await listKnownRepos({
    machine: "pc",
    home: root,
    sessions: [],
    listSaved: async () => [],
    listWorkspaceFolders: async () => [a, b],
  });
  assert.equal(ok.incomplete, false);
  assert.deepEqual(ok.repos.map((r) => r.label), ["api (client-a/api)", "api (client-b/api)"]);

  const failed = await listKnownRepos({
    machine: "pc",
    home: root,
    sessions: [],
    listSaved: async () => [],
    listWorkspaceFolders: async () => { throw new Error("herdr failed"); },
  });
  assert.equal(failed.incomplete, true);
  assert.deepEqual(failed.repos, []);
});
