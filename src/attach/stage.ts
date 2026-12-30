// A text too long to send goes into a private file, and the session is told to read it. Images go there too.
// An agent may read it late (a queued message, a resumed session), so a file stays for a day.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ACTION_LIMITS, ownedByUser, TOWER_LIMITS } from "../protocol/wire.ts";
import type { ImagePiece } from "../remote/wire.ts";
import { sanitizeText } from "../shared/sanitize.ts";
import { IMAGE_LIMITS, type ImageMime, sniffImage } from "./images.ts";

export interface Limit { chars: number; bytes: number }

/** Room left in an action file for what goes around the text. */
const ENVELOPE = 1024;
export const LIMITS: { feed: Limit; tower: Limit } = {
  feed: { chars: ACTION_LIMITS.prompt, bytes: ACTION_LIMITS.bytes - ENVELOPE },
  tower: { chars: TOWER_LIMITS.message, bytes: TOWER_LIMITS.actionBytes - ENVELOPE },
};
export const STAGE_BYTES = 1024 * 1024;
export const STAGE_KEEP_MS = 24 * 60 * 60 * 1000;
export const TOO_LARGE = "This message is too large and wasn't sent: it goes over 1 MiB. It is still here: shorten it.";

export type Staged = { ok: true; path: string; message: string } | { ok: false; reason: "too-large" | "unavailable" | "old-helper"; words: string };

const NAME = /^(message-[0-9a-f]{32}\.md|image-[0-9a-f]{32}\.(png|jpg|gif|webp))$/;
const EXTENSIONS: Record<ImageMime, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

const SAFE_PREFIX = /^[A-Za-z0-9._\-\/:\\]+$/;
const STAGED_TAIL = /[\\/]pi-command-center-messages(?:-\d+)?[\\/]message-[0-9a-f]{32}\.md$/;
const IMAGE_TAIL = /[\\/]pi-command-center-messages(?:-\d+)?[\\/]image-[0-9a-f]{32}\.(?:png|jpg|gif|webp)$/;

/** A path another machine may name: of a file made this way, with nothing in it that could say more than where. */
export function isStagedPath(path: string): boolean {
  return namesStaged(path, STAGED_TAIL);
}

/** The same, for an image's copy. */
export function isStagedImagePath(path: string): boolean {
  return namesStaged(path, IMAGE_TAIL);
}

function namesStaged(path: string, tail: RegExp): boolean {
  if (path.length > 512 || !/^([A-Za-z]:)?[\\/]/.test(path) || /[\\/]\.\.?[\\/]/.test(path)) return false;
  const match = tail.exec(path);
  if (!match) return false;
  const prefix = path.slice(0, match.index);
  return prefix === "" || SAFE_PREFIX.test(prefix);
}

/** Whether `sendAction` would refuse this text for its size. */
export function needsStaging(text: string, limit: Limit): boolean {
  const sent = text.replace(/\r\n/g, "\n");
  return sent.length > limit.chars || Buffer.byteLength(JSON.stringify(sent)) > limit.bytes;
}

export function stagingFolder(): string {
  const uid = process.getuid?.();
  return join(resolve(tmpdir()), `pi-command-center-messages${uid === undefined ? "" : `-${uid}`}`);
}

export function shortMessage(path: string): string {
  return `My whole message is in the file "${path}": read all of it before you do anything.`;
}

/** A real folder of this user that no one else can open: never a link. */
function privateFolder(folder: string): boolean {
  const stat = lstatSync(folder);
  return stat.isDirectory() && ownedByUser(stat) && (process.platform === "win32" || (stat.mode & 0o077) === 0);
}

/** Removes the files made here that are older than a day. Never throws. */
export function cleanStaged(): void {
  try {
    const folder = stagingFolder();
    if (!privateFolder(folder)) return;
    for (const name of readdirSync(folder)) {
      if (!NAME.test(name)) continue;
      try {
        const path = join(folder, name);
        const stat = lstatSync(path);
        if (stat.isFile() && ownedByUser(stat) && Date.now() - stat.mtimeMs > STAGE_KEEP_MS) unlinkSync(path);
      } catch { /* another process got there first */ }
    }
  } catch { /* cleaning can wait for the next time */ }
}

