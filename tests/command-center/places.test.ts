import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionView } from "../../src/protocol/index.ts";
import { listPlaces, ownEnd } from "../../src/command-center/places.ts";

const session = (cwd: string, machine?: string, id = cwd): SessionView => ({
  id,
  name: id,
  machine,
  project: { cwd, name: cwd.split("/").pop() ?? cwd },
  state: "idle",
  updatedAt: 0,
  cost: 0,
  activeSubagents: 0,
  subagents: [],
  messages: [],
  question: null,
} as unknown as SessionView);

describe("places", () => {
  it("puts cc's own folder first and sorts the rest stably", () => {
    const places = listPlaces(
      "/work/zeta",
      [session("/work/beta"), session("/work/alpha"), session("/work/zeta")],
      "pc",
      (p) => p,
    );
    assert.deepEqual(places, [
      { path: "/work/zeta", name: "zeta" },
      { path: "/work/alpha", name: "alpha" },
      { path: "/work/beta", name: "beta" },
    ]);
  });

  it("excludes session folders from other machines", () => {
    const places = listPlaces(
      "/work/repo-a",
      [
        session("/work/repo-b", "pc"),
        session("/work/repo-c", "vps"),
        session("/work/repo-d", undefined),
      ],
      "pc",
      (p) => p,
    );
    assert.deepEqual(
      places.map((p) => p.path),
      ["/work/repo-a", "/work/repo-b", "/work/repo-d"],
    );
  });

  it("deduplicates symlinks by real path, keeping cc's own path first", () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-places-"));
    try {
      const real = realpathSync(dir);
      const link = join(dir, "alias");
      symlinkSync(real, link);
      const places = listPlaces(link, [session(real)], "pc");
      assert.equal(places.length, 1);
      assert.equal(places[0]!.path, link);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("tells homonyms apart with the shortest path tail", () => {
    const places = listPlaces(
      "/work/client-a/api",
      [session("/work/client-b/api"), session("/work/other/app")],
      "pc",
      (p) => p,
    );
    assert.deepEqual(places, [
      { path: "/work/client-a/api", name: "api (client-a/api)" },
      { path: "/work/client-b/api", name: "api (client-b/api)" },
      { path: "/work/other/app", name: "app" },
    ]);
  });

  it("computes ownEnd identically to GPUI's tell_apart", () => {
    assert.equal(ownEnd("/a/client-a/api", ["/a/client-b/api"]), "client-a/api");
    assert.equal(ownEnd("/a/x/api", ["/b/x/api"]), "a/x/api");
    assert.equal(ownEnd("/x", ["/y/x"]), "/x");
  });

  it("strips control characters from disambiguated place names and raw fallback", () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-places-ctl-"));
    try {
      const p1 = join(dir, "client-a", "api");
      const p2 = join(dir, "bad\x1b[31mname", "api");
      mkdirSync(p1, { recursive: true });
      mkdirSync(p2, { recursive: true });
      const places = listPlaces(p1, [], "pc", (p) => p, null, [p2]);
      for (const place of places) {
        assert.doesNotMatch(place.name, /[\x00-\x1f\x7f]/);
      }
      assert.equal(new Set(places.map((p) => p.name)).size, places.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("omits extraFolders that do not exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-places-miss-"));
    try {
      const missing = join(dir, "does-not-exist");
      const places = listPlaces(dir, [], "pc", (p) => p, null, [missing]);
      assert.equal(places.length, 1);
      assert.equal(places[0]?.path, dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gives different names when two paths collapse to the same disambiguated name after removing control characters", () => {
    const places = listPlaces(
      "/a/client/api",
      [session("/b/cli\x1b[31ment/api")],
      "pc",
      (p) => p,
    );
    assert.equal(places.length, 2);
    assert.notEqual(places[0]!.name, places[1]!.name);
    for (const place of places) {
      assert.doesNotMatch(place.name, /[\x00-\x1f\x7f]/);
    }
  });
});
