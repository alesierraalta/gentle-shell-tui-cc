import { watch as fsWatch } from "node:fs";
import { answersDir } from "../answers/spool.ts";
import type { SourceDirs } from "./sessions.ts";
import { sessionsDir } from "./wire.ts";

export interface WatchOptions {
  /** Changes within this long of the first one are reported together. Default 150 ms. */
  debounceMs?: number;
  /** Slow fallback: re-check (and re-attach a missing watch) this often. Default 5 s. */
  pollMs?: number;
  /** Replaces `fs.watch` (tests). Calls `onChange` on any change; returns its closer. */
  watch?: (dir: string, onChange: () => void) => () => void;
}

function watchFolder(dir: string, onChange: () => void): () => void {
  const watcher = fsWatch(dir, { persistent: false }, () => onChange());
  const close = () => { try { watcher.close(); } catch { /* already closed */ } };
  // A dead watcher degrades to the polling fallback.
  watcher.on("error", close);
  return close;
}

/**
 * Calls `onChange` (debounced) when the sessions folder changes, and on a slow poll since liveness changes
 * without any file change. The poll also attaches the watch when the folder appears later.
 * Returns the dispose function: it closes the watcher, the poll and any pending debounce.
 */
export function watchSessions(agentDir: string, onChange: () => void, options: WatchOptions = {}): () => void {
  return watchFolders([sessionsDir(agentDir)], onChange, options);
}

/** `watchSessions` over both sources: the desktop feed folder and the tower hub, either of which may be absent. */
export function watchAllSessions(dirs: SourceDirs, onChange: () => void, options: WatchOptions = {}): () => void {
  return watchFolders([...(dirs.agentDir === null ? [] : [sessionsDir(dirs.agentDir), answersDir(dirs.agentDir)]), ...(dirs.hubDir === null ? [] : [dirs.hubDir])], onChange, options);
}

function watchFolders(dirs: string[], onChange: () => void, options: WatchOptions): () => void {
  const debounceMs = options.debounceMs ?? 150;
  const pollMs = options.pollMs ?? 5000;
  const open = options.watch ?? watchFolder;
  let disposed = false;
  const closers = new Map<string, () => void>();
  let pending: ReturnType<typeof setTimeout> | undefined;

  const fire = () => {
    pending = undefined;
    // A throwing listener must not become an uncaught exception inside a timer.
    try { if (!disposed) onChange(); } catch { /* the listener's problem */ }
  };
  const schedule = () => {
    // Not pushed back by later changes: constant writes would postpone it forever.
    if (disposed || pending !== undefined) return;
    pending = setTimeout(fire, debounceMs);
  };
  const attach = () => {
    for (const dir of dirs) {
      if (closers.has(dir) || disposed) continue;
      try { closers.set(dir, open(dir, schedule)); } catch { /* not there yet: the poll retries */ }
    }
  };

  attach();
  const poll = setInterval(() => { attach(); schedule(); }, pollMs);

  return () => {
    if (disposed) return;
    disposed = true;
    clearInterval(poll);
    if (pending !== undefined) clearTimeout(pending);
    pending = undefined;
    for (const close of closers.values()) { try { close(); } catch { /* already closed */ } }
    closers.clear();
  };
}