/** A new file of this user alone, in the private folder. Throws when it cannot be done safely. */
function writePrivate(kind: "message" | "image", extension: string, body: Buffer): string {
  const folder = stagingFolder();
  try {
    mkdirSync(folder, { mode: 0o700 });
    // The umask may have taken bits of the owner's away.
    chmodSync(folder, 0o700);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (!privateFolder(folder)) throw new Error(`${folder} is not a private folder of yours.`);
  const path = join(folder, `${kind}-${randomBytes(16).toString("hex")}.${extension}`);
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    try {
      fchmodSync(fd, 0o600);
      writeFileSync(fd, body);
    } finally { closeSync(fd); }
  } catch (error) {
    try { unlinkSync(path); } catch { /* the clean-up will */ }
    throw error;
  }
  if (!(kind === "message" ? isStagedPath : isStagedImagePath)(path)) {
    try { unlinkSync(path); } catch { /* best effort */ }
    throw new Error("The staging path is not safe.");
  }
  return path;
}

export function stage(text: string): Staged {
  const body = Buffer.from(text, "utf8");
  if (body.length > STAGE_BYTES) return { ok: false, reason: "too-large", words: TOO_LARGE };
  cleanStaged();
  try {
    const path = writePrivate("message", "md", body);
    return { ok: true, path, message: shortMessage(path) };
  } catch (error) {
    return { ok: false, reason: "unavailable", words: `The message couldn't be saved to a file. It is still here. ${sanitizeText((error as Error).message, 400)}` };
  }
}

export type StagedImage = { ok: true; path: string } | { ok: false; reason: "unsupported" | "too-large" | "unavailable" | "old-helper"; words: string };

/** A private copy of an image: what is sent is never the user's own file. */
export function stageImage({ bytes, mimeType }: { bytes: Buffer; mimeType: ImageMime }): StagedImage {
  if (bytes.length > IMAGE_LIMITS.bytes) return { ok: false, reason: "too-large", words: "Images must be 20 MB or smaller." };
  if (sniffImage(bytes) !== mimeType) return { ok: false, reason: "unsupported", words: "The image is not a PNG, JPEG, GIF or WebP file of the type it says." };
  cleanStaged();
  try {
    return { ok: true, path: writePrivate("image", EXTENSIONS[mimeType], bytes) };
  } catch (error) {
    return { ok: false, reason: "unavailable", words: `The image couldn't be saved to a file. ${sanitizeText((error as Error).message, 400)}` };
  }
}

/** How long an upload may wait for its next piece. */
export const UPLOAD_IDLE_MS = 60_000;
const UPLOADS = 8;

export type PieceResult = { status: "more" } | { status: "done"; path: string } | { status: "refused"; code: string; message: string };

/**
 * Puts images back together from `piece`s already checked by `imagePiece`. An unfinished one is only held in
 * memory, so it is gone with the process; nothing is written until it is whole and right.
 */
export function createImageUploads() {
  const open = new Map<string, { first: ImagePiece; parts: Buffer[]; timer: NodeJS.Timeout }>();
  const drop = (upload: string) => {
    clearTimeout(open.get(upload)?.timer);
    open.delete(upload);
  };
  const refuse = (upload: string, code: string, message: string): PieceResult => {
    drop(upload);
    return { status: "refused", code, message };
  };
  return {
    piece(piece: ImagePiece): PieceResult {
      const { upload, index, total, size, sha256, mimeType } = piece;
      let held = open.get(upload);
      const first = held?.first;
      const follows = first
        ? index === held!.parts.length && total === first.total && size === first.size && sha256 === first.sha256 && mimeType === first.mimeType
        : index === 0;
      if (!follows) return refuse(upload, "image_pieces", "A piece of the image is missing, repeated or out of order");
      if (!held) {
        const waiting = [...open.values()].reduce((sum, u) => sum + u.first.size, 0);
        if (open.size >= UPLOADS || waiting + size > IMAGE_LIMITS.totalBytes) return refuse(upload, "images_too_large", "Too many images are on their way");
        held = { first: piece, parts: [], timer: setTimeout(() => drop(upload), UPLOAD_IDLE_MS) };
        held.timer.unref();
        open.set(upload, held);
      } else held.timer.refresh();
      held.parts.push(Buffer.from(piece.data, "base64"));
      if (held.parts.length < total) return { status: "more" };
      const bytes = Buffer.concat(held.parts);
      drop(upload);
      if (createHash("sha256").update(bytes).digest("hex") !== sha256) return refuse(upload, "image_checksum", "The image did not arrive whole");
      const staged = stageImage({ bytes, mimeType });
      return staged.ok ? { status: "done", path: staged.path } : refuse(upload, staged.reason === "unsupported" ? "image_type" : "image_unsaved", staged.words);
    },
  };
}
