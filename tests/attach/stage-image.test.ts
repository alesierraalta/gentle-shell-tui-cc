import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, utimesSync } from "node:fs";
import { basename, dirname } from "node:path";
import { after, test } from "node:test";
import { IMAGE_LIMITS } from "../../src/attach/images.ts";
import { cleanStaged, isStagedImagePath, isStagedPath, stageImage, stagingFolder } from "../../src/attach/stage.ts";
import { tempDir } from "../protocol/fixtures.ts";
import { PNG } from "./pictures.ts";

const before = process.env.TMPDIR;
process.env.TMPDIR = tempDir("pcc-stage-image-");
after(() => { process.env.TMPDIR = before; });

const png = { bytes: PNG, mimeType: "image/png" as const };
const staged = () => { const result = stageImage(png); assert.ok(result.ok); return result.path; };

test("an image is copied to a private file in the staging folder", () => {
  const path = staged();
  assert.equal(dirname(path), stagingFolder());
  assert.match(basename(path), /^image-[0-9a-f]{32}\.png$/);
  assert.deepEqual(readFileSync(path), PNG);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(stagingFolder()).mode & 0o777, 0o700);
  assert.notEqual(staged(), path);
});

test("an image path is not taken for a message path, nor the other way", () => {
  const path = staged();
  assert.ok(isStagedImagePath(path));
  assert.equal(isStagedPath(path), false);
  assert.equal(isStagedImagePath("/home/me/shot.png"), false);
  assert.equal(isStagedImagePath(`${stagingFolder()}/../image-${"0".repeat(32)}.png`), false);
});

test("content that is not the type it claims, or over 20 MiB, is not written", () => {
  const spoofed = stageImage({ bytes: Buffer.from("text"), mimeType: "image/png" });
  assert.ok(!spoofed.ok);
  assert.equal(spoofed.reason, "unsupported");
  const big = Buffer.alloc(IMAGE_LIMITS.bytes + 1);
  PNG.copy(big);
  const over = stageImage({ bytes: big, mimeType: "image/png" });
  assert.ok(!over.ok);
  assert.equal(over.reason, "too-large");
});

test("cleaning removes images after a day", () => {
  const path = staged();
  const then = new Date(Date.now() - 25 * 3600_000);
  utimesSync(path, then, then);
  cleanStaged();
  assert.equal(existsSync(path), false);
});
