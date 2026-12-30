// Read-only text panes: one session in full, the traffic of all, and the help.
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { Markdown, type MarkdownTheme, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { QuestionPart, QuestionView, SessionView, SkippedFile, SubagentView } from "../protocol/index.ts";
import { isTurn, lastWordsOf, nameOf, needsYou, projectOf, subagentNames, titleOf, toDoOf, waitOf } from "./fleet.ts";
import { sessionKey } from "../protocol/sessions.ts";
import { SPOOL_LIMITS } from "../answers/spool.ts";
import { noticeRows } from "./notices.ts";
import { FAILED_WORD, failedListRows, failedOf, failureRows, subagentSections } from "./outcomes.ts";
import { linksOf, pageOf, type Resource, resourcesOf } from "./resources.ts";
import { type SummaryRow, summaryRows } from "./summary.ts";
import { agentWord, bgAnsi, exactRows, fit, graphemes, onBg, oneLine, type Paint, progressMark, readable, stateMark, SURFACE, wrap, ROLE } from "./text.ts";

/** Answerable from here, and with something to answer with. */
export const canAnswer = ({ question, capabilities, unreachable }: SessionView, step = 0) => {
  if (question === null || unreachable || !(capabilities.answerQuestion || (question.full === true && capabilities.answerFull === true))) return false;
  if (question.kind === "prompt" && (!question.answerable || question.full === true || question.remoteKind !== "tool_permission" || !question.digest || !question.actionText || !readable(question.actionText) || !question.allowedOptions?.length)) return false;
  const part = question.parts[step] ?? question;
  return readable(part.question) && (part.options.length > 0 || part.custom);
};
export const awayOf = (s: SessionView) => `${oneLine(s.machine ?? "its machine")} is not reachable`;
export const ownTerminal = (s: SessionView) => (s.unreachable ? `${awayOf(s)}; it cannot be answered from here` : `Answer it in ${fit(nameOf(s), 24).trimEnd()}'s own terminal`);

// GPUI's labels, in its order, and how much of each it shows before "Show more".
const ABOUT = [
  ["happening", "What is happening"], ["done", "What was done"], ["risk", "What can go wrong"],
  ["recommendation", "What it recommends"], ["ifUnanswered", "If you don’t answer"],
] as const;
/** As GPUI's "what it last said" before "Show more". */
const NEWS_MOST = 3;
const RESOURCES_MOST = 5;
const SAID_MOST = 12;

/** What the agent said about a question, by label; the parts it did not give are absent. */
export const aboutOf = (part: QuestionPart | undefined): Array<[label: string, said: string]> =>
  ABOUT.flatMap(([key, label]) => {
    const said = part?.context?.[key];
    return said ? [[label, said] as [string, string]] : [];
  });

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const placeOf = (s: SessionView, machine: string) => (s.machine && s.machine !== machine ? `${oneLine(s.machine)} · ${projectOf(s)}` : projectOf(s));

export const yoloOf = (s: SessionView) => s.permission?.yolo === true || s.permission?.mode === "yolo" || s.permission?.mode === "super-yolo";

/**
 * The line under the message box when nothing else is to be said, as GPUI's `totalsLine`: how many sessions are in
 * each state that has any, in its order. One whose subagents work, works; one that stopped unseen has finished.
 * Nothing publishes failed or asleep, and one whose state nobody can tell rests as idle. Those out of reach come last.
 */
export function totalsLine(sessions: SessionView[], finished: (s: SessionView) => boolean, paint: Paint): string {
  const away = sessions.filter((s) => s.unreachable).length;
  const here = sessions.filter((s) => !s.unreachable);
  const asking = here.filter(needsYou);
  const rest = here.filter((s) => !needsYou(s));
  const failed = rest.filter((s) => failedOf(s) !== null);
  const unfailed = rest.filter((s) => failedOf(s) === null);
  const working = unfailed.filter((s) => s.state === "working" || s.state === "waiting").length;
  const done = unfailed.filter((s) => s.state !== "working" && s.state !== "waiting" && finished(s)).length;
  const idle = unfailed.length - working - done;
  const counts: Array<[number, string]> = [[asking.length, asking.length === 1 ? "needs you" : "need you"], [failed.length, FAILED_WORD], [working, "working"], [done, "finished"], [idle, "idle"], [away, "not reachable"]];
  const yolo = sessions.filter(yoloOf).length;
  return [
    ...counts.filter(([n]) => n > 0).map(([n, words]) => `${paint.bold(String(n))}${paint.fg(ROLE.secondary, ` ${words}`)}`),
    ...(yolo ? [paint.fg(ROLE.attention, `${yolo} without prompts`)] : []),
  ].join(paint.fg(ROLE.secondary, " · "));
}

/** The panel with nothing chosen: who waits for the user, numbered as the keys that open them, oldest first. */
export function needsLines(queue: SessionView[], sessions: SessionView[], width: number, room: number, paint: Paint, machine: string,
  news: { finished: SessionView[]; all: boolean; allFailed?: boolean; marks: Map<number, string> }): string[] {
  const hint = (text: string) => wrap(text, width).map((line) => paint.fg(ROLE.hint, line));
  const { finished, marks } = news;
  const failedRows = failedListRows(sessions, { paint, width, all: news.allFailed ? new Set(["all-failed"]) : new Set(), machine });
  const failed = (lines: string[], left: number): string[] => {
    if (!failedRows.length || left < 1) return lines;
    const out = [...lines, ...(left > 1 ? [""] : [])];
    const space = lines.length + left - out.length;
    for (const row of failedRows.slice(0, space)) {
      if (row.press) marks.set(out.length, row.press);
      out.push(row.line);
    }
    return out;
  };
  /** The finished ones under `lines`, as many as `left` rows take. */
  const told = (lines: string[], left: number): string[] => {
    if (!finished.length || left < 1) return lines;
    const out = [...lines, ...(left > 1 ? [""] : [])];
    out.push(paint.bold(fit(`${count(finished.length, "session", "sessions")} finished`, width).trimEnd()));
    let rows = Math.min(finished.length, news.all ? finished.length : NEWS_MOST, lines.length + left - out.length);
    if (rows < finished.length && rows > 0 && out.length + rows === lines.length + left) rows--;
    for (const s of finished.slice(0, rows)) {
      marks.set(out.length, sessionKey(s));
      out.push(`  ${fit(`${titleOf(s, sessions, 24)} · ${placeOf(s, machine)}`, width - 2).trimEnd()}`);
    }
    if (rows < finished.length && out.length < lines.length + left) {
      marks.set(out.length, "");
      out.push(paint.fg(ROLE.hint, fit(`  ${finished.length - rows} more`, width).trimEnd()));
    }
    return out;
  };
  const extra = (lines: string[], left: number): string[] => {
    const withFailed = failed(lines, left);
    return told(withFailed, lines.length + left - withFailed.length);
  };
  if (queue.length === 0) {
    const lines = extra([paint.bold("No session needs you")], room - 1);
    return [...lines, ...hint("Choose any session in the map to read what is going on there.")].slice(0, room);
  }
  const lines = [paint.bold(fit(`${count(queue.length, "session needs", "sessions need")} you`, width).trimEnd())];
  // A queue that fills the panel still leaves the line that says how many finished.
  const space = room - (finished.length || failedRows.length ? 1 : 0);
  const rows = queue.map((s, i) => {
    const title = titleOf(s, sessions, 24);
    const asked = s.question ? oneLine([s.question.header ? `${oneLine(s.question.header)}:` : "", s.question.question].join(" ")) : "";
    const badge = i < 9 ? paint.fg(ROLE.attention, paint.bold(String(i + 1))) : " ";
    const wrapped = wrap(asked || title, width - 3);
    const first = wrapped.slice(0, 2);
    if (wrapped.length > 2) first[1] = `${fit(first[1]!, width - 4).trimEnd()}…`;
    const wait = waitOf(s);
    const from = asked ? `${title} · ${placeOf(s, machine)}` : placeOf(s, machine);
    const under = wait ? `${paint.fg(ROLE.secondary, fit(from, width - 4 - wait.length))} ${paint.fg(ROLE.attention, wait)}` : paint.fg(ROLE.secondary, fit(from, width - 3).trimEnd());
    return [...first.map((line, n) => `${n ? " " : badge}  ${line}`), `   ${under}`];
  });
  for (const [i, row] of rows.entries()) {
    const left = rows.length - i - 1;
    // Room for the line that says how many are not shown; a tight panel cuts a row to its first line and its place.
    const fits = space - lines.length - (left ? 1 : 0);
    if (fits < Math.min(2, row.length)) {
      lines.push(paint.fg(ROLE.hint, `+ ${left + 1} more`));
      return extra(lines.slice(0, space), room - Math.min(lines.length, space));
    }
    const shown = row.length <= fits ? row : [row[0]!, row.at(-1)!];
    for (let n = 0; n < shown.length; n++) marks.set(lines.length + n, sessionKey(queue[i]!));
    lines.push(...shown);
  }
  const out = extra(lines, room - lines.length);
  const tail = ["", ...hint("Press its number to open one, or choose any other session in the map.")];
  return out.length + tail.length <= room ? [...out, ...tail] : out;
}

/** Something in the panel a click acts on, at line `y` of it. `commit` sends or stops. */
export interface Mark { y: number; x: number; width: number; id: string; commit?: boolean }
export interface Button { id: string; label: string; commit?: boolean }
export interface Panel {
  lines: string[];
  marks: Mark[];
  /** The lines that name what is asked. */
  head: [from: number, to: number];
  /** The lines of each option of the question. */
  options: Array<[from: number, to: number] | undefined>;
  /** The previews an answer would send, as drawn: all there, folded, or with its end lost on the way here. */
  previews: Map<number, "whole" | "folded" | "cut">;
  /** The lines of the answers to a several-part question, with the row that sends them. */
  review?: [from: number, to: number];
  /** The rows of the button that sends the marks, which tell them. */
  sends?: [from: number, to: number];
  /** What each `resource:` and `link:` press opens or copies: a web address or a file that exists here. */
  opens?: Record<string, Opening>;
}
export interface Opening { how: "open" | "copy"; at: string }
export interface PanelState {
  /** The rows the panel has: a question and an option are cut to fit them. */
  paint: Paint; width: number; room: number; machine: string; queue: SessionView[]; buttons: Button[];
  /** The option that has the keyboard. */
  option: number | null;
  /** Which part of the question is being answered, and its marks where it takes several. */
  step: number;
  marks: readonly number[];
  /** When all parts of a multi-part question are answered and awaiting final send. */
  review?: readonly { options?: number[]; text?: string }[];
  finished: boolean;
  /** The question being read, or `null` when there was none: what the session asks now never takes its place. */
  kept?: QuestionView | null;
  /** Something is written that could go as a message. */
  written?: boolean;
  /** The session shown is no longer there to act on; what is passed is the last that was seen. */
  gone?: "closed" | "moved" | "away";
  /** What more there is to say of a gone one, and the one press it may offer. */
  note?: string;
  again?: Button;
  loading?: boolean;
  /** The caller handles the `resource:` and `link:` presses. */
  opens?: boolean;
  /** The caller handles the `see-session` press. */
  see?: boolean;
  /** What was asked to show whole: `about`, `said`, `agents`, `resources`, `tasks`. */
  all: ReadonlySet<string>;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}[\s:|-]*$/;

/** The marks of Markdown taken off words that are shown as written. A glob such as `src/**` keeps its stars. */
export const bare = (text: string) => text.replace(/\*\*(?=\S)([^*\n]*[^*\s])\*\*/g, "$1").replace(/(?<![\/*\w])\*\*(?![\/*.])/g, "").replace(/`/g, "");
/** Without the last `**` that has no partner, leaving code as it is. */
function paired(line: string): string {
  const parts = line.split(/(`[^`]*`)/);
  if (parts.filter((_, i) => i % 2 === 0).join("").split("**").length % 2) return line;
  const at = parts.findLastIndex((part, i) => i % 2 === 0 && part.includes("**"));
  const mark = parts[at]!.lastIndexOf("**");
  parts[at] = parts[at]!.slice(0, mark) + parts[at]!.slice(mark + 2);
  return parts.join("");
}

/** Narrower than this a column is not read: each row becomes its own block. */
const COLUMN_MIN = 10;
const cellsOf = (row: string) => row.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim());

/** A session's words as Markdown at `width`. Code is clipped at the edge; a table is wrapped, or told row by row. */
export function proseLines(text: string, width: number, paint: Paint): string[] {
  const plain = (line: string) => line;
  const bold = (line: string) => paint.bold(line);
  const dim = (line: string) => paint.fg(ROLE.secondary, line);
  // No terminal hyperlinks: an address a session wrote is shown, never made clickable behind other words.
  const theme: MarkdownTheme = { resolveLink: () => undefined, heading: bold, link: plain, linkUrl: dim, code: dim, codeBlock: dim, codeBlockBorder: dim, quote: dim, quoteBorder: dim, hr: dim, listBullet: dim, bold, italic: plain, strikethrough: plain, underline: plain };
  const rendered = (source: string, at: number) => new Markdown(source, 0, 0, theme).render(at).map((line) => line.trimEnd());
  const clipped = (line: string) => truncateToWidth(line, width, "…");
  const out: string[] = [];
  let prose: string[] = [];
  /** Puts a block after what is there, one blank line between them. */
  const add = (lines: string[]) => {
    while (lines.length && !lines[0]) lines.shift();
    while (lines.length && !lines.at(-1)) lines.pop();
    if (lines.length) out.push(...(out.length ? [""] : []), ...lines);
  };
  const flush = () => { if (prose.length) add(rendered(prose.join("\n"), width)); prose = []; };
  const source = text.replace(/\t/g, "  ").split("\n");
  for (let i = 0; i < source.length; i++) {
    const line = source[i]!;
    const fence = FENCE.exec(line)?.[1];
    if (fence) {
      flush();
      const code: string[] = [];
      for (i++; i < source.length && !source[i]!.trimStart().startsWith(fence); i++) code.push(clipped(dim(source[i]!)));
      add(code);
    } else if (line.includes("|") && TABLE_RULE.test(source[i + 1] ?? "")) {
      flush();
      const table = [line];
      while (source[i + 1]?.includes("|")) table.push(source[++i]!);
      const names = cellsOf(line);
      if (width - 3 * names.length - 1 >= COLUMN_MIN * names.length) add(rendered(table.join("\n"), width).map(clipped));
      else add(table.slice(2).flatMap((row, n) => [...(n ? [""] : []), ...cellsOf(row).flatMap((cell, c) => rendered(c ? `${names[c] ?? ""}: ${cell}` : `**${bare(cell)}**`, width))]));
      // A rule with no heading over it, or stars with no partner, would show as written.
    } else if (!TABLE_RULE.test(line) || !line.includes("|")) prose.push(paired(line));
  }
  flush();
  return out;
}

/** An option's label and what it means, wrapped whole so nothing is confirmed unseen. */
function fitted(label: string, why: string, width: number, mark: number, _most: number): [string[], string[]] {
  const named = wrap(label, width - 6 - mark);
  const told = why ? wrap(why, width - 2) : [];
  return [named, told];
}

const ABOUT_MOST = 96;
/** A marked answer as told on the button: its number is what the list calls it. */
const MARK_WORDS = 16;
const TASKS_MOST = 7;
const AGENTS_MOST = 5;
const PREVIEW_LINES = 6;

const GONE = {
  closed: "This session closed.",
  moved: "Its tab shows another conversation now. Choose it again to write to that one.",
  away: "Its machine is out of reach.",
};
const KIND_MARK: Record<Resource["kind"], string> = { "Pull request": "⎇", Issue: "⊙", "Local page": "⌂", Page: "○", File: "≡" };

/** The question being read against what the session asks now: the same, one that waits no more, or one not gone to. */
export function standingOf({ question, unreachable }: SessionView, kept: QuestionView | null | undefined): "current" | "away" | "gone" | "new" {
  if (kept === undefined) return "current";
  if (kept === null) return question ? "new" : "current";
  if (unreachable) return "away";
  if (!question) return "gone";
  const same = kept.toolCallId !== null ? question.toolCallId === kept.toolCallId
    : question.toolCallId === null && question.question === kept.question && question.openedAt === kept.openedAt;
  return same ? "current" : "gone";
}

/** One row of a preview; `on`: it continues the row above, which was cut at the width. */
type PreviewRow = { text: string; on: boolean };

/** A preview's line as written, cut at the width and not by words; a wide letter goes whole to the next row. */
function previewRows(line: string, width: number): PreviewRow[] {
  const rows: PreviewRow[] = [{ text: "", on: false }];
  let used = 0;
  for (const cell of graphemes(line.trimEnd())) {
    const wide = visibleWidth(cell);
    if (used + wide > width && used > 0) { rows.push({ text: "", on: true }); used = 0; }
    rows.at(-1)!.text += cell;
    used += wide;
  }
  return rows;
}

/** An option's preview, its spaces and lines kept: the first few rows, until it is opened. */
function previewLines(preview: string, width: number, open: boolean): { lines: PreviewRow[]; long: boolean; state: "whole" | "folded" | "cut" } {
  const all = preview.replace(/\t/g, "  ").replace(/[^\P{Cc}\n]/gu, "").trimEnd().split(/[\n\u2028\u2029]/).flatMap((line) => previewRows(line, width));
  const long = all.length > PREVIEW_LINES;
  // One that filled what is read of it lost its end on the way here.
  const cut = preview.length >= SPOOL_LIMITS.preview - 1 && preview.endsWith("…");
  const state = cut ? "cut" : open || !long ? "whole" : "folded";
  if (open || !long) return { lines: all, long, state };
  const last = all[PREVIEW_LINES - 1]!;
  return { lines: [...all.slice(0, PREVIEW_LINES - 1), { ...last, text: `${previewRows(last.text, width - 1)[0]!.text.trimEnd()}…` }], long, state };
}

/** What a press on an address does. A file or a local page of another machine isn't here, so its address is copied. */
function openingOf({ kind, at }: Resource, s: SessionView, machine: string): Opening | undefined {
  const remote = Boolean(s.machine) && s.machine !== machine;
  if (remote) return { how: kind === "File" || kind === "Local page" ? "copy" : "open", at: kind === "File" && s.project.cwd ? resolve(s.project.cwd, at) : at };
  if (kind !== "File") return { how: "open", at };
  // A path that reads differently from what it is is not offered.
  if (/[\p{Cc}\p{Cf}]/u.test(at)) return undefined;
  const path = resolve(s.project.cwd ?? "/", at);
  try { return statSync(path).isFile() ? { how: "open", at: path } : undefined; } catch { return undefined; }
}

/** Where `url` is written in `lines`, whole: on one row, or running on over the next ones. */
function written(lines: string[], from: number, url: string): Array<{ y: number; x: number; width: number }> {
  const plain = lines.slice(from).map((line) => stripVTControlCharacters(line).trimEnd());
  for (let row = 0; row < plain.length; row++) {
    for (let start = plain[row]!.indexOf("http"); start >= 0; start = plain[row]!.indexOf("http", start + 1)) {
      const found: Array<{ y: number; x: number; width: number }> = [];
      let rest = url;
      for (let n = row, at = start; n < plain.length; n++, at = plain[n]?.search(/\S/) ?? 0) {
        const piece = plain[n]!.slice(at);
        const spot = { y: from + n, x: visibleWidth(plain[n]!.slice(0, at)) };
        if (piece.startsWith(rest)) {
          // What follows must end the address, or this is a longer one.
          if (/^[.,:;!?)\]]*($|[\s"'`<>(){}])/.test(piece.slice(rest.length))) return [...found, { ...spot, width: visibleWidth(rest) }];
          break;
        }
        if (!piece || !rest.startsWith(piece)) break;
        found.push({ ...spot, width: visibleWidth(piece) });
        rest = rest.slice(piece.length);
      }
    }
  }
  return [];
}

