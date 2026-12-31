// Bounded local folder path input and completion for "Another folder…".
import { opendirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const MAX_SCAN_ENTRIES = 20_000;
export const MAX_SCAN_MS = 150;
export const MAX_MATCHES = 6;

export function expandHome(raw: string, home = homedir()): string {
  if (raw === "~") return home;
  if (raw.startsWith("~/")) return join(home, raw.slice(2));
  return raw;
}

export function resolveFolderInput(raw: string, baseDir: string, home = homedir()): string {
  const trimmed = raw.trim().replace(/^(['"])(.*)\1$/, "$2");
  const expanded = expandHome(trimmed, home);
  return isAbsolute(expanded) ? resolve(expanded) : resolve(baseDir, expanded);
}

export type FolderCheck =
  | { ok: true; path: string }
  | { ok: false; reason: string };

export function checkFolder(raw: string, baseDir: string, home = homedir()): FolderCheck {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: "Type a folder path." };
  const target = resolveFolderInput(trimmed, baseDir, home);
  try {
    const st = statSync(target);
    if (!st.isDirectory()) return { ok: false, reason: `Not a folder: ${trimmed}` };
    return { ok: true, path: target };
  } catch {
    return { ok: false, reason: `That folder does not exist: ${trimmed}` };
  }
}

export interface CompleteOptions {
  home?: string;
  maxScan?: number;
  maxMs?: number;
  maxMatches?: number;
}

export interface FolderCompletion {
  /** Directory being listed. */
  dir: string;
  /** Completion candidate paths (always trailing `/`), sorted, at most `maxMatches`. */
  matches: string[];
  /** Common prefix of the returned matches if any, using the user's input prefix style. */
  common: string | null;
  /** True when scanning hit `maxScan`/`maxMs` or more matches exist than `maxMatches`. */
  truncated: boolean;
}

/**
 * Bounded, folder-only completion for a typed path.
 * - Never reads file contents.
 * - Stops scanning after `maxScan` entries or `maxMs` ms so huge directories stay fast.
 * - Filters by name before inspecting symlinks/entry types.
 * - Includes dotfiles only when the typed prefix after the last `/` starts with `.`.
 * - Sorts all matched folder names alphabetically before slicing to `maxMatches`.
 */
export function completeFolders(raw: string, baseDir: string, options: CompleteOptions = {}): FolderCompletion {
  const home = options.home ?? homedir();
  const maxScan = options.maxScan ?? MAX_SCAN_ENTRIES;
  const maxMs = options.maxMs ?? MAX_SCAN_MS;
  const maxMatches = options.maxMatches ?? MAX_MATCHES;

  const bareHome = raw === "~";
  const isSlashEnd = raw.endsWith("/");
  const displayBase = bareHome ? "~/" : isSlashEnd ? raw : raw.slice(0, raw.lastIndexOf("/") + 1);
  const prefix = bareHome || isSlashEnd ? "" : raw.slice(raw.lastIndexOf("/") + 1);
  const showHidden = prefix.startsWith(".");

  const expandedDir = bareHome
    ? home
    : isSlashEnd
      ? expandHome(raw, home)
      : displayBase
        ? expandHome(displayBase, home)
        : baseDir;
  const dir = isAbsolute(expandedDir) ? resolve(expandedDir) : resolve(baseDir, expandedDir);

  const found: string[] = [];
  let scanned = 0;
  let truncated = false;
  const deadline = Date.now() + maxMs;
  let handle: ReturnType<typeof opendirSync> | null = null;
  try {
    handle = opendirSync(dir);
    let entry: ReturnType<typeof handle.readSync>;
    while ((entry = handle.readSync()) !== null) {
      if (scanned >= maxScan || Date.now() >= deadline) {
        truncated = true;
        break;
      }
      scanned++;
      const name = entry.name;
      if (!showHidden && name.startsWith(".")) continue;
      if (prefix && !name.startsWith(prefix)) continue;
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) {
        try {
          isDir = statSync(join(dir, name)).isDirectory();
        } catch {
          isDir = false;
        }
      }
      if (!isDir) continue;
      found.push(`${displayBase}${name}/`);
    }
  } catch {
    return { dir, matches: [], common: null, truncated: false };
  } finally {
    try { handle?.closeSync(); } catch { /* ignore */ }
  }

  found.sort((a, b) => a.localeCompare(b));
  if (found.length > maxMatches) truncated = true;
  const matches = found.slice(0, maxMatches);
  if (matches.length === 0) return { dir, matches: [], common: null, truncated };

  let common = matches[0]!;
  for (let i = 1; i < matches.length; i++) {
    const next = matches[i]!;
    let j = 0;
    while (j < common.length && j < next.length && common[j] === next[j]) j++;
    common = common.slice(0, j);
  }
  return { dir, matches, common: common.length > raw.length ? common : null, truncated };
}

/** Parent display helper for tests or hints. */
export function parentOf(p: string): string {
  return dirname(p);
}
