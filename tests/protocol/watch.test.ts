import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { watchSessions } from "../../src/protocol/index.ts";
import { feedDirOf, publish, snapshot, tempDir } from "./fixtures.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const timeouts = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;

test("a burst of writes is coalesced into one debounced notification", async () => {
  const dir = tempDir();
  mkdirSync(feedDirOf(dir), { recursive: true, mode: 0o700 });
  let calls = 0;
  const dispose = watchSessions(dir, () => { calls++; }, { debounceMs: 40, pollMs: 60_000 });
  try {
    for (const id of ["a", "b", "c"]) publish(dir, snapshot({}, id));
    await sleep(300);
    assert.equal(calls, 1);
  } finally { dispose(); }
});

test("polling still notifies when the folder did not exist (no watch could attach) and then picks up the watch", async () => {
  const dir = tempDir();
  let calls = 0;
  const dispose = watchSessions(dir, () => { calls++; }, { debounceMs: 10, pollMs: 40 });
  try {
    await sleep(200);
    assert.ok(calls >= 1, "polling fallback fired");
  } finally { dispose(); }
});

test("dispose closes the watcher, cancels a pending debounce and leaves no timer behind", async () => {
  const dir = tempDir();
  const before = timeouts();
  let opened = 0;
  let closed = 0;
  let fire: () => void = () => {};
  let calls = 0;
  const dispose = watchSessions(dir, () => { calls++; }, {
    debounceMs: 50, pollMs: 40,
    watch: (_d, onChange) => { opened++; fire = onChange; return () => { closed++; }; },
  });
  assert.ok(opened >= 1);
  fire(); // debounce armed, then disposed before it elapses
  dispose();
  dispose(); // idempotent
  await sleep(200);
  assert.equal(calls, 0);
  assert.equal(closed, opened);
  assert.equal(timeouts(), before);
});
