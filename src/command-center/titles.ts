// As GPUI: a session without a name is titled by the first line of its first prompt.
import { readSync } from "node:fs";
import { withoutBlock } from "../attach/files.ts";
import { withPrivateFile } from "../protocol/safe-file.ts";
import { WAKE } from "../protocol/transcripts.ts";
import type { SessionView } from "../protocol/types.ts";
import { sanitizeText } from "../shared/sanitize.ts";
import { oneLine } from "./text.ts";

/** Pi writes its whole system prompt first, so the first prompt can be far in; no transcript is read past this. */
const HEAD_MOST = 1024 * 1024;
const PIECE = 64 * 1024;
const TITLE_CHARS = 48;

/** How far a file was read without finding the first prompt, and its title once that is settled. */
interface Head { read: number; title?: string | null }

/** Undefined for a line that is not the first prompt; null for a first prompt that gives no title. */
function titleIn(line: string): string | null | undefined {
  let message: { role?: unknown; content?: unknown } | undefined;
  try { message = JSON.parse(line)?.message; } catch { return undefined; }
  if (message?.role !== "user") return undefined;
  const { content } = message;
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.find((block) => typeof block?.text === "string")?.text : undefined;
  if (typeof text === "string" && WAKE.test(text)) return undefined;
  const [first, ...more] = withoutBlock(String(text ?? "").trim()).split("\n");
  if (!first) return undefined;
  const named = oneLine(sanitizeText(first, Number.MAX_SAFE_INTEGER));
  // A skill or another block Pi wrote is no title.
  if (!named || named.startsWith("<")) return null;
  const chars = [...named];
  return chars.length > TITLE_CHARS ? `${chars.slice(0, TITLE_CHARS).join("")}…` : more.length ? `${named} …` : named;
}

/** Reads on from where it got to; a line still being written is read again next time. */
function readOn(path: string, head: Head): void {
  withPrivateFile(path, (fd) => {
    const piece = Buffer.alloc(PIECE);
    let held: Buffer[] = [];
    for (let at = head.read; at < HEAD_MOST;) {
      const got = readSync(fd, piece, 0, Math.min(PIECE, HEAD_MOST - at), at);
      if (got === 0) {
        head.title = titleIn(Buffer.concat(held).toString("utf8"));
        return;
      }
      let from = 0;
      for (let end = piece.indexOf(10); end >= 0 && end < got; end = piece.indexOf(10, from)) {
        head.title = titleIn(Buffer.concat([...held, piece.subarray(from, end)]).toString("utf8"));
        if (head.title !== undefined) return;
        held = [];
        from = end + 1;
        head.read = at + from;
      }
      if (from < got) held.push(Buffer.from(piece.subarray(from, got)));
      at += got;
    }
    head.title = null;
  });
}

/** Names the unnamed sessions of this machine; `file` is where a session's transcript is. */
export function createFirstPromptTitles(file: (id: string, cwd: string) => string | null): (sessions: SessionView[]) => SessionView[] {
  const heads = new Map<string, Head>();
  return (sessions) => sessions.map((s) => {
    if (s.name) return s;
    let head = heads.get(s.id);
    if (head?.title === undefined) {
      const path = file(s.id, s.project.cwd);
      if (path) {
        if (!head) heads.set(s.id, head = { read: 0 });
        readOn(path, head);
      }
    }
    return head?.title ? { ...s, name: head.title } : s;
  });
}
