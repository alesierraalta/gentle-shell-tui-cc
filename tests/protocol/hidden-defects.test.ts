// Defects a green suite did not see. Each test quotes the promise it pins; ids refer to docs/testing/test-plan.md.
import assert from "node:assert/strict";
import { utimesSync } from "node:fs";
import { test } from "node:test";
import { watchAllSessions } from "../../src/protocol/index.ts";
import { readTowerHub } from "../../src/protocol/tower.ts";
import { hubDirOf, publishTower, tempDir, towerSnapshot } from "./fixtures.ts";

test("CC-7 a live session behind more than 256 files is shown or reported as skipped, never dropped in silence", () => {
  const hub = hubDirOf(tempDir());
  for (let i = 0; i < 256; i++) publishTower(hub, towerSnapshot({ pid: 1 }, `a${String(i).padStart(3, "0")}`));
  publishTower(hub, towerSnapshot({}, "z-live"));
  const { sessions, skipped } = readTowerHub(hub, { processGone: (pid) => pid === 1 });
  assert.ok(sessions.some((s) => s.id === "z-live") || skipped.some((s) => s.file.startsWith("z-live")), `${sessions.length} sessions, ${skipped.length} skipped`);
});

test("CC-8 sessions that never stop writing are still updated live", async () => {
  let changed = () => {};
  let calls = 0;
  const dispose = watchAllSessions({ agentDir: "/none", hubDir: null }, () => { calls++; }, { debounceMs: 40, pollMs: 60_000, watch: (_dir, onChange) => { changed = onChange; return () => {}; } });
  const writer = setInterval(() => changed(), 10);
  try {
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.ok(calls >= 1, "no update in 600 ms of constant writes");
  } finally { clearInterval(writer); dispose(); }
});

test("F4 files left unread over the limit are reported, so a live session among them is not lost in silence", () => {
  const hub = hubDirOf(tempDir());
  const old = publishTower(hub, towerSnapshot({}, "live"));
  utimesSync(old, 1, 1);
  for (let i = 0; i < 256; i++) publishTower(hub, towerSnapshot({ pid: 1 }, `dead${i}`));
  const { skipped } = readTowerHub(hub, { processGone: (pid) => pid === 1 });
  assert.ok(skipped.some((s) => s.reason !== "dead-process"), "nothing tells that a file was left unread");
});