/** A subagent's task: what its session last sent it to do, in a line. */
/** `text` in at most `most` letters, as GPUI's `one_line`. */
export const cutTo = (text: string, most: number) => { const letters = [...oneLine(text)]; return letters.length > most ? `${letters.slice(0, most).join("")}…` : letters.join(""); };

export const taskOf = (s: SessionView, agent: SubagentView) => {
  const task = s.messages.findLast((m) => !isTurn(m) && m.subagent?.kind === "task" && m.subagent.direction === "to" && m.subagent.taskId === agent.id);
  return bare(oneLine(task?.text.trim().split("\n")[0] ?? ""));
};

function builder({ paint, width }: PanelState) {
  const panel: Panel = { lines: [], marks: [], head: [0, 0], options: [], previews: new Map() };
  const { lines, marks } = panel;
  const prose = (text: string, color: Parameters<Paint["fg"]>[0] = ROLE.text, indent = "") => { for (const line of wrap(text, width - indent.length)) lines.push(indent + paint.fg(color, line)); };
  /** A line that is a button. */
  const press = (line: string, id: string, commit?: boolean) => { marks.push({ y: lines.length, x: 0, width, id, ...(commit ? { commit } : {}) }); lines.push(line); };
  const between = (left: string, right: string) => `${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right)))}${right}`;
  const section = (title: string, note = "") => lines.push("", between(paint.fg(ROLE.hint, title.toUpperCase()), paint.fg(ROLE.secondary, note)));
  const buttons = (all: Button[]) => {
    if (!all.length) return;
    lines.push("");
    const filled = bgAnsi(paint, SURFACE.card) !== "";
    let row = "";
    for (const { id, label, commit } of all) {
      const plain = filled ? ` ${label} ` : label;
      const styled = filled ? onBg(paint, commit ? SURFACE.action : SURFACE.card, paint.bold(plain)) : paint.bold(plain);
      if (row && visibleWidth(row) + 2 + visibleWidth(plain) > width) { lines.push(row); row = ""; }
      const x = row ? visibleWidth(row) + 2 : 0;
      marks.push({ y: lines.length, x, width: visibleWidth(plain), id, ...(commit ? { commit } : {}) });
      row += `${row ? "  " : ""}${styled}`;
    }
    lines.push(row);
  };
  return { panel, lines, prose, press, between, section, buttons };
}

