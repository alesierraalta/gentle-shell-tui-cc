import assert from "node:assert/strict";
import test from "node:test";
import { aliasFor } from "../../src/intercom/alias.ts";

const VALID = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/;

test("an alias folds accents and turns what the intercom refuses into one space", () => {
  assert.equal(aliasFor("Revisión: análisis / ÑANDÚ"), "Revision analisis NANDU");
  assert.equal(aliasFor("  --my.app_v2-"), "my.app_v2");
});

test("an alias is 1 to 32 characters, never empty", () => {
  for (const title of ["", "¿?¡!", "x".repeat(80), `${"a".repeat(31)} b`]) assert.match(aliasFor(title), VALID);
  assert.equal(aliasFor("¿?"), "Session");
  assert.equal(aliasFor("x".repeat(80)), "x".repeat(32));
});

test("a taken alias gets a short number and stays within 32 characters", () => {
  assert.equal(aliasFor("app", 2), "app 2");
  assert.equal(aliasFor("x".repeat(80), 12), `${"x".repeat(29)} 12`);
});
