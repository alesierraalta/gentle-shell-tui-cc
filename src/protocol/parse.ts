// Shared by the desktop and tower readers: defensive value access and the safe folder scan.
import { lstatSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { sanitizeText } from "../shared/sanitize.ts";
import { readPrivateFile } from "./safe-file.ts";
import type { Capabilities, ReadResult, SessionView, SkippedFile, SkipReason } from "./types.ts";
import { FEED_LIMITS, ownedByUser } from "./wire.ts";

export type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj | undefined => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined);
export const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
export const num = (v: unknown, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
export const numOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const text = (v: unknown, max: number = FEED_LIMITS.text) => sanitizeText(v, max);
export const textOrNull = (v: unknown, max?: number) => text(v, max) || null;

/** Placeholder until the caller, who can see every channel, derives the real ones. */
export const NO_CAPABILITIES: Capabilities = { sendMessage: false, answerQuestion: false, cancelSubagent: false, abortTurn: false };

export type Built = { session: SessionView } | { reason: SkipReason };

/** Whether a folder of `chain` is a link, no directory, or another user's. Throws when one is missing. */
export const unsafeFolder = (chain: string[]) => chain.some((folder) => {
  const stat = lstatSync(folder);
  return !stat.isDirectory() || stat.isSymbolicLink() || !ownedByUser(stat);
});

/** Over the limit, the files written last are read: a live session keeps writing its own. */
function newest(dir: string, names: string[], limit: number): string[] {
  if (names.length <= limit) return names;
  const written = (name: string) => { try { return lstatSync(join(dir, name)).mtimeMs; } catch { return 0; } };
  return names.map((name) => ({ name, at: written(name) })).sort((a, b) => b.at - a.at).slice(0, limit).map((f) => f.name);
}

/**
 * Reads every `*.json` of the last folder of `chain`. Each folder of the chain must be a real directory of this
 * user, or nothing is read. A file that cannot be trusted or used becomes a `skipped` entry; nothing here throws.
 */
export function readFolder(chain: string[], maxBytes: number, source: SkippedFile["source"], build: (value: unknown, name: string) => Built): ReadResult {
  const dir = chain[chain.length - 1]!;
  const sessions: SessionView[] = [];
  const skipped: SkippedFile[] = [];
  let names: string[];
  try {
    if (unsafeFolder(chain)) return { sessions, skipped: [{ file: sanitizeText(basename(dir), 200), reason: "unsafe-directory", source }] };
    names = readdirSync(dir).filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort();
    const unread = names.length - FEED_LIMITS.entries;
    if (unread > 0) skipped.push({ file: `${unread} older files`, reason: "over-limit", source });
    names = newest(dir, names, FEED_LIMITS.entries);
  } catch {
    return { sessions, skipped };
  }
  for (const name of names) {
    const skip = (reason: SkipReason) => skipped.push({ file: sanitizeText(name, 200), reason, source });
    try {
      const read = readPrivateFile(join(dir, name), maxBytes);
      if (!read.ok) { skip(read.reason); continue; }
      let value: unknown;
      try { value = JSON.parse(read.text); } catch { skip("corrupt"); continue; }
      const built = build(value, name);
      if ("reason" in built) skip(built.reason);
      else sessions.push(built.session);
    } catch {
      skip("unreadable");
    }
  }
  return { sessions, skipped };
}
