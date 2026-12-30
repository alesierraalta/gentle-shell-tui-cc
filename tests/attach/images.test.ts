import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findImageTokens, IMAGE_LIMITS, imageFromBytes, insertImageToken, keepNamed, namedImages, openImage, removeImageToken, sizeLabel, sniffImage, totalRefusal } from "../../src/attach/images.ts";
import { tempDir } from "../protocol/fixtures.ts";
import { BMP, PNG, TIFF } from "./pictures.ts";

const dir = tempDir("pcc-images-");
const file = (name: string, bytes: Buffer | string) => { const path = join(dir, name); writeFileSync(path, bytes); return path; };
const refused = async (path: string) => { const result = await openImage(path); assert.ok(!result.ok); return result; };

test("the four formats are known by their content", () => {
  assert.equal(sniffImage(PNG), "image/png");
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(sniffImage(Buffer.from("GIF89a......")), "image/gif");
  assert.equal(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "image/webp");
  assert.equal(sniffImage(Buffer.from("hello")), undefined);
});

test("opening gives name, size, type and bytes, whatever the name says", async () => {
  const result = await openImage(file("shot.jpg", PNG));
  assert.deepEqual(result, { ok: true, image: { name: "shot.jpg", size: PNG.length, mimeType: "image/png", bytes: PNG } });
});

test("a text named like an image is refused", async () => {
  const result = await refused(file("spoofed.png", "not an image"));
  assert.equal(result.words, "spoofed.png is not a PNG, JPEG, GIF, WebP, BMP or TIFF image.");
});

test("a symbolic link is not followed", async () => {
  const link = join(dir, "link.png");
  symlinkSync(file("real.png", PNG), link);
  const result = await refused(link);
  assert.equal(result.reason, "unreadable");
  assert.equal(result.words, "Could not read link.png: it is a symbolic link");
});

test("a FIFO is refused without waiting for a writer", { timeout: 5000 }, async () => {
  const path = join(dir, "pipe.png");
  execFileSync("mkfifo", [path]);
  assert.equal((await refused(path)).words, "Could not read pipe.png: it is not a regular file");
});

test("a folder and a missing file are refused", async () => {
  mkdirSync(join(dir, "folder.png"));
  assert.equal((await refused(join(dir, "folder.png"))).words, "folder.png is a folder; attach files instead.");
  assert.equal((await refused(join(dir, "nothing.png"))).words, "Could not read nothing.png: No such file or directory");
});

test("20 MiB is taken and one byte more is not", async () => {
  const path = file("big.png", PNG);
  truncateSync(path, IMAGE_LIMITS.bytes);
  assert.ok((await openImage(path)).ok);
  truncateSync(path, IMAGE_LIMITS.bytes + 1);
  const result = await refused(path);
  assert.equal(result.reason, "too-large");
  assert.equal(result.words, "big.png is 20.0 MB; images must be 20 MB or smaller.");
});

test("32 MiB together is taken and one byte more is not", () => {
  const half = { size: IMAGE_LIMITS.totalBytes / 2 };
  assert.equal(totalRefusal([half, half]), undefined);
  assert.deepEqual(totalRefusal([half, half, { size: 1 }]), { reason: "total", words: "Images must be 32 MB or smaller together." });
});

test("BMP and TIFF become PNG with Pi's converter", async () => {
  for (const bytes of [BMP, TIFF]) {
    const result = await imageFromBytes("copy", bytes);
    assert.ok(result.ok);
    assert.equal(result.image.mimeType, "image/png");
    assert.equal(sniffImage(result.image.bytes), "image/png");
    assert.equal(result.image.size, result.image.bytes.length);
  }
});

test("a BMP that cannot be converted is refused", async () => {
  const result = await imageFromBytes("copy.bmp", BMP, async () => null);
  assert.ok(!result.ok);
  assert.equal(result.words, "copy.bmp is not a PNG, JPEG, GIF, WebP, BMP or TIFF image.");
});

test("sizes are written as GPUI writes them", () => {
  assert.equal(sizeLabel(12), "12 B");
  assert.equal(sizeLabel(2048), "2.0 KB");
  assert.equal(sizeLabel(1024 * 1024 - 1), "1.0 MB");
});

test("a token is inserted at the cursor, spaced from the word before", () => {
  assert.deepEqual(insertImageToken("see", 3, 1), { text: "see [Image #1]", cursor: 14 });
  assert.deepEqual(insertImageToken("a  b", 2, 2), { text: "a [Image #2] b", cursor: 12 });
});

test("tokens are found in both spellings", () => {
  assert.deepEqual(findImageTokens("[Image #2] [Image#1] [Image #] [image #3]").map((t) => t.number), [2, 1]);
});

test("only the images a text still names are listed", () => {
  assert.deepEqual(namedImages("[Image #3] and [Image #1] [Image #1] [Image #9]", 3), [1, 3]);
});

test("a deleted token drops its image and the rest are renumbered", () => {
  assert.deepEqual(keepNamed("a [Image #3] b [Image #1]", ["one", "two", "three"]), { text: "a [Image #2] b [Image #1]", images: ["one", "three"] });
});

test("removing an image takes its token and one space", () => {
  assert.equal(removeImageToken("a [Image #1] b [Image #2]", 1), "a b [Image #1]");
});
