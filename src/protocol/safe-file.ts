import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, renameSync, type Stats, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedByUser } from "./wire.ts";

type Refusal = { ok: false; reason: "unsafe-file" | "too-large" | "unreadable" };
export type SafeRead = { ok: true; text: string } | Refusal;

/**
 * Opens a private regular file from a folder another process writes to, for reading and only while `use` runs:
 * never follows a link, refuses hard links and files of other users.
 */
export function withPrivateFile<T>(path: string, use: (fd: number, stat: Stats) => T): { ok: true; value: T } | Refusal {
  let fd: number;
  try {
    const before = lstatSync(path);
    if (before.isSymbolicLink() || !before.isFile()) return { ok: false, reason: "unsafe-file" };
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { ok: false, reason: code === "ELOOP" ? "unsafe-file" : "unreadable" };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || !ownedByUser(stat)) return { ok: false, reason: "unsafe-file" };
    return { ok: true, value: use(fd, stat) };
  } catch {
    return { ok: false, reason: "unreadable" };
  } finally {
    closeSync(fd);
  }
}

/** Reads a small private file whole: never more than `maxBytes` (+1 to detect overflow). */
export function readPrivateFile(path: string, maxBytes: number): SafeRead {
  const read = withPrivateFile(path, (fd, stat): SafeRead => {
    if (stat.size > maxBytes) return { ok: false, reason: "too-large" };
    const buffer = Buffer.alloc(maxBytes + 1);
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    if (length > maxBytes) return { ok: false, reason: "too-large" };
    return { ok: true, text: buffer.subarray(0, length).toString("utf8") };
  });
  return read.ok ? read.value : read;
}

/** Writes `<dir>/<id>.json`, private and whole or not at all. */
export function writeAtomically(dir: string, id: string, body: string): void {
  const temporary = join(dir, `.${randomUUID()}.tmp`);
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    try { writeFileSync(fd, body); } finally { closeSync(fd); }
    renameSync(temporary, join(dir, `${id}.json`));
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* already gone */ }
    throw error;
  }
}
