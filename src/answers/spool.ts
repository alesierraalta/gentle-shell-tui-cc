// The private folder a session and its Command Center share, under `<agentDir>/desktop/pi-command-center-answers`:
// inside gentle-pi's desktop folder so its guard keeps the agent's own tools out; gentle-pi reads none of it.
// `<session>.json` says which question is open, `<session>/inbox` takes the answer, `<session>/outbox` says how it went.
import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { withPrivateFile, readPrivateFile } from "../protocol/safe-file.ts";
import { feedName, ownedByUser } from "../protocol/wire.ts";

export const NOTE_SCHEMA = "pi-command-center.question/v1";
export const REQUEST_SCHEMA = "pi-command-center.answer/v1";
export const REPLY_SCHEMA = "pi-command-center.answer-result/v1";
export const SPOOL_LIMITS = { noteBytes: 128 * 1024, requestBytes: 32 * 1024, replyBytes: 4096, preview: 16_000, ageMs: 60_000, waiting: 16 } as const;

const FOLDER = ["desktop", "pi-command-center-answers"];

export const answersDir = (agentDir: string) => join(agentDir, ...FOLDER);
export const notePath = (agentDir: string, sessionId: string) => join(answersDir(agentDir), `${feedName(sessionId)}.json`);
export const sessionDir = (agentDir: string, sessionId: string) => join(answersDir(agentDir), feedName(sessionId));

const shared = (mode: number) => process.platform !== "win32" && (mode & 0o077) !== 0;

function privateDir(path: string): boolean {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink() && ownedByUser(stat) && !shared(stat.mode);
  } catch { return false; }
}

/** Every folder from ours down to `inside` of the answers folder; with `make`, creating what is missing. */
export const privateChain = (agentDir: string, inside: string[] = [], make = false) => privateFolders(agentDir, [...FOLDER, ...inside], make);

/** Every folder of `names` under `root`, each private; with `make`, creating what is missing. */
export function privateFolders(root: string, names: string[], make = false): boolean {
  let path = root;
  for (const name of names) {
    path = join(path, name);
    if (make) { try { mkdirSync(path, { mode: 0o700 }); } catch { /* there already, checked next */ } }
    if (!privateDir(path)) return false;
  }
  return true;
}

export type Spooled = Record<string, unknown>;

export type SpooledRead = { ok: true; value: Spooled } | { ok: false; reason: "unsafe-file" | "too-large" | "unreadable" | "damaged" };

/** A regular file of this user that is neither linked nor open to others. */
export function isPrivate(path: string): boolean {
  const file = withPrivateFile(path, (_fd, stat) => !shared(stat.mode));
  return file.ok && file.value;
}

/** `readSpooled`, saying why not. */
export function readSpooledFile(path: string, maxBytes: number): SpooledRead {
  const private_ = withPrivateFile(path, (_fd, stat) => !shared(stat.mode));
  if (!private_.ok) return private_;
  if (!private_.value) return { ok: false, reason: "unsafe-file" };
  const read = readPrivateFile(path, maxBytes);
  if (!read.ok) return read;
  try {
    const value: unknown = JSON.parse(read.text);
    // SAFETY: a non-null, non-array object; every field is still checked where it is read.
    if (value !== null && typeof value === "object" && !Array.isArray(value)) return { ok: true, value: value as Spooled };
  } catch { /* damaged */ }
  return { ok: false, reason: "damaged" };
}

/** The JSON object of a file only this user can reach and has not linked, or undefined. */
export function readSpooled(path: string, maxBytes: number): Spooled | undefined {
  const read = readSpooledFile(path, maxBytes);
  return read.ok ? read.value : undefined;
}
