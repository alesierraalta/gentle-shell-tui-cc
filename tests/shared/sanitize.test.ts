import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeText } from "../../src/shared/sanitize.ts";

test("strips CSI, OSC (BEL and ST), DCS, bare ESC and C0/C1 controls but keeps text, newline and tab", () => {
  const dirty = [
    "a\u001b[31mred\u001b[0m", // CSI
    "b\u001b]0;evil title\u0007", // OSC ended by BEL
    "c\u001b]8;;http://x\u001b\\link", // OSC ended by ST
    "d\u001bPq#0;2;0;0;0\u001b\\", // DCS
    "e\u009b2Jf", // 8-bit CSI
    "g\u009d0;t\u009c", // 8-bit OSC ended by ST
    "h\u001bcx", // bare ESC sequence (reset)
    "i\u0000\u0007\u0008\r\u000b\u000c\u007f\u0085j",
    "\tkeep\nme",
  ].join("|");
  assert.equal(sanitizeText(dirty, 1000), "ared|b|clink|d|ef|g|hx|ij|\tkeep\nme");
});

test("strips bidi overrides, embeddings, isolates and marks", () => {
  assert.equal(sanitizeText("a\u202Eb\u202Ac\u2066d\u2069e\u200Ff\u061Cg", 100), "abcdefg");
});

test("an unterminated OSC cannot smuggle the rest of the line into the terminal", () => {
  assert.equal(sanitizeText("ok\u001b]0;never closed and more", 100), "ok");
});

test("clips to the bound with an ellipsis and never splits a surrogate pair", () => {
  assert.equal(sanitizeText("abcdef", 4), "abc…");
  assert.equal(sanitizeText("ab\u{1F600}cd", 4), "ab…");
  assert.equal(sanitizeText(42 as unknown, 10), "");
});
