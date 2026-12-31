// Known local places where a new session can start, deduplicated by real path and told apart as GPUI's tell_apart.
import { statSync } from "node:fs";
import { basename } from "node:path";
import type { SessionView } from "../protocol/index.ts";
import { ownEnd, realPathOf } from "../shared/paths.ts";
import { sanitizeText } from "../shared/sanitize.ts";
import { oneLine } from "./text.ts";

const clean = (text: string): string => oneLine(sanitizeText(text, Number.MAX_SAFE_INTEGER));

/** The shown name of a folder path: clean base name, else clean path, else "this folder". */
export function placeName(path: string): string {
  return clean(basename(path)) || clean(path) || "this folder";
}

export { ownEnd, realPathOf };

export interface Place {
  path: string;
  name: string;
}

const isDir = (path: string): boolean => {
  try { return statSync(path).isDirectory(); } catch { return false; }
};

/**
 * Known places on this machine: `cwd` first, then `chosen`, then this machine's sessions' `project.cwd`
 * and optional `extraFolders` (e.g. Herdr workspace folders) in a stable order.
 * Sessions from other machines are excluded; missing `extraFolders` are omitted.
 */
export function listPlaces(
  cwd: string,
  sessions: readonly SessionView[],
  machine: string,
  realPath: (path: string) => string = realPathOf,
  chosen?: string | null,
  extraFolders?: readonly string[],
): Place[] {
  const seen = new Set<string>();
  const add = (raw: string, into: Place[]): void => {
    if (!raw) return;
    const key = realPath(raw);
    if (seen.has(key)) return;
    seen.add(key);
    const name = placeName(raw);
    into.push({ path: raw, name });
  };

  const own: Place[] = [];
  add(cwd, own);
  if (chosen) add(chosen, own);

  const rest: Place[] = [];
  for (const s of sessions) {
    if (s.machine && s.machine !== machine) continue;
    add(s.project.cwd, rest);
  }
  if (extraFolders) {
    for (const folder of extraFolders) {
      if (folder && isDir(folder)) add(folder, rest);
    }
  }
  rest.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.path.localeCompare(b.path));

  const all = [...own, ...rest];
  const byName = new Map<string, Place[]>();
  for (const place of all) {
    const group = byName.get(place.name);
    if (group) group.push(place);
    else byName.set(place.name, [place]);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    for (const place of group) {
      const others = group.filter((other) => other !== place).map((other) => other.path);
      place.name = `${place.name} (${clean(ownEnd(place.path, others))})`;
    }
    const after = new Map<string, Place[]>();
    for (const place of group) {
      const g = after.get(place.name);
      if (g) g.push(place);
      else after.set(place.name, [place]);
    }
    for (const dup of after.values()) {
      if (dup.length < 2) continue;
      for (const place of dup) place.name = `${place.name} (${clean(place.path)})`;
    }
  }
  return all;
}