/** Where the chosen session stands among those that wait, and the way back to the list. */
function position(s: SessionView, state: PanelState, out: ReturnType<typeof builder>): void {
  const { paint, queue, width } = state;
  const place = state.gone ? -1 : queue.findIndex((other) => sessionKey(other) === sessionKey(s));
  const where = place < 0 ? "Context" : [`${place + 1} of ${queue.length} for you`, waitOf(s)].filter(Boolean).join(" · ");
  const back = queue.length > 1 ? `See all ${queue.length}` : "Close";
  const fits = visibleWidth(where) + visibleWidth(back) + 2 <= width;
  if (fits) out.panel.marks.push({ y: 0, x: width - visibleWidth(back), width: visibleWidth(back), id: "back" });
  out.lines.push(fits ? out.between(paint.fg(ROLE.secondary, where), paint.fg(ROLE.hint, back)) : paint.fg(ROLE.secondary, where), "");
}

/** The session's state in GPUI's words; one that needs the user says it by its question. */
function stateWords(s: SessionView, state: PanelState): string {
  const { paint } = state;
  if (s.unreachable) return paint.fg(ROLE.attention, "not reachable");
  if (needsYou(s)) return "";
  if (s.activeSubagents > 0 && (s.state === "idle" || s.state === "waiting")) return paint.fg(ROLE.working, s.activeSubagents === 1 ? "1 subagent working" : `${s.activeSubagents} subagents working`);
  if (s.state === "working") return paint.fg(ROLE.working, "working");
  if (state.finished) return paint.fg(ROLE.done, "finished");
  if (s.state === "idle") return paint.fg(ROLE.secondary, "idle");
  return stateMark(paint, s.state, s.activeSubagents, false, s.activeAt ?? s.updatedAt);
}

