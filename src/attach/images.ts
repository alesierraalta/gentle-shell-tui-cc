// Images to be sent with a message: opened, known by their content, bounded, and named in the text as `[Image #N]`.
// The remote helper imports this too, so Pi is only loaded when a picture has to be converted.
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { sanitizeText } from "../shared/sanitize.ts";

export type ImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";
export const IMAGE_MIMES: readonly ImageMime[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const IMAGE_LIMITS = { bytes: 20 * 1024 * 1024, totalBytes: 32 * 1024 * 1024 } as const;

export interface Image { name: string; size: number; mimeType: ImageMime; bytes: Buffer }
export interface ImageRefusal { ok: false; reason: "missing" | "folder" | "unreadable" | "unsupported" | "too-large"; words: string }
export type ImageResult = { ok: true; image: Image } | ImageRefusal;
/** A BMP or TIFF as PNG, or null when it cannot be done. */
export type ToPng = (bytes: Buffer, mimeType: string) => Promise<Buffer | null>;

const starts = (bytes: Buffer, magic: string, at = 0) => bytes.subarray(at, at + magic.length).toString("latin1") === magic;

export function sniffImage(bytes: Buffer): ImageMime | undefined {
  if (starts(bytes, "\x89PNG\r\n\x1a\n")) return "image/png";
  if (starts(bytes, "\xff\xd8\xff")) return "image/jpeg";
  if (starts(bytes, "GIF87a") || starts(bytes, "GIF89a")) return "image/gif";
  if (starts(bytes, "RIFF") && starts(bytes, "WEBP", 8)) return "image/webp";
  return undefined;
}

function sniffForeign(bytes: Buffer): "image/bmp" | "image/tiff" | undefined {
  if (starts(bytes, "BM") && starts(bytes, "\0\0\0\0", 6)) return "image/bmp";
  if (starts(bytes, "II*\0") || starts(bytes, "MM\0*")) return "image/tiff";
  return undefined;
}

const piToPng: ToPng = async (bytes, mimeType) => {
  const { convertToPng } = await import("@earendil-works/pi-coding-agent");
  const png = await convertToPng(bytes.toString("base64"), mimeType);
  return png ? Buffer.from(png.data, "base64") : null;
};

const unsupported = (name: string): ImageRefusal => ({ ok: false, reason: "unsupported", words: `${name} is not a PNG, JPEG, GIF, WebP, BMP or TIFF image.` });
const tooLarge = (name: string, size: number): ImageRefusal => ({ ok: false, reason: "too-large", words: `${name} is ${(size / (1024 * 1024)).toFixed(1)} MB; images must be 20 MB or smaller.` });

export async function imageFromBytes(name: string, bytes: Buffer, toPng: ToPng = piToPng): Promise<ImageResult> {
  const foreign = sniffForeign(bytes);
  if (foreign) {
    if (bytes.length > IMAGE_LIMITS.bytes) return tooLarge(name, bytes.length);
    let png: Buffer | null = null;
    try { png = await toPng(bytes, foreign); } catch { /* refused below */ }
    if (!png) return unsupported(name);
    bytes = png;
  }
  const mimeType = sniffImage(bytes);
  if (!mimeType) return unsupported(name);
  if (bytes.length > IMAGE_LIMITS.bytes) return tooLarge(name, bytes.length);
  return { ok: true, image: { name, size: bytes.length, mimeType, bytes } };
}

/** Opens `path` once, never through a final symbolic link and never waiting on a FIFO: what is checked is what is read. */
export async function openImage(path: string, toPng?: ToPng, named = path): Promise<ImageResult> {
  const name = sanitizeText(basename(named).replace(/[\t\n]+/g, " "), 4096);
  const unreadable = (why: string): ImageRefusal => ({ ok: false, reason: "unreadable", words: `Could not read ${name}: ${why}` });
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, reason: "missing", words: `Could not read ${name}: No such file or directory` };
    return unreadable(code === "ELOOP" ? "it is a symbolic link" : "it can't be opened for reading");
  }
  let bytes: Buffer;
  try {
    const stat = fstatSync(fd);
    if (stat.isDirectory()) return { ok: false, reason: "folder", words: `${name} is a folder; attach files instead.` };
    if (!stat.isFile()) return unreadable("it is not a regular file");
    if (stat.size > IMAGE_LIMITS.bytes) return tooLarge(name, stat.size);
    bytes = Buffer.alloc(stat.size);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, length);
      if (read === 0) break;
      length += read;
    }
    bytes = bytes.subarray(0, length);
  } catch {
    return unreadable("it can't be read");
  } finally {
    closeSync(fd);
  }
  return imageFromBytes(name, bytes, toPng);
}

/** As `openImage`, for a path the user named: a symbolic link is followed, since only our copy of the image is ever sent. */
export async function openNamedImage(path: string, toPng?: ToPng): Promise<ImageResult> {
  let real = path;
  try { real = realpathSync(path); } catch { /* openImage says why */ }
  return openImage(real, toPng, path);
}

/** Why these images can't go in one message, or undefined. */
export function totalRefusal(images: ReadonlyArray<{ size: number }>): { reason: "total"; words: string } | undefined {
  const total = images.reduce((sum, image) => sum + image.size, 0);
  return total > IMAGE_LIMITS.totalBytes ? { reason: "total", words: "Images must be 32 MB or smaller together." } : undefined;
}

/** As GPUI writes a size on a tile. */
export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = (bytes / 1024).toFixed(1);
  if (bytes < 1024 * 1024 && kilobytes !== "1024.0") return `${kilobytes} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The token of the N-th image, counting from 1. */
export const imageToken = (n: number) => `[Image #${n}]`;

export function findImageTokens(text: string): Array<{ start: number; end: number; number: number }> {
  return [...text.matchAll(/\[Image ?#(\d+)\]/g)].map((m) => ({ start: m.index, end: m.index + m[0].length, number: Number(m[1]) }));
}

export function insertImageToken(text: string, cursor: number, n: number): { text: string; cursor: number } {
  const before = text.slice(0, cursor);
  const token = `${before === "" || /\s$/.test(before) ? "" : " "}${imageToken(n)}`;
  return { text: before + token + text.slice(cursor), cursor: cursor + token.length };
}

/** The numbers of the `count` images that still have a token, ascending, each once. */
export function namedImages(text: string, count: number): number[] {
  const numbers = findImageTokens(text).map((t) => t.number).filter((n) => n >= 1 && n <= count);
  return [...new Set(numbers)].sort((a, b) => a - b);
}

function rewrite(text: string, change: (n: number) => number | null): string {
  let out = "";
  let last = 0;
  for (const { start, end, number } of findImageTokens(text)) {
    out += text.slice(last, start);
    last = end;
    const to = change(number);
    if (to === null) {
      // One adjoining space goes with the token.
      if (text[last] === " ") last++;
      else if (out.endsWith(" ")) out = out.slice(0, -1);
    } else out += to === number ? text.slice(start, end) : imageToken(to);
  }
  return out + text.slice(last);
}

/** The text once the image `removed` is taken away: its token goes and later ones move down. */
export const removeImageToken = (text: string, removed: number) => rewrite(text, (n) => (n === removed ? null : n > removed ? n - 1 : n));

/** Drops the images whose token was deleted and renumbers the rest. */
export function keepNamed<T>(text: string, images: readonly T[]): { text: string; images: T[] } {
  const kept = namedImages(text, images.length);
  return {
    text: rewrite(text, (n) => (kept.includes(n) ? kept.indexOf(n) + 1 : n)),
    images: kept.map((n) => images[n - 1]!),
  };
}
