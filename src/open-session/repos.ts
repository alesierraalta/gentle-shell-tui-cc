// Known repositories on this machine from live sessions and saved Pi session headers.
import { existsSync, readdirSync, readSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { ownEnd, realPathOf } from "../shared/paths.ts";
import type { SessionView } from "../protocol/index.ts";
import { withPrivateFile } from "../protocol/safe-file.ts";

export interface KnownRepo {
  path: string;
  name: string;
  label: string;
}

export interface ListReposOptions {
  machine: string;
  home?: string;
  sessions: readonly SessionView[];
  listSaved: (signal?: AbortSignal) => Promise<readonly { cwd: string }[] | { dirs: readonly { cwd: string }[]; incomplete: boolean }>;
  listWorkspaceFolders?: (signal?: AbortSignal) => Promise<string[]>;
  maxRepos?: number;
  timeoutMs?: number;
}

export interface ListReposResult {
  repos: KnownRepo[];
  incomplete: boolean;
}

const DEFAULT_MAX_REPOS = 200;
const DEFAULT_TIMEOUT_MS = 2000;
const MAX_GIT_WALK_DEPTH = 20;
const MAX_HEADER_BYTES = 4096;
const MAX_HEADER_TRIES = 3;

function isExistingDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Walks up from `folder` looking for a `.git` file or directory.
 * For git worktrees, `.git` is a file in the worktree root, so worktrees stay distinct places.
 * Never walks up into `home` so a home directory that is itself a Git repo doesn't swallow loose folders.
 * Returns `folder` itself if no `.git` is found within `MAX_GIT_WALK_DEPTH`.
 */
export function findGitRoot(folder: string, home?: string): string {
  const homeResolved = home ? realPathOf(resolve(home)) : null;
  let current = realPathOf(resolve(folder));
  for (let i = 0; i < MAX_GIT_WALK_DEPTH; i++) {
    if (homeResolved && current === homeResolved) return folder;
    if (existsSync(`${current}/.git`)) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return folder;
}

function readSessionHeaderCwd(filePath: string): string | null {
  const read = withPrivateFile(filePath, (fd): string | null => {
    const buffer = Buffer.alloc(MAX_HEADER_BYTES);
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    if (length <= 0) return null;
    const text = buffer.subarray(0, length).toString("utf8");
    const newline = text.indexOf("\n");
    const line = newline >= 0 ? text.slice(0, newline) : text;
    try {
      const parsed = JSON.parse(line) as { type?: unknown; cwd?: unknown };
      return parsed?.type === "session" && typeof parsed.cwd === "string" && parsed.cwd ? parsed.cwd : null;
    } catch {
      return null;
    }
  });
  return read.ok ? read.value : null;
}

export interface SavedSessionDirsResult {
  dirs: Array<{ cwd: string }>;
  incomplete: boolean;
}

/**
 * Reads only the first line (session header) of the newest `.jsonl` file in each project folder
 * under `sessionsDir`, newest folders first, bounded in count and time, using safe-file rules.
 * Ties on mtime are broken by later file name. If the newest file has no valid header, tries up to 3.
 */
export function listSavedSessionDirs(
  sessionsDir: string,
  options: { maxDirs?: number; timeoutMs?: number } = {},
): SavedSessionDirsResult {
  const maxDirs = options.maxDirs ?? DEFAULT_MAX_REPOS;
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  const entries: Array<{ name: string; mtimeMs: number }> = [];
  try {
    for (const dirent of readdirSync(sessionsDir, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const full = join(sessionsDir, dirent.name);
      try {
        entries.push({ name: full, mtimeMs: statSync(full).mtimeMs });
      } catch {
        // skip unreadable folder
      }
    }
  } catch {
    return { dirs: [], incomplete: false };
  }

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  const dirs: Array<{ cwd: string }> = [];
  let incomplete = false;

  for (const dir of entries) {
    if (dirs.length >= maxDirs || Date.now() > deadline) {
      incomplete = true;
      break;
    }
    const files: Array<{ name: string; path: string; mtimeMs: number }> = [];
    try {
      for (const file of readdirSync(dir.name, { withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
        const fullFile = join(dir.name, file.name);
        try {
          files.push({ name: file.name, path: fullFile, mtimeMs: statSync(fullFile).mtimeMs });
        } catch {
          // skip unreadable file
        }
      }
    } catch {
      continue;
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
    for (const file of files.slice(0, MAX_HEADER_TRIES)) {
      const cwd = readSessionHeaderCwd(file.path);
      if (cwd) {
        dirs.push({ cwd });
        break;
      }
    }
  }

  return { dirs, incomplete };
}

export async function listKnownRepos(options: ListReposOptions): Promise<ListReposResult> {
  const maxRepos = options.maxRepos ?? DEFAULT_MAX_REPOS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  const seen = new Set<string>();
  const repos: KnownRepo[] = [];
  let incomplete = false;

  const add = (raw: string | undefined): void => {
    if (!raw) return;
    if (Date.now() > deadline) {
      incomplete = true;
      return;
    }
    if (!isExistingDir(raw)) return;
    const root = findGitRoot(raw, options.home);
    const key = realPathOf(root);
    if (seen.has(key)) return;
    if (repos.length >= maxRepos) {
      incomplete = true;
      return;
    }
    seen.add(key);
    const name = basename(key) || key;
    repos.push({ path: key, name, label: name });
  };

  for (const s of options.sessions) {
    if (s.machine && s.machine !== options.machine) continue;
    add(s.project?.cwd);
  }

  if (options.listWorkspaceFolders && repos.length < maxRepos && Date.now() <= deadline) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
    try {
      const folders = await options.listWorkspaceFolders(controller.signal);
      for (const folder of folders) {
        add(folder);
      }
    } catch {
      incomplete = true;
    } finally {
      clearTimeout(timer);
    }
  } else if (options.listWorkspaceFolders && Date.now() > deadline) {
    incomplete = true;
  }

  if (repos.length < maxRepos && Date.now() <= deadline) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
    try {
      const saved = await options.listSaved(controller.signal);
      const list = Array.isArray(saved) ? saved : (saved as { dirs: readonly { cwd: string }[]; incomplete: boolean }).dirs;
      if (!Array.isArray(saved) && (saved as { incomplete: boolean }).incomplete) {
        incomplete = true;
      }
      for (const info of list) {
        add(info.cwd);
      }
    } catch {
      incomplete = true;
    } finally {
      clearTimeout(timer);
    }
  } else if (Date.now() > deadline) {
    incomplete = true;
  }

  const byName = new Map<string, KnownRepo[]>();
  for (const repo of repos) {
    const group = byName.get(repo.name);
    if (group) group.push(repo);
    else byName.set(repo.name, [repo]);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    for (const repo of group) {
      const others = group.filter((other) => other !== repo).map((other) => other.path);
      repo.label = `${repo.name} (${ownEnd(repo.path, others)})`;
    }
  }

  repos.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()) || a.path.localeCompare(b.path));
  return { repos, incomplete };
}