/** A chosen session, in GPUI's order: what it asks, the buttons, what it last said, its to-do, its subagents. */
export function sessionPanel(s: SessionView, sessions: SessionView[], state: PanelState): Panel {
  const out = builder(state);
  const { panel, lines, prose, press, between, section, buttons } = out;
  const { paint, width, all, machine } = state;
  position(s, state, out);
  const standing = state.gone ? "current" : standingOf(s, state.kept);
  // The question being read: one asked since is not shown until the user goes to it.
  const q = state.gone ? state.kept ?? s.question : standing === "new" ? null : standing === "current" ? s.question : state.kept!;
  // A kept question that waits no more has no answers to press or to read as offered.
  const offered = standing !== "gone";
  // One part at a time where it can be answered here; else all there is to read.
  const answerable = offered && !state.gone && canAnswer(s, state.step);
  const active = q ? (answerable ? q.parts[state.step] ?? q : q) : null;
  const isPermission = q?.remoteKind === "tool_permission" && Boolean(q.actionText);
  // A permission's header is the publisher's cut copy of the command, which is drawn whole below.
  const asked = active ? bare([active.header && !isPermission ? `${active.header}:` : "", active.question].filter(Boolean).join(" ")) : "";
  const allowedList = isPermission ? (q!.allowedOptions ?? []) : [];
  const allowed = isPermission ? new Set(allowedList) : null;
  const from = lines.length;
  // Lines that only look empty never take the place of the question. Always kept whole so it can be scrolled and read before sending.
  const whole = wrap(asked || nameOf(s), width).filter(readable);
  for (const line of whole) lines.push(paint.bold(line));
  if (isPermission) {
    for (const row of exactRows(q!.actionText!, Math.max(2, width))) {
      lines.push(row.map((run) => paint.fg(run.mark ? ROLE.hint : ROLE.text, run.text)).join(""));
    }
  }
  panel.head = [from, lines.length];
  prose(asked ? `${titleOf(s, sessions, 24)} · ${placeOf(s, machine)}` : placeOf(s, machine), ROLE.secondary);
  if (state.gone) {
    lines.push("");
    prose(GONE[state.gone], ROLE.attention);
    if (state.note) prose(state.note, ROLE.secondary);
    if (state.again) buttons([state.again]);
    return panel;
  }
  const failed = failureRows(s, state);
  if (failed.length) {
    for (const row of failed) lines.push(row.line);
  } else {
    const words = stateWords(s, state);
    if (words) lines.push(words);
  }
  if (s.unreachable && !q) prose("Its machine is out of reach.", ROLE.attention);
  if (yoloOf(s)) prose("Permission prompts are off: linked-machine messages can steer this session without asking.", ROLE.attention);
  if (standing === "new") {
    lines.push("");
    prose("It has a question for you now.", ROLE.attention);
    buttons([{ id: "see-question", label: "See what it asks now" }]);
  }
  if (q && offered && state.review && state.review.length === q.parts.length && q.parts.length > 1) {
    lines.push("");
    const review = lines.length;
    prose(`Review answers (${q.parts.length} parts)`, ROLE.secondary);
    q.parts.forEach((part, n) => {
      const given = state.review![n]!;
      const chosen = (given.options ?? []).map((i) => bare(oneLine(part.options[i]?.label ?? ""))).filter(Boolean);
      const summary = [chosen.join(", "), given.text ? oneLine(given.text) : ""].filter(Boolean).join(" · ") || "(none)";
      lines.push("");
      prose(`${n + 1}. ${bare([part.header ? `${part.header}:` : "", part.question].filter(Boolean).join(" "))}`, ROLE.text);
      prose(`   → ${summary}`, ROLE.chosen);
      press(`   ${paint.fg(ROLE.hint, `Change ${n + 1}`)}`, `edit-part:${n}`);
    });
    lines.push("");
    press(`${paint.bold("Send answers ⏎")}`, "send-review", true);
    panel.review = [review, lines.length];
  } else if (q) {
    let long = false;
    q.parts.forEach((part, n) => {
      if (answerable && n !== state.step) return;
      if (q.parts.length > 1) { lines.push(""); prose(`Question ${n + 1} of ${q.parts.length}`, ROLE.secondary); }
      if (!answerable && n > 0) prose(bare([part.header ? `${part.header}:` : "", part.question].filter(Boolean).join(" ")));
      for (const [label, said] of aboutOf(part)) {
        section(label);
        const short = cutTo(said, ABOUT_MOST);
        long ||= short !== oneLine(said);
        for (const line of proseLines(all.has("about") ? said : short, width, paint)) lines.push(line);
      }
      if (long && (answerable || n === q.parts.length - 1)) press(paint.fg(ROLE.hint, `${all.has("about") ? "Show less" : "Show more"}`), "about");
      lines.push("");
      // cc never answers a dialog that is not a permission it was offered, so its options would do nothing.
      const terminalDialog = (q.kind === "prompt" || q.kind === "consent") && !s.unreachable && !canAnswer(s, state.step);
      if (offered && !terminalDialog) part.options.forEach((option, i) => {
        if (allowed && !allowed.has(i)) return;
        const open = answerable;
        const chosen = open && state.option === i;
        const mark = state.marks.includes(i) ? "chosen " : "";
        const displayNum = isPermission ? allowedList.indexOf(i) + 1 : i + 1;
        const number = `${mark}${open && displayNum <= 9 ? `[${displayNum}]` : ""}`;
        const told = bare(oneLine(option.description ?? ""));
        const key = `preview:${n}:${i}`;
        const preview = option.preview ? previewLines(option.preview, width - 4, all.has(key)) : null;
        const [name, why] = fitted(bare(oneLine(option.label)), told, width, mark.length, Math.max(2, state.room - (panel.head[1] - panel.head[0])));
        const [first = "", ...more] = name;
        const start = lines.length;
        const rows = [between(`${chosen ? paint.fg(ROLE.chosen, "› ") : "  "}${chosen ? paint.bold(first) : first}`, paint.fg(ROLE.hint, number)),
          ...more.map((line) => `  ${line}`),
          ...why.map((line) => `  ${paint.fg(ROLE.secondary, line)}`),
          ...(preview?.lines ?? []).map(({ text, on }) => `  ${paint.fg(ROLE.hint, on ? "↳" : "┊")} ${paint.fg(ROLE.secondary, text)}`)];
        for (const row of rows) {
          if (answerable) press(row, `option:${i}`, true);
          else lines.push(row);
        }
        if (open) panel.options[i] = [start, lines.length];
        if (preview?.long) press(`  ${paint.fg(ROLE.hint, all.has(key) ? "Show less" : "Show more")}`, key);
        // A list that takes several sends no preview with its answer.
        if (open && preview && !part.multi) panel.previews.set(i, preview.state);
      });
      // A list that takes several is ended by its own button.
      // The button tells what it sends, so the two are read together.
      if (answerable && part.multi) {
        const marked = state.marks.map((i) => `${i + 1} ${cutTo(bare(oneLine(part.options[i]?.label ?? "")), MARK_WORDS)}`);
        const start = lines.length;
        for (const row of wrap(marked.length ? `Answer these: ${marked.join(" · ")}` : "Answer these", width)) press(paint.bold(row), "answer-part", true);
        panel.sends = [start, lines.length];
      }
    });
    lines.push("");
    if (!offered) {
      prose(s.question ? "This question is no longer waiting: it asks something else now." : "This question is no longer waiting for an answer.", ROLE.attention);
      buttons([{ id: "see-question", label: s.question ? "See what it asks now" : "Continue" }]);
      if (state.written) buttons([{ id: "send-instead", label: "Send it as a message", commit: true }]);
    } else if (s.unreachable) prose("Its machine is out of reach.", ROLE.attention);
    else if (!answerable) prose("Only its own tab can take this answer.", ROLE.attention);
    else if (isPermission) prose("This permission takes one of its options. What you write above goes as a message.", ROLE.hint);
    else if (!(q.parts[state.step]?.custom ?? q.custom)) prose("This question takes one of its options. What you write above goes as a message.", ROLE.hint);
    else prose((q.parts[state.step] ?? q).options.length ? "Or answer above in your own words." : "Write your answer above.", ROLE.hint);
  }
  buttons(state.buttons);
  const said = lastWordsOf(s);
  const summary = summaryRows(s, state);
  const put = (rows: SummaryRow[]) => { for (const { line, press: id } of rows) if (id) press(line, id); else lines.push(line); };
  put(summary.before);
  if (said && said.text.trim() !== q?.question.trim()) {
    section("What it last said");
    const whole = proseLines(said.text, width, paint);
    const at = lines.length;
    for (const line of all.has("said") ? whole : whole.slice(0, SAID_MOST)) lines.push(line);
    if (state.opens) [...new Set(linksOf(said.text))].forEach((url, i) => {
      const spots = written(lines, at, url);
      if (!spots.length) return;
      for (const spot of spots) panel.marks.push({ ...spot, id: `link:${i}` });
      (panel.opens ??= {})[`link:${i}`] = openingOf(pageOf(url), s, machine)!;
    });
    if (whole.length > SAID_MOST) press(paint.fg(ROLE.hint, `${all.has("said") ? "Show less" : "Show all of it"}`), "said");
  }
  const toDo = toDoOf(s);
  const tasks = s.tasks.items.filter((t) => t.state !== "dropped");
  if (tasks.length && toDo.total) {
    section("Its to-do", `${toDo.done} of ${toDo.total}`);
    // As GPUI's `ToDo::around`: the one under way, else the first left to do, with the two before it.
    const under = tasks.findIndex((t) => t.state === "in_progress");
    const left = tasks.findIndex((t) => t.state !== "done");
    const now = under >= 0 ? under : left >= 0 ? left : tasks.length;
    const first = all.has("tasks") ? 0 : Math.max(0, Math.min(now - 2, tasks.length - TASKS_MOST));
    const shown = all.has("tasks") ? tasks : tasks.slice(first, first + TASKS_MOST);
    const more = (hidden: number) => { if (hidden > 0) press(paint.fg(ROLE.hint, `${hidden} more`), "tasks"); };
    more(first);
    for (const t of shown) {
      const current = t.state === "in_progress";
      // Blocked on nothing it says, so the word says it.
      wrap(`${bare(oneLine(t.title))}${t.state === "blocked" && !t.note ? " blocked" : ""}`, width - 2).forEach((line, i) => lines.push(`${i ? " " : progressMark(paint, t.state)} ${current ? paint.bold(line) : line}`));
      if (t.state === "blocked" && t.note) prose(`Waits for: ${bare(oneLine(t.note))}`, ROLE.attention, "  ");
      else if (t.note) prose(bare(oneLine(t.note)), ROLE.secondary, "  ");
    }
    more(tasks.length - first - shown.length);
    if (all.has("tasks") && tasks.length > TASKS_MOST) press(paint.fg(ROLE.hint, "Show fewer"), "tasks");
  }
  if (s.subagents.length) {
    const hidden = all.has("folded");
    // Folded, how many there are says what is in there.
    section(hidden ? `Subagents ${s.subagents.length}` : "Subagents");
    press(paint.fg(ROLE.hint, `${hidden ? "Show" : "Hide"} its subagents`), "folded");
    const names = subagentNames(s);
    // Those at work first, then the last launched, as GPUI lists them.
    const order = s.subagents.map((_, i) => i).reverse().sort((a, b) => Number(s.subagents[b]!.running) - Number(s.subagents[a]!.running));
    for (const i of hidden ? [] : all.has("agents") ? order : order.slice(0, AGENTS_MOST)) {
      const a = s.subagents[i]!;
      const [color, , word] = agentWord(a);
      const name = fit(names[i]!.name, Math.max(1, width - visibleWidth(word) - 2)).trimEnd();
      press(between(name, paint.fg(color, word)), `agent:${a.id}`);
      const doing = [taskOf(s, a), bare(oneLine(a.step))].filter(Boolean).join(" · ");
      if (doing) press(`  ${paint.fg(ROLE.secondary, fit(doing, width - 2).trimEnd())}`, `agent:${a.id}`);
    }
    if (!hidden && order.length > AGENTS_MOST) press(paint.fg(ROLE.hint, `${all.has("agents") ? "Show fewer" : `${order.length - AGENTS_MOST} more`}`), "agents");
  }
  for (const row of noticeRows(s, sessions, state)) {
    if (row.press) press(row.line, row.press);
    else lines.push(row.line);
  }
  const resources = resourcesOf(s);
  if (resources.length) section("Resources");
  (all.has("resources") ? resources : resources.slice(0, RESOURCES_MOST)).forEach((r, i) => {
    const id = `resource:${i}`;
    const opening = state.opens ? openingOf(r, s, machine) : undefined;
    if (opening) (panel.opens ??= {})[id] = opening;
    const row = (line: string) => { if (opening) press(line, id); else lines.push(line); };
    const head = `${KIND_MARK[r.kind]} ${r.kind}`;
    const name = oneLine(r.name);
    if (visibleWidth(`${head}  ${name}`) <= width) row(`${paint.fg(ROLE.secondary, head)}  ${name}`);
    else {
      row(paint.fg(ROLE.secondary, head));
      for (const line of wrap(name, width - 4)) row(`    ${line}`);
    }
    // A pull request or an issue is named short, so its address is written too.
    if (r.kind === "Pull request" || r.kind === "Issue") for (const line of wrap(r.at, width - 4)) row(`    ${paint.fg(ROLE.hint, line)}`);
  });
  if (resources.length > RESOURCES_MOST) press(paint.fg(ROLE.hint, `${all.has("resources") ? "Show fewer" : `${resources.length - RESOURCES_MOST} more`}`), "resources");
  if (!summary.before.length && !said && !tasks.length && !toDo.total && !s.subagents.length && !s.told && !resources.length && (state.loading || s.recent)) {
    lines.push("");
    prose(state.loading ? "Loading session…" : "It hasn't done anything yet.", ROLE.secondary);
  }
  put(summary.after);
  return panel;
}

