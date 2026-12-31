import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { matchRepo } from "../../src/open-session/match.ts";

function makeTemp(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "pcc-os-match-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("exact name match ignores case, spaces, hyphens and underscores", () => {
  const repos = [
    { path: "/work/Acme-Shop", name: "Acme-Shop", label: "Acme-Shop" },
    { path: "/work/other", name: "other", label: "other" },
  ];
  assert.deepEqual(matchRepo("acme shop", repos, "/home/u"), { ok: true, repo: repos[0] });
  assert.deepEqual(matchRepo("ACME_SHOP", repos, "/home/u"), { ok: true, repo: repos[0] });
  assert.deepEqual(matchRepo("acme-shop", repos, "/home/u"), { ok: true, repo: repos[0] });
});

test("no fuzzy match; unknown returns closest known names", () => {
  const repos = [
    { path: "/work/AcmeShop", name: "AcmeShop", label: "AcmeShop" },
    { path: "/work/AcmeDocs", name: "AcmeDocs", label: "AcmeDocs" },
    { path: "/work/CompletelyDifferent", name: "CompletelyDifferent", label: "CompletelyDifferent" },
  ];
  const res = matchRepo("AcmeSho", repos, "/home/u");
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.reason, "none");
    assert.ok(res.candidates.includes("AcmeShop"));
  }
});

test("several matches with same name return candidates told apart by ownEnd", () => {
  const repos = [
    { path: "/clients/a/api", name: "api", label: "api (a)" },
    { path: "/clients/b/api", name: "api", label: "api (b)" },
  ];
  const res = matchRepo("api", repos, "/home/u");
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.reason, "ambiguous");
    assert.deepEqual(res.candidates, ["api (a/api)", "api (b/api)"]);
  }
});

test("absolute or ~ path to an existing folder matches directly", (t) => {
  const root = makeTemp(t);
  const sub = join(root, "proj");
  mkdirSync(sub);

  const absRes = matchRepo(sub, [], root);
  assert.equal(absRes.ok, true);
  if (absRes.ok) assert.equal(absRes.repo.path, realpathSync(sub));

  const tildeRes = matchRepo("~/proj", [], root);
  assert.equal(tildeRes.ok, true);
  if (tildeRes.ok) assert.equal(tildeRes.repo.path, realpathSync(sub));

  const missing = matchRepo(join(root, "missing"), [], root);
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.reason, "none");
});

test("unknown name with no close match lists known folders, max 8, and reports remaining count", () => {
  const repos = Array.from({ length: 10 }, (_, i) => ({
    path: `/work/proj-${String(i).padStart(2, "0")}`,
    name: `proj-${String(i).padStart(2, "0")}`,
    label: i < 2 ? `api (c${i})` : `proj-${String(i).padStart(2, "0")}`,
  }));
  const res = matchRepo("zzzzzz-no-match", repos, "/home/u");
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.reason, "none");
    assert.equal(res.candidates.length, 8);
    assert.equal(res.more, 2);
    assert.ok(res.candidates.includes("api (c0)"));
    assert.ok(res.candidates.includes("api (c1)"));
  }
});
