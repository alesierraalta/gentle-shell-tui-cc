// Exact repository name or path matching with no fuzzy fallback.
import { statSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { ownEnd, realPathOf } from "../command-center/places.ts";
import type { KnownRepo } from "./repos.ts";

export type MatchResult =
  | { ok: true; repo: KnownRepo }
  | { ok: false; reason: "ambiguous"; candidates: string[] }
  | { ok: false; reason: "none"; candidates: string[]; more?: number };

const MAX_CLOSEST = 8;

export function normalizeRepoName(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/g, "");
}

function isExistingDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function expandHome(input: string, home: string): string | null {
  if (input === "~") return home;
  if (input.startsWith("~/")) return join(home, input.slice(2));
  if (isAbsolute(input)) return input;
  return null;
}

function closestNames(query: string, repos: readonly KnownRepo[]): { candidates: string[]; more: number } {
  const q = normalizeRepoName(query);
  const allSorted = repos.map((r) => r.label).sort((a, b) => a.localeCompare(b));
  if (!q) {
    return {
      candidates: allSorted.slice(0, MAX_CLOSEST),
      more: Math.max(0, allSorted.length - MAX_CLOSEST),
    };
  }
  const scored = repos
    .map((repo) => {
      const n = normalizeRepoName(repo.name);
      let score = 0;
      if (n.includes(q) || q.includes(n)) score = 2;
      else if (n.slice(0, 3) === q.slice(0, 3) && q.length >= 2) score = 1;
      return { label: repo.label, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
  const pool = scored.length > 0 ? scored.map((item) => item.label) : allSorted;
  return {
    candidates: pool.slice(0, MAX_CLOSEST),
    more: Math.max(0, pool.length - MAX_CLOSEST),
  };
}

export function matchRepo(query: string, repos: readonly KnownRepo[], home: string): MatchResult {
  const trimmed = query.trim();
  if (!trimmed) {
    const { candidates, more } = closestNames("", repos);
    return { ok: false, reason: "none", candidates, more };
  }

  const expanded = expandHome(trimmed, home);
  if (expanded !== null) {
    if (isExistingDir(expanded)) {
      const path = realPathOf(expanded);
      const name = basename(path) || path;
      return { ok: true, repo: { path, name, label: name } };
    }
    const { candidates, more } = closestNames(basename(expanded), repos);
    return { ok: false, reason: "none", candidates, more };
  }

  const target = normalizeRepoName(trimmed);
  const matches = repos.filter((repo) => normalizeRepoName(repo.name) === target);
  if (matches.length === 1) {
    return { ok: true, repo: matches[0]! };
  }
  if (matches.length > 1) {
    const candidates = matches.map((m) => {
      const others = matches.filter((o) => o !== m).map((o) => o.path);
      return `${m.name} (${ownEnd(m.path, others)})`;
    });
    return { ok: false, reason: "ambiguous", candidates };
  }

  const { candidates, more } = closestNames(trimmed, repos);
  return { ok: false, reason: "none", candidates, more };
}