/** A chosen subagent: what it needs and did, and which session takes what is written about it. */
export function agentPanel(s: SessionView, agent: string, sessions: SessionView[], state: PanelState): Panel {
  const out = builder(state);
  const { panel, lines, prose, buttons, between } = out;
  // A session that is gone takes its subagents with it: its own words are all there is.
  if (state.gone) return sessionPanel(s, sessions, state);
  const session = titleOf(s, sessions, 24);
  const of = `Subagent of “${session}”`;
  if (state.see) {
    const see = `See “${session}”`;
    const fits = visibleWidth(of) + visibleWidth(see) + 2 <= state.width;
    if (!fits) prose(of, ROLE.secondary);
    const label = truncateToWidth(see, state.width, "…");
    panel.marks.push({ y: lines.length, x: state.width - visibleWidth(label), width: visibleWidth(label), id: "see-session" });
    lines.push(between(fits ? state.paint.fg(ROLE.secondary, of) : "", state.paint.fg(ROLE.hint, label)), "");
  } else position(s, state, out);
  const i = s.subagents.findIndex((a) => a.id === agent);
  const a = s.subagents[i];
  if (!a) { prose(`“${session}” no longer lists this subagent.`, ROLE.attention); return panel; }
  const [color, , word] = agentWord(a);
  for (const line of wrap([subagentNames(s)[i]!.name, taskOf(s, a)].filter(Boolean).join(", "), state.width)) lines.push(state.paint.bold(line));
  if (!state.see) prose(of, ROLE.secondary);
  lines.push(state.paint.fg(color, word));
  buttons(state.buttons);
  const rows = subagentSections(s, agent, session, state);
  if (rows.length) {
    lines.push("");
    for (const row of rows) {
      if (row.press) out.press(row.line, row.press);
      else lines.push(row.line);
    }
  }
  lines.push("");
  prose(`It only listens to “${session}”. What you write above goes there and names this subagent.`, ROLE.hint);
  if (s.question && !s.unreachable) prose(`It doesn't answer the question “${session}” has for you.`, ROLE.attention);
  return panel;
}

