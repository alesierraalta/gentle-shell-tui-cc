// The panel's rows for a failed session, the list of them and a chosen subagent, in GPUI's words and order.
import { sessionKey } from "../protocol/sessions.ts";
import type { SessionView, SubagentView } from "../protocol/types.ts";
import { bare, type PanelState, placeOf, proseLines } from "./detail.ts";
import { needsYou, titleOf } from "./fleet.ts";
import type { SummaryRow } from "./summary.ts";
import { agentWord, fit, oneLine, ROLE, wrap } from "./text.ts";

export type { SummaryRow };

/** GPUI shows this much of a result, of any other long text, and of the list, at first. */
const RESULT_LINES = 12;
const CLAMP_LINES = 6;
const LIST_MOST = 3;

type State = Pick<PanelState, "paint" | "width" | "all" | "machine">;

/** Why `s` stands as failed; null when it didn't, or when something else comes first. */
export function failedOf(s: SessionView): string | null {
  return s.failure && !s.unreachable && s.state !== "working" && !needsYou(s) ? s.failure : null;
}

/** The word of the card's state; `failedWords` is the segment of the totals line. */
export const FAILED_WORD = "failed";
export const failedWords = (count: number) => `${count} ${FAILED_WORD}`;

function clamped(text: string, width: number): string[] {
  const lines = wrap(text.trim(), width);
  if (lines.length <= CLAMP_LINES) return lines;
  return [...lines.slice(0, CLAMP_LINES - 1), `${fit(lines[CLAMP_LINES - 1]!, width - 1).trimEnd()}…`];
}

/** A failed session's state word and reason. */
export function failureRows(s: SessionView, { paint, width }: State): SummaryRow[] {
  const why = failedOf(s);
  if (!why) return [];
  return [FAILED_WORD, ...clamped(why, width)].map((line) => ({ line: paint.fg(ROLE.failure, line) }));
}

/** With nobody chosen: the failed ones, in the order given. A press is the session's key, or `all-failed` for the rest. */
export function failedListRows(sessions: SessionView[], { paint, width, all, machine }: State): SummaryRow[] {
  const failed = sessions.filter((s) => failedOf(s));
  if (!failed.length) return [];
  const shown = all.has("all-failed") ? failed : failed.slice(0, LIST_MOST);
  const line = (text: string) => fit(text, width).trimEnd();
  const rows: SummaryRow[] = [{ line: paint.bold(line(failedWords(failed.length).toUpperCase())) }];
  for (const s of shown) {
    const press = sessionKey(s);
    rows.push({ line: line(`${titleOf(s, sessions, 24)} · ${placeOf(s, machine)}`), press });
    rows.push({ line: paint.fg(ROLE.secondary, line(`  ${oneLine(s.failure!)}`)), press });
  }
  if (shown.length < failed.length) rows.push({ line: paint.fg(ROLE.hint, line(`${failed.length - shown.length} more`)), press: "all-failed" });
  return rows;
}

const BROKE = ["error", "interrupted"];

function needsOf(s: SessionView, a: SubagentView, word: string, title: string): { says: string; question?: string } {
  if (word === "failed" || BROKE.includes(a.state)) return { says: "Nothing. It stopped because it failed." };
  if (word === "stopped" || a.state === "stopped" || a.state === "aborted") return { says: "Nothing. It was stopped before it finished." };
  if (a.state === "queued") return { says: "Nothing. It waits for its turn to start." };
  if (a.state === "waiting") {
    const last = s.messages.findLast((m) => "subagent" in m && m.subagent?.taskId === a.id && (m.subagent.kind === "query" || m.subagent.kind === "reply"));
    return last && "subagent" in last && last.subagent!.kind === "query"
      ? { says: `It asked “${title}” and waits for the answer:`, question: last.text }
      : { says: `It waits for an answer. “${title}” knows which one.` };
  }
  return { says: a.running ? "Nothing. It is working." : "Nothing. It finished." };
}

/** The sections of the chosen subagent `agent`; `title` names its session. Its result folds by `result:<agent>`. */
export function subagentSections(s: SessionView, agent: string, title: string, { paint, width, all }: State): SummaryRow[] {
  const a = s.subagents.find((one) => one.id === agent);
  if (!a) return [];
  const rows: SummaryRow[] = [];
  const add = (role: (typeof ROLE)[keyof typeof ROLE], lines: string[]) => { for (const line of lines) rows.push({ line: paint.fg(role, line) }); };
  const section = (words: string) => {
    if (rows.length) rows.push({ line: "" });
    add(ROLE.hint, wrap(words.toUpperCase(), width));
  };
  const [color, , word] = agentWord(a);

  section("What it needs");
  const needs = needsOf(s, a, word, title);
  add(ROLE.text, wrap(needs.says, width));
  if (needs.question) add(ROLE.attention, clamped(needs.question, width));

  section(`What “${title}” asked it to do`);
  // An older machine sends only the letter, which is cut short.
  const told = s.messages.findLast((m) => "subagent" in m && m.subagent?.kind === "task" && m.subagent.taskId === a.id);
  add(ROLE.text, clamped(a.asked || told?.text || "Its task isn't known here.", width));

  section("What it did");
  const step = bare(a.step).trim();
  if (step) {
    add(ROLE.secondary, wrap("Only its latest steps are here.", width));
    const mark = a.running ? "›" : word === "failed" ? "✗" : "✓";
    const [first = "", ...rest] = wrap(oneLine(step), width - 2);
    rows.push({ line: `${paint.fg(color, mark)} ${paint.fg(ROLE.secondary, first)}` });
    add(ROLE.secondary, rest.map((line) => `  ${line}`));
  } else add(ROLE.secondary, wrap("There is nothing to read of what it did.", width));

  if (a.failure) {
    section("Why it failed");
    add(ROLE.failure, clamped(a.failure, width));
  }
  if (a.result) {
    section("Its result");
    const lines = proseLines(a.result, width, paint);
    const press = `result:${a.id}`;
    const open = all.has(press);
    for (const line of open ? lines : lines.slice(0, RESULT_LINES)) rows.push({ line });
    if (lines.length > RESULT_LINES) rows.push({ line: paint.fg(ROLE.hint, fit(open ? "Show less" : "Show all of it", width).trimEnd()), press });
  }
  return rows;
}
