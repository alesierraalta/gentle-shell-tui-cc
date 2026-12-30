// The panel's summary of the chosen session, in GPUI's words: what it was last asked and did lately, and what it runs on.
import { visibleWidth } from "@earendil-works/pi-tui";
import type { SessionView } from "../protocol/index.ts";
import type { StepView } from "../protocol/types.ts";
import type { PanelState } from "./detail.ts";
import { lastWordsOf } from "./fleet.ts";
import { oneLine, ROLE, wrap } from "./text.ts";

/** One line of the panel; one with `press` is a button of that id. */
export interface SummaryRow { line: string; press?: string }

/** Over these, GPUI folds a text. */
const LONG_LETTERS = 600;
const LONG_LINES = 12;

type State = Pick<PanelState, "paint" | "width" | "all" | "machine">;

/** `before` goes ahead of "What it last said"; `after` ends the panel. `asked` in `all` shows the ask whole. */
export function summaryRows(s: SessionView, { paint, width, all }: State): { before: SummaryRow[]; after: SummaryRow[] } {
  const before: SummaryRow[] = [];
  const add = (...lines: string[]) => { for (const line of lines) before.push({ line }); };
  const title = (words: string) => add("", paint.fg(ROLE.hint, words.toUpperCase()));
  const between = (left: string, right: string) => `${left}${" ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(right)))}${right}`;
  const { asked, steps, failed } = s.recent ?? {};

  if (asked) {
    title("What it was last asked");
    const whole = wrap(asked, width).map((line) => paint.fg(ROLE.text, line));
    // Where the panel is wide enough to hide nothing there is nothing to press.
    const long = (asked.length > LONG_LETTERS || asked.split("\n").length > LONG_LINES) && whole.length > LONG_LINES;
    const open = all.has("asked");
    add(...(long && !open ? whole.slice(0, LONG_LINES) : whole));
    if (long) before.push({ line: paint.fg(ROLE.hint, open ? "Show less" : "Show all of it"), press: "asked" });
  }
  if (steps?.length) {
    title("What it did lately");
    for (const step of steps) add(...stepLines(step));
  }
  if (!asked && !steps?.length && !lastWordsOf(s)) {
    const why = failed ? "What it is about couldn’t be read."
      // With nothing else to tell either, the panel says that it hasn't done anything yet.
      : s.tasks.items.length || s.subagents.length ? "What it did isn’t known here." : null;
    if (why) add("", ...wrap(why, width).map((line) => paint.fg(ROLE.secondary, line)));
  }

  const percent = s.contextPercent;
  const figures = [["Model", [s.model.id, s.model.effort].filter(Boolean).join(" · ")], ["Context", percent === null ? "" : `${Math.round(percent)}%`]]
    .filter(([, value]) => value)
    .map(([name, value]) => ({ line: between(paint.fg(ROLE.secondary, name!), paint.fg(ROLE.text, oneLine(value!))) }));
  return { before, after: figures.length ? [{ line: "" }, ...figures] : [] };

  function stepLines({ text, state }: StepView): string[] {
    if (state === "done") return wrap(text, width).map((line) => paint.fg(ROLE.secondary, line));
    const word = paint.fg(state === "failed" ? ROLE.failure : ROLE.working, state);
    const [first = "", ...rest] = wrap(text, width - state.length - 1).map((line) => paint.fg(ROLE.secondary, line));
    return [between(first, word), ...rest];
  }
}
