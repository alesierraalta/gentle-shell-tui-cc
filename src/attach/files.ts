// Attached files: the paths a terminal pastes when files are dropped, and what goes with the message. Only their metadata is looked at.
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { sanitizeText } from "../shared/sanitize.ts";

const PREFIX = /^(\/|~\/|file:\/\/)/;
const SPACE = /\s/;

/** The words that may be paths, unquoted as a shell would. */
function* candidates(text: string): Generator<{ word: string; quoted: boolean; start: number; end: number; path: boolean }> {
  let at = 0;
  while (at < text.length) {
    if (SPACE.test(text[at]!)) { at++; continue; }
    const first = text[at]!;
    // A quote opens a path only when a path follows and it closes: an apostrophe in a sentence does neither.
    const quoted = (first === "'" || first === '"') && PREFIX.test(text.slice(at + 1, at + 8)) && text.indexOf(first, at + 1) !== -1;
    const path = quoted || PREFIX.test(text.slice(at, at + 7));
    const start = at;
    let word = "";
    let quote = "";
    for (; at < text.length; at++) {
      const c = text[at]!;
      if (quote) {
        if (c === quote) quote = "";
        else if (quote === '"' && c === "\\" && '"\\$`'.includes(text[at + 1] ?? " ")) word += text[++at];
        else word += c;
      } else if (SPACE.test(c)) break;
      else if (quoted && (c === "'" || c === '"')) quote = c;
      else if (path && c === "\\" && at + 1 < text.length) word += text[++at];
      else word += c;
    }
    yield { word, quoted, start, end: at, path };
  }
}

function pathOf(word: string, quoted: boolean): string | undefined {
  if (word.startsWith("file://")) {
    const rest = word.slice("file://".length).replace(/^localhost(?=\/)/, "");
    if (!rest.startsWith("/")) return undefined;
    try { return decodeURIComponent(rest); } catch { return undefined; }
  }
  if (word.startsWith("~/")) return join(homedir(), word.slice(2));
  // One part and no quotes is how a slash command looks; two slashes, a comment or an address.
  if (!word.startsWith("/") || word.startsWith("//") || (!quoted && !word.includes("/", 1))) return undefined;
  return word;
}

const shown = (path: string) => sanitizeText(path.replace(/[\t\n]+/g, " "), 4096);

/** The paths a paste is made of, each with the text that names it; null when it holds anything else. */
export function droppedPaths(text: string): Array<{ path: string; raw: string }> | null {
  const whole = text.trim();
  // A name with spaces can be pasted with nothing around it.
  if (PREFIX.test(whole) && !whole.includes("\n")) {
    const path = pathOf(whole, true);
    try { if (path !== undefined && statSync(path).isFile()) return [{ path, raw: whole }]; } catch { /* several words */ }
  }
  const found: Array<{ path: string; raw: string }> = [];
  for (const { word, quoted, start, end, path: named } of candidates(text)) {
    const path = named ? pathOf(word, quoted) : undefined;
    if (path === undefined) return null;
    found.push({ path, raw: text.slice(start, end) });
  }
  return found.length ? found : null;
}

/** A file that goes with the message by its path, as GPUI's: the agent reads it, cc never does. */
export interface AttachedFile { path: string; canonical: string; name: string; bytes: number; modified: number }

/** The file at `path` as an attachment, or GPUI's words for why it can't be one. */
export function attachedFile(path: string): { ok: true; file: AttachedFile } | { ok: false; words: string } {
  const name = shown(basename(path));
  // The block names one file per line.
  if (/[\n\r\v\f\u0085\u2028\u2029]/.test(path)) return { ok: false, words: `${name} has a line break in its path; rename it to attach it.` };
  if (/\p{Cc}/u.test(path)) return { ok: false, words: `${name} has a control character in its path; rename it to attach it.` };
  try {
    const stat = statSync(path);
    if (stat.isDirectory()) return { ok: false, words: `${name} is a folder; attach files instead.` };
    if (!stat.isFile()) return { ok: false, words: `Could not read ${name}: it is not a regular file` };
    accessSync(path, constants.R_OK);
    return { ok: true, file: { path, canonical: realpathSync(path), name, bytes: stat.size, modified: stat.mtimeMs } };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { ok: false, words: `Could not read ${name}: ${code === "ENOENT" ? "No such file or directory" : "it can't be opened for reading"}` };
  }
}

const BLOCK = "Attached files:";

/** GPUI's `with_files`: the text, then one path a line, relative inside the session's folder; alone when there is no text. */
export function withFiles(text: string, files: readonly AttachedFile[], cwd: string): string {
  if (!files.length) return text;
  const lines = files.map(({ path }) => {
    const inside = cwd ? relative(cwd, path) : path;
    return `- ${inside && !inside.startsWith("..") && !isAbsolute(inside) ? inside : path}`;
  });
  const block = `${BLOCK}\n${lines.join("\n")}`;
  return text.trim() === "" ? block : `${text}\n\n${block}`;
}

/** A sent message in a few words: what was written, else the names of its files. */
export function withoutBlock(text: string): string {
  const at = text.startsWith(`${BLOCK}\n`) ? 0 : text.lastIndexOf(`\n\n${BLOCK}\n`);
  if (at < 0) return text;
  return at > 0 ? text.slice(0, at) : text.split("\n").slice(1).map((line) => basename(line.slice(2))).join(", ");
}