export function helpLines(keys: Array<[string, string]>, skipped: SkippedFile[], width: number, paint: Paint): string[] {
  const column = Math.min(20, Math.floor(width / 3));
  const title = (text: string) => paint.fg(ROLE.text, paint.bold(text));
  const legend = (text: string) => wrap(text, width - 2).map((line) => `  ${line}`);
  return [
    title("Keys"),
    ...keys.flatMap(([key, does]) => {
      // Key names wider than their column get their own lines, above what they do.
      const alone = visibleWidth(key) > column;
      return [
        ...(alone ? wrap(key, width - 2).map((line) => `  ${paint.bold(line)}`) : []),
        ...wrap(does, width - column - 3).map((line, i) => `  ${paint.bold(fit(i === 0 && !alone ? key : "", column))} ${line}`),
      ];
    }),
    ...(skipped.length ? ["", title("Skipped files")] : []),
    ...skipped.map((f) => `  ${oneLine(f.file)}  ${paint.fg(ROLE.failure, f.reason)} ${paint.fg(ROLE.hint, f.source)}`),
    "",
    title("States"),
    ...(["working", "waiting", "blocked", "idle"] as const).flatMap((state) => {
      const note = state === "idle" ? "also when nobody can tell what it does" : state === "waiting" ? "or “N subagents working”" : "";
      return legend(`${stateMark(paint, state, 0, false, Date.now() - 3 * 3_600_000)}${note ? `  ${paint.fg(ROLE.secondary, note)}` : ""}`);
    }),
    "",
    title("Task progress"),
    ...legend(`${paint.fg(ROLE.working, "━━")} done  ${paint.fg(ROLE.secondary, "━━")} under way  ${paint.fg(ROLE.hint, "━━")} the rest`),
    "",
    title("Colours"),
    ...legend(([["attention", "needs you"], ["working", "working"], ["done", "finished"], ["failure", "failed"], ["link", "between sessions"], ["chosen", "chosen"]] as const)
      .map(([role, word]) => paint.fg(ROLE[role], word)).join("  ")),
  ];
}
