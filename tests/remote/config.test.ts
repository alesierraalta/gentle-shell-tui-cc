import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadMachines, loadReachable } from "../../src/remote/config.ts";

const file = (text: string) => {
  const path = join(mkdtempSync(join(tmpdir(), "pcc-config-")), "pi-command-center.json");
  writeFileSync(path, text);
  return path;
};

test("reachable is on only for a literal true in a readable config", () => {
  assert.equal(loadReachable(file('{"reachable":true,"machines":[]}')), true);
  for (const text of ["", "null", "[]", '{"reachable":1}', `{"reachable":true,"pad":"${"x".repeat(70000)}"}`]) assert.equal(loadReachable(file(text)), false);
  assert.equal(loadReachable("/nonexistent/pi-command-center.json"), false);
});

test("a config that only says reachable is no machines, without a warning", () => {
  assert.deepEqual(loadMachines(file('{"reachable":true}')), { machines: [], warnings: [] });
  assert.equal(loadMachines(file("{}")).warnings.length, 1);
});
