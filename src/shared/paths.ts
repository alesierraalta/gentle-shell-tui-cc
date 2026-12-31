// Path helpers with zero UI or terminal dependencies.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

/** Real path when the folder exists; resolved path otherwise so gone folders still deduplicate stably. */
export function realPathOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * The shortest trailing path segment(s) of `at` that none of `others` share as a path-boundary suffix;
 * all of `at` when none. Mirrors GPUI's `own_end`.
 */
export function ownEnd(at: string, others: readonly string[]): string {
  const parts: string[] = [];
  for (let i = at.length - 1; i >= 0; i--) {
    if (at[i] === "/") parts.push(at.slice(i + 1));
  }
  return (
    parts.find((end) => {
      if (!end) return false;
      return !others.some((other) => {
        if (!other.endsWith(end)) return false;
        const rest = other.slice(0, other.length - end.length);
        return rest === "" || rest.endsWith("/");
      });
    }) ?? at
  );
}
