// Line building shared by the Command Center views. Foreign text is already free of control sequences, but it
// still holds newlines and tabs, which would break a line's width.
import { sanitizeText } from "../shared/sanitize.ts";
import { decodePrintableKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Theme, ThemeBg } from "@earendil-works/pi-coding-agent";
import type { ActivityState, SubagentView } from "../protocol/index.ts";

export type Paint = Pick<Theme, "fg" | "bold"> & Partial<Pick<Theme, "bg" | "getBgAnsi" | "getFgAnsi">>;

/** Background roles from Pi's theme; themes or mocks without a background render with no fill. */
export const SURFACE = {
  card: "toolPendingBg",
  chosen: "selectedBg",
  subagent: "toolPendingBg",
  action: "selectedBg",
  find: "toolPendingBg",
} as const satisfies Record<string, ThemeBg>;

/** Return the theme's ANSI background escape for `role`, or `""` when unavailable. */
export function bgAnsi(paint: Paint, role: ThemeBg): string {
  if (!paint.getBgAnsi) return "";
  try { return paint.getBgAnsi(role) || ""; } catch { return ""; }
}

/** Paint `text` on `role`, re-applying the background after inner resets so no cell stays half-painted. */
export function onBg(paint: Paint, role: ThemeBg, text: string, restore = "\x1b[49m"): string {
  const ansi = bgAnsi(paint, role);
  if (!ansi) return text;
  const filled = text.replace(/\x1b\[(0|49)m/g, (m) => `${m}${ansi}`);
  return `${ansi}${filled}${restore}`;
}

export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
/** GPUI's `without_marks`: a text without its Markdown marks. An underscore inside a word is part of it. */
export function withoutMarks(text: string): string {
  return text
    // Fences, rules and the line under a table's head.
    .replace(/^[ \t]*(?:```.*|~~~.*|[-*_|: \t]{3,})$/gm, "")
    .replace(/^[ \t]*(?:(?:>|#{1,6}|[-*+])[ \t]+)+/gm, "")
    .replace(/^[ \t]*\||\|[ \t]*$/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|~~|`/g, "")
    .replace(/\*(\S(?:[^*\n]*\S)?)\*/g, "$1")
    .replace(/(^|[\s(])_(\S[^_\n]*)_($|[\s).,;:!?])/gm, "$1$2$3");
}
/** A message as one line: what a light, an arrow, a card and the last line have. */
export const letterText = (text: string) => oneLine(withoutMarks(sanitizeText(text, Number.MAX_SAFE_INTEGER)));
/** Exactly `width` columns: clipped with an ellipsis, or padded. */
export const fit = (text: string, width: number) => truncateToWidth(text, Math.max(0, width), "…", true);
/** Something a person can see: not only spaces, invisible characters or the empty Braille cell. */
export const readable = (text: string) => /[^\s\p{Default_Ignorable_Code_Point}\u2800]/u.test(text);
// Controls and bidi overrides: they reorder or restyle what is read before it is sent.
const UNWANTED = /[\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;
const pasted = (text: string) => text
  // As the editor does: some terminals hand a paste's control keys over as CSI-u, the newline among them.
  .replace(/\x1b\[(\d+);5u/g, (all, code) => (/[a-z]/i.test(String.fromCharCode(Number(code))) ? String.fromCharCode(Number(code) & 31) : all))
  .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
  .replace(UNWANTED, "");

/** Input data without the characters that must never be typed or pasted; empty when nothing is left of it. Keys pass. */
export function typed(data: string): string {
  if (/^[\x00-\x1f\x7f]$/.test(data)) return data;
  if (data.startsWith("\x1b") && !data.startsWith("\x1b[200~")) return decodePrintableKey(data)?.match(UNWANTED) ? "" : data;
  return data.split(/(\x1b\[20[01]~)/).map((part, i) => (i % 2 ? part : pasted(part))).join("");
}

export const graphemes = (text: string) => Array.from(new Intl.Segmenter().segment(text), (part) => part.segment);

/** The last whole words of a text that fit in `width`, or the end of its last word when that alone does not fit. */
function lastWords(text: string, width: number): string {
  const words = oneLine(text).split(" ");
  let end = words.pop() ?? "";
  while (words.length > 0 && visibleWidth(`${words.at(-1)} ${end}`) <= width) end = `${words.pop()} ${end}`;
  if (visibleWidth(end) <= width) return end;
  const cells = graphemes(end);
  let from = cells.length;
  for (let room = width; from > 0 && visibleWidth(cells[from - 1]!) <= room; from--) room -= visibleWidth(cells[from - 1]!);
  return cells.slice(from).join("");
}
/** `lines`, the wrapped `text`, in `most` at most: where they do not fit, its start, an ellipsis and its last words. */
export function bothEnds(lines: string[], text: string, width: number, most: number): string[] {
  if (lines.length <= most) return lines;
  if (most > 1) return [...lines.slice(0, most - 2), `${fit(lines[most - 2]!, width - 1).trimEnd()}…`, lastWords(text, width)];
  const start = truncateToWidth(oneLine(text), Math.floor(width / 2), "");
  return [`${start}…${lastWords(text, width - 1 - visibleWidth(start))}`];
}
export type Run = { text: string; mark: boolean };
/** A command as rows that give it back exactly: cut by character, nothing dropped, and what would not show is marked. */
export function exactRows(command: string, width: number): Run[][] {
  const lines = command.split("\n");
  const ended = lines.length > 1 && lines.at(-1) === "";
  if (ended) lines.pop();
  return lines.flatMap((line, at) => {
    const cells = graphemes(line);
    if (at < lines.length - 1 || ended) cells.push("\n");
    const rows: string[][] = [[]];
    let used = 0;
    for (const cell of cells) {
      const wide = cell === "\t" || cell === "\n" ? 1 : visibleWidth(cell);
      if (used + wide > width && used > 0) { rows.push([]); used = 0; }
      rows.at(-1)!.push(cell);
      used += wide;
    }
    let i = 0;
    return rows.map((row) => row.reduce<Run[]>((runs, cell, n) => {
      const lone = cells[i - 1]?.[0] !== " " && cells[i + 1]?.[0] !== " " && n > 0 && n < row.length - 1 && i < line.length;
      i++;
      const shown = cell === "\n" ? "⏎" : cell === "\t" ? "→" : cell[0] === " " && !lone ? `·${cell.slice(1)}` : cell;
      const mark = shown !== cell;
      const last = runs.at(-1);
      if (last?.mark === mark) last.text += shown;
      else runs.push({ text: shown, mark });
      return runs;
    }, []));
  });
}
export const wrap = (text: string, width: number) => text.split("\n").flatMap((line) => wrapTextWithAnsi(oneLine(line), Math.max(1, width)));

/** The top edge of a box with its title on it; the title leaves room for both corners. */
export const titled = (title: string, width: number, line: (text: string) => string, left: string, rule: string, right: string) =>
  `${line(left + rule)}${title}${line(rule.repeat(Math.max(0, width - 3 - visibleWidth(title))) + right)}`;

/** `HH:MM`, with the day when it is not today; dashes when the source gave no usable time. */
export function clock(at: number | null, now = Date.now()): string {
  const date = new Date(at ?? Number.NaN);
  if (Number.isNaN(date.getTime())) return "--:--";
  const two = (n: number) => String(n).padStart(2, "0");
  const time = `${two(date.getHours())}:${two(date.getMinutes())}`;
  return date.toDateString() === new Date(now).toDateString() ? time : `${two(date.getMonth() + 1)}-${two(date.getDate())} ${time}`;
}

// Colour roles: one meaning per theme token on this screen, and every colour on it comes from here.
// attention warning (needs you) · working accent · done success · failure error · link mdLink (between sessions)
// chosen border (selected, or being typed into) · edge borderMuted · titles and body text (titles in bold) · secondary muted · hint dim
export const ROLE = {
  attention: "warning", working: "accent", done: "success", failure: "error", link: "mdLink", reply: "borderAccent",
  chosen: "border", edge: "borderMuted", text: "text", secondary: "muted", hint: "dim",
} as const;

// Words as GPUI names them: `blocked` needs the user. It has no state for one nobody can tell: that is idle.
const STATES = {
  working: [ROLE.working, "●", "working"], waiting: [ROLE.working, "◆", "working"], blocked: [ROLE.attention, "■", "needs you"],
  idle: [ROLE.secondary, "○", "idle"], unknown: [ROLE.secondary, "○", "idle"],
} as const satisfies Record<ActivityState, readonly [string, string, string]>;

/** `faded` is the other half of a pulse: only the mark's colour changes. */
/** The last argument is what `detail.ts` still passes; nothing says how long ago anything was. */
export function stateMark(paint: Paint, state: ActivityState, subagents = 0, faded = false, _since?: number): string {
  // As GPUI: once its own turn is over, running subagents are what it says.
  const over = subagents > 0 && (state === "waiting" || state === "idle");
  const [color, mark, words] = STATES[over ? "waiting" : state];
  const said = over ? `${subagents} subagent${subagents === 1 ? "" : "s"} working` : words;
  return faded ? `${paint.fg(ROLE.hint, mark)} ${paint.fg(color, said)}` : paint.fg(color, `${mark} ${said}`);
}

/** Traffic by its kind, which is also written out: only how it ended has a colour of its own. */
export const KIND_COLOR = { task: ROLE.link, message: ROLE.link, reply: ROLE.reply, query: ROLE.attention, result: ROLE.done, failure: ROLE.failure } as const;

/** Task and subagent states as gentle-pi names them; anything else is open. */
export function progressMark(paint: Paint, state: string): string {
  if (state === "done" || state === "completed") return paint.fg(ROLE.done, "✓");
  if (state === "running" || state === "in_progress") return paint.fg(ROLE.working, "◐");
  if (state === "blocked") return paint.fg(ROLE.text, "⊘");
  if (state === "failed" || state === "timed_out") return paint.fg(ROLE.failure, "✗");
  if (state === "cancelled" || state === "dropped") return paint.fg(ROLE.hint, "✗");
  return paint.fg(ROLE.secondary, "○");
}

/** A subagent's state as a word, readable without its colour. */
export function agentWord({ state, running }: SubagentView): [(typeof ROLE)["working" | "done" | "failure" | "secondary"], string, string] {
  if (state === "done" || state === "completed") return [ROLE.done, "✓", "finished"];
  if (state === "running" || state === "in_progress") return [ROLE.working, "◐", "working"];
  if (state === "failed" || state === "timed_out") return [ROLE.failure, "✗", "failed"];
  if (state === "cancelled" || state === "dropped") return [ROLE.secondary, "✗", "stopped"];
  return [ROLE.secondary, "○", running ? "waiting" : oneLine(state)];
}
