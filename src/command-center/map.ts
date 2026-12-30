// The map: a spine that runs into a box per machine, session cards side by side inside, subagents hanging from each
// card, and one line per machine for those it folds. Every selectable thing is a `Spot` for the arrows.
import { visibleWidth } from "@earendil-works/pi-tui";
import { sessionKey as identity } from "../protocol/sessions.ts";
import type { ExchangeView, PartyView, SessionView, SubagentView } from "../protocol/types.ts";
import type { MachineView } from "../remote/machines.ts";
import { asWritten, boxOfMachine, FOLD_STATES, type FoldState, foldStateOf, foundAgent, isExchange, nameOf, needsYou, partiesOf, type Places, projectLabels, subagentNames, toDoOf, trafficOf, type Turn, waitOf } from "./fleet.ts";
import { type Cell, columns, type End, endOf, type Port, put, putRow, repliesOf, type Rect, type Way, Ways } from "./links.ts";

export type { Places };
import { agentWord, bgAnsi, fit, KIND_COLOR, letterText, onBg, oneLine, type Paint, ROLE, stateMark, SURFACE, titled } from "./text.ts";
import { noteBox, type NoteView } from "./notes.ts";
import { FAILED_WORD, failedOf } from "./outcomes.ts";

const CARD_MIN = 32;
const CARD_MAX = 56;
// GPUI: up to 3 columns of cards, 3 subagents before the rest is asked for, 12 task segments.
const COLUMNS_MAX = 3;
const AGENTS_SHOWN = 3;
const SEGMENTS = 12;
const GAP = 2;
/** The room between columns, and beside them, where curves have their lanes; less where the cards need it. */
const GAP_WIDE = 5;
const MARGIN_WIDE = 3;
/** The narrowest card whose subagents still fit a card of their own. */
const HUNG_MIN = 28;
/** GPUI's: only the last pairs that wrote to each other keep a curve. */
const PAIRS = 6;
/** How many columns of blank stand between a line and the left edge: the spine's. */
const SPINE = 2;

export interface Spot { key: string; machine: string; session?: SessionView; agent?: string; more?: boolean; folded?: boolean; /** The title of a box with no session. */ empty?: boolean; x: number; y: number; width: number; height: number }
/** The control on a card's head that hides its subagents, or shows them; `key` is the session's. */
export interface Hider { key: string; x: number; y: number; width: number; height: number }
export interface MapLayout { lines: string[]; spots: Spot[]; hiders: Hider[]; notes: Array<{ id: number; x: number; y: number; width: number; height: number }>; curves: number; /** `N sessions · N machines` of the whole fleet, which the search does not narrow. */ summary: string }
/** A message on its way. `field` is the message box: what the user sent. `trail` is how much of its trail's clearing passed. */
export interface Light { from: End | "field" | null; to: End; travelled: number; kind: keyof typeof KIND_COLOR; trail?: number }
/** The share of the way from the message box that is down the spine; the rest is along the card's bottom edge. */
const DOWN = 0.6;
/** The replies among the messages of one reading of the sessions. */
const answered = new WeakMap<SessionView[], Set<ExchangeView>>();
/** The ways found for lights, of one map as it stands. */
const routes = new WeakMap<Places, { shape: string; ways: Map<string, Cell[] | null> }>();
/** Session identities seen live per map instance, so a closed remote session never falls back to its machine box. */
const seenSessions = new WeakMap<Places, Set<string>>();
/** How wide a note over the map is at most, and how much of a trail's way its soft edge takes. */
const NOTE_WIDE = 40;
const SOFT = 0.3;
const smooth = (part: number) => { const p = Math.max(0, Math.min(1, part)); return p * p * (3 - 2 * p); };
const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = { linux: "Linux", darwin: "macOS", win32: "Windows" };

export const FIND = "Find a session";
export const FIND_MARK = "⌕";
/** Where the Find a session box stands on the map's first line, on the right: GPUI's field beside the counts. */
export function findSlot(width: number): { x: number; width: number } {
  const wide = Math.min(32, Math.max(18, Math.floor(width * 0.3)));
  const right = Math.max(0, minimalSlot(width).x - 1);
  return { x: Math.max(0, right - wide), width: Math.min(wide, right) };
}
/** Where the button of the minimal view stands, at the end of that line. */
export function minimalSlot(width: number): { x: number; width: number } {
  const wide = MINIMAL.length + 3;
  return { x: Math.max(0, width - wide - 1), width: wide };
}
const MINIMAL = "Minimal view";
const minimalButton = (paint: Paint, on: boolean, focused: boolean): string => {
  const words = `${focused ? "›" : "["}${on ? "✓" : " "}${MINIMAL}]`;
  return paint.fg(on || focused ? ROLE.chosen : ROLE.secondary, focused ? paint.bold(words) : words);
};
/** The box: its mark, then `content` (what is searched, or what the box is for), as wide as `findSlot` says less its frame. */
export const findBox = (content: string, paint: Paint): string =>
  bgAnsi(paint, SURFACE.find)
    ? onBg(paint, SURFACE.find, ` ${paint.fg(ROLE.hint, `${FIND_MARK} `)}${content} `)
    : `${paint.fg(ROLE.edge, "[")}${paint.fg(ROLE.hint, `${FIND_MARK} `)}${content}${paint.fg(ROLE.edge, "]")}`;
/** How much room the box leaves for what it holds. */
export const findRoom = (width: number): number => Math.max(0, findSlot(width).width - 4);
/** The map's first line: the counts on the left, the box on the right, and where a spine starts, its first column. */
export function headLine(width: number, summary: string, box: string, spine: boolean, paint: Paint, minimal: { on: boolean; focused: boolean }): string {
  const slot = findSlot(width);
  const counts = paint.fg(ROLE.secondary, fit(summary, Math.max(1, slot.x - 2)).trimEnd());
  const first = spine ? paint.fg(ROLE.edge, "│") : " ";
  const left = `${first}${counts}`;
  return `${left}${" ".repeat(Math.max(1, slot.x - visibleWidth(left)))}${box} ${minimalButton(paint, minimal.on, minimal.focused)}`;
}

/** The dots behind the boxes, faint, every few cells on every other row: only an empty cell of the row `y` has one. */
const DOT_FROM = SPINE + 1;
const dotAt = (x: number, y: number, width: number) => y % 2 === 0 && x >= DOT_FROM && x <= width - 2 && (x - DOT_FROM) % 4 === 0;
/** A row with nothing on it but the dots. */
export const dotRow = (width: number, y: number, paint: Paint): string =>
  Array.from({ length: width }, (_, x) => (dotAt(x, y, width) ? paint.fg(ROLE.edge, "·") : " ")).join("").trimEnd();

export interface MapOptions {
  width: number; paint: Paint; selected: string | null; unfolded: ReadonlySet<string>; current: string | null; machine: string; queue: string[];
  /** Every configured machine, this one first; absent when there is only this one. */
  machines?: MachineView[];
  /** Sessions whose subagents all show. */
  expanded: ReadonlySet<string>;
  /** Every session, also those the search hides: a card says who it wrote to even so. */
  all: SessionView[];
  /** The session the panel shows: curves join it to those it exchanged messages with in its last exchange. */
  chosen: string | null;
  /** Each card only its head; `onButton`: the keyboard is on the button that says so. */
  minimal?: boolean;
  onButton?: boolean;
  /** How much of the curve `key` is drawn, from 0 to 1; all of it without this. */
  grown?: (key: string) => number;
  query: string;
  /** Subagents as cards of their own; one line each where the screen is short. */
  boxed: boolean;
  /** The other half of the pulse on working sessions. */
  faded: boolean;
  /** Sessions whose work finished and has not been opened yet. */
  finished?: (s: SessionView) => boolean;
  lights: Light[];
  /** What is said over the cards. */
  notes?: NoteView[];
  /** The card's line of its session's last notice, while it has something unseen. */
  notice?: (s: SessionView) => string | null;
  /** Where cards and pills were; kept by the caller so they keep their places. */
  places?: Places;
  /** Sessions whose subagents are only counted; without it there is no control to hide them. */
  hidden?: ReadonlySet<string>;
  /** The lines on screen, from `top` up to `bottom`: a light goes no farther than their edge. */
  window?: { top: number; bottom: number };
  /** Sessions just written to, by `feedStamp` at that time: at work until their feed moves. */
  written?: ReadonlyMap<string, string>;
  /** The chosen card or subagent line, which stays marked while the arrows are elsewhere. */
  marked?: string | null;
  /** The spot the mouse is over: it keeps its place. */
  hovered?: string | null;
}

export const spotKey = (key: string) => `s:${key}`;
export const agentKey = (id: string, agent: string, repeat: number) => `a:${id}:${repeat}:${agent}`;
export const foldKey = (machine: string) => `f:${machine}`;
const moreKey = (id: string) => `m:${id}`;

const edges = (heavy: boolean) => (heavy ? { tl: "┏", tr: "┓", bl: "┗", br: "┛", h: "━", v: "┃", down: "┳" } : { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│", down: "┬" });

/** One line with a segment per task, unbroken past twelve, as GPUI: done, under way and the rest differ in tone, never in shape. */
function taskBar(s: SessionView, width: number, paint: Paint): string {
  const { done, total, states } = toDoOf(s);
  const tone = (state: string) => (state === "done" ? ROLE.working : state === "in_progress" ? ROLE.secondary : ROLE.hint);
  if (total <= SEGMENTS && width >= total * 2) {
    const room = width - (total - 1);
    const long = (i: number) => Math.floor(room / total) + (i < room % total ? 1 : 0);
    return Array.from({ length: total }, (_, i) => paint.fg(tone(states[i] ?? (i < done ? "done" : "")), "━".repeat(long(i)))).join(" ");
  }
  const share = (n: number) => (n > 0 ? Math.max(1, Math.round((n / total) * width)) : 0);
  const current = share(states.filter((state) => state === "in_progress").length);
  // A list that is not complete never fills the bar.
  const filled = done >= total ? width : Math.max(0, Math.min(share(done), width - current - 1));
  return `${paint.fg(tone("done"), "━".repeat(filled))}${paint.fg(tone("in_progress"), "━".repeat(current))}${paint.fg(tone(""), "━".repeat(Math.max(0, width - filled - current)))}`;
}

interface Hung { key: string; row: number; height: number; id?: string; more?: boolean }
interface Card { lines: string[]; head: number; hung: Hung[]; /** An empty row of its head. */ blank: string; /** The column of its hiding control. */ fold?: number }

/** What a subagent was started for, else its last step, unless that only repeats its state. */
function doingOf(s: SessionView, a: SubagentView): string {
  const task = s.messages.filter(isExchange).filter((m) => m.subagent?.kind === "task" && m.subagent.taskId === a.id).at(-1);
  const step = oneLine(a.step);
  return (task && letterText(task.text)) || (step === a.state.replaceAll("_", " ") ? "" : step);
}

/** The subagents a card shows: all, or three with those that matter first, latest launched first (GPUI). */
function shownAgents(s: SessionView, keys: string[], o: MapOptions): number[] {
  const all = s.subagents.map((_, i) => i).reverse();
  if (o.expanded.has(identity(s)) || all.length <= AGENTS_SHOWN) return all;
  const matters = (i: number) => {
    const a = s.subagents[i]!;
    return keys[i] === o.selected || a.running || a.state === "failed" || a.state === "timed_out" || (o.query.trim() !== "" && foundAgent(a, o.query));
  };
  return all.sort((a, b) => Number(matters(b)) - Number(matters(a))).slice(0, AGENTS_SHOWN).sort((a, b) => b - a);
}

/** A subagent's card, or its one line: joint to the trunk, mark, name and the word for its state. */
function hungLines(a: SubagentView, step: string, name: string, width: number, on: boolean, last: boolean, o: MapOptions): string[] {
  const { paint } = o;
  const fill = (text: string) => onBg(paint, on ? SURFACE.chosen : SURFACE.subagent, text);
  const [color, mark, word] = agentWord(a);
  const joint = paint.fg(ROLE.edge, last ? "╰─" : "├─");
  const trunk = (open: boolean) => paint.fg(ROLE.edge, open ? "│" : " ");
  const label = `${on ? paint.fg(ROLE.chosen, "▸") : " "}${paint.fg(color, mark)} ${on ? paint.bold(name) : name}`;
  const state = paint.fg(color, word);
  if (!o.boxed || width < HUNG_MIN) {
    const room = width - 5 - visibleWidth(word);
    return [`  ${joint}${fill(`${fit(`${label}  ${paint.fg(ROLE.secondary, step)}`, room)} ${state}`)}`];
  }
  const e = edges(on);
  const line = (text: string) => paint.fg(on ? ROLE.chosen : ROLE.edge, text);
  const inner = width - 6;
  return [
    `  ${trunk(true)} ${fill(line(`${e.tl}${e.h.repeat(inner)}${e.tr}`))}`,
    `  ${joint}${fill(`${line("┤")}${fit(label, inner - visibleWidth(word) - 1)} ${state}${line(e.v)}`)}`,
    `  ${trunk(!last)} ${fill(`${line(e.v)}${fit(`   ${paint.fg(ROLE.secondary, step)}`, inner)}${line(e.v)}`)}`,
    `  ${trunk(!last)} ${fill(line(`${e.bl}${e.h.repeat(inner)}${e.br}`))}`,
  ];
}

function card(s: SessionView, width: number, o: MapOptions, words: Map<string, Said>, projectAs: (s: SessionView) => string, replies: ReadonlySet<ExchangeView>): Card {
  const own = identity(s);
  const paint: Paint = s.unreachable ? { fg: (_color, text) => o.paint.fg(ROLE.hint, text), bold: (text) => text } : o.paint;
  // In the minimal view the card stands for its subagents too.
  const stands = (key?: string | null) => key === spotKey(own) || (o.minimal === true && (key === moreKey(own) || key?.startsWith(`a:${own}:`) === true));
  const arrowed = stands(o.selected);
  const selected = arrowed || stands(o.marked);
  // Two cards look chosen then: the arrow says which one the keys are on.
  const arrow = arrowed && o.marked && o.marked !== o.selected ? "› " : "";
  const surface = (text: string) => s.unreachable ? text : onBg(o.paint, selected ? SURFACE.chosen : SURFACE.card, text);
  const coming = o.lights.filter((l) => "session" in l.to && l.to.session === own);
  const light = coming.find((l) => l.from === "field" && l.travelled >= DOWN && l.travelled < 1);
  const arrived = o.notes?.findLast((note) => "session" in note.on && note.on.session === own) ?? coming.findLast((l) => l.travelled >= 1);
  const lit = arrived ? KIND_COLOR[arrived.kind] : null;
  const e = edges(selected);
  const line = (text: string) => paint.fg(lit ?? (selected ? ROLE.chosen : needsYou(s) ? ROLE.attention : ROLE.edge), text);
  const inner = width - 4;
  // The number key that opens it, on the card's corner as GPUI's badge.
  const place = o.queue.indexOf(own);
  const badge = place >= 0 && place < 9 ? `(${place + 1})` : "";
  const badgeWidth = badge ? badge.length + 2 : 0;
  const searching = o.query.trim() !== "";
  const hides = !o.minimal && o.hidden !== undefined && s.subagents.length > 0 && !searching;
  const hidden = hides && o.hidden!.has(own);
  const foldWidth = hides ? 3 : 0;
  const title = ` ${arrow}${paint.bold(fit(nameOf(s), width - 6 - badgeWidth - foldWidth - arrow.length).trimEnd())} `;
  const row = (text: string) => `${line(e.v)} ${fit(text, inner)} ${line(e.v)}`;
  const shownState = needsYou(s) ? "blocked" : s.state;
  const failed = failedOf(s);
  const state = s.unreachable ? paint.fg(ROLE.hint, "○ not reachable")
    : failed ? paint.fg(ROLE.failure, `✗ ${FAILED_WORD}`)
    : foldStateOf(s, o.finished?.(s) ?? false) === "finished"
      ? paint.fg(ROLE.done, "✓ finished")
      : `${stateMark(paint, shownState, s.activeSubagents, o.faded && shownState === "working")}${waitOf(s) ? ` ${paint.fg(ROLE.attention, waitOf(s))}` : ""}`;
  // The state is read whole; the project gives way to it.
  const room = inner - visibleWidth(state) - 3;
  const lines = [
    `${line(e.tl + e.h)}${title}${line(e.h.repeat(Math.max(0, width - 4 - visibleWidth(title) - badgeWidth - foldWidth)))}${hides ? ` ${paint.fg(ROLE.secondary, hidden ? "▸" : "▾")} ` : ""}${badge ? ` ${paint.fg(ROLE.attention, paint.bold(badge))} ` : ""}${line(e.h + e.tr)}`,
    row(room < 4 ? state : `${paint.fg(ROLE.secondary, `${fit(projectAs(s), room).trimEnd()} · `)}${state}`),
  ];
  const { done, total, current } = toDoOf(s);
  if (total > 0 && !o.minimal) {
    const count = `${done} of ${total}`;
    lines.push(row(taskBar(s, inner, paint)), row(`${fit(current, inner - count.length - 1)} ${paint.fg(ROLE.secondary, count)}`));
  }
  const said = o.minimal ? undefined : words.get(own);
  if (said) lines.push(row(paint.fg(KIND_COLOR[replies.has(said.message) ? "reply" : "message"], said.text)));
  const notice = o.minimal ? null : o.notice?.(s);
  if (notice) lines.push(row(paint.fg(ROLE.secondary, notice)));
  const tail = s.subagents.length && !o.minimal ? `${e.h}${e.down}${e.h.repeat(width - 4)}` : e.h.repeat(width - 2);
  const edge = `${e.bl}${tail}${e.br}`;
  if (light) {
    const at = 1 + Math.floor(((light.travelled - DOWN) / (1 - DOWN)) * (width / 2));
    lines.push(`${line(edge.slice(0, at))}${paint.fg(KIND_COLOR[light.kind], "●")}${line(edge.slice(at + 1))}`);
  } else lines.push(line(edge));
  for (let i = 0; i < lines.length; i++) lines[i] = surface(lines[i]!);
  const head = lines.length;

  const ids = s.subagents.map((a) => a.id);
  // A corrupt file can repeat an id, and every row needs a key of its own.
  const keys = ids.map((id, i) => agentKey(own, id, ids.slice(0, i).filter((other) => other === id).length));
  const names = subagentNames(s);
  const shown = hidden || o.minimal ? [] : shownAgents(s, keys, o);
  const more = !o.minimal && (hidden || s.subagents.length > AGENTS_SHOWN);
  const hung: Hung[] = [];
  shown.forEach((i, n) => {
    const a = s.subagents[i]!;
    const rows = hungLines(a, doingOf(s, a), names[i]!.name, width, o.selected === keys[i] || o.marked === keys[i], !more && n === shown.length - 1, { ...o, paint });
    hung.push({ key: keys[i]!, id: a.id, row: lines.length, height: rows.length });
    lines.push(...rows);
  });
  if (more) {
    const rest = s.subagents.length - shown.length;
    const words = hidden ? `${rest} subagent${rest === 1 ? "" : "s"}` : rest ? `${rest} more subagent${rest === 1 ? "" : "s"}` : "Show fewer";
    const on = o.selected === moreKey(own);
    hung.push({ key: moreKey(own), row: lines.length, height: 1, more: true });
    lines.push(`  ${paint.fg(ROLE.edge, "╰─")}${on ? paint.fg(ROLE.chosen, `› ${words}`) : `  ${paint.fg(ROLE.secondary, words)}`}`);
  }
  return { lines, head, hung, blank: surface(row("")), ...(hides ? { fold: width - 4 - badgeWidth } : {}) };
}


/** How long a lost machine has been silent, as said of it. */
export function agoOf(since: number): string {
  const minutes = Math.floor((Date.now() - since) / 60_000);
  if (minutes < 1) return "under a minute ago";
  return minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / 1440)} d ago`;
}

function stateOf({ status }: MachineView): string {
  if (status === "online") return "";
  return status === "connecting" ? "connecting…" : "not reachable";
}

/** Why a machine cannot be used, for what the map does not say: the helper there is another version. */
export const machineNotes = (machines: MachineView[]): string[] => machines.filter((m) => m.status === "incompatible")
  .map((m) => `${oneLine(m.name)}: incompatible version${m.reason ? ` (${oneLine(m.reason)})` : ""}`);

/** Where on the map a way leaves from or arrives: the blank cell left of a card, or of a box. */
interface Anchors { cards: Map<string, Spot>; boxes: Map<string, { top: number; bottom: number }>; folded: Set<string> }
/** The box that stands for an end without a card: its own, or the one of a session that is actually folded away. */
const boxOf = (end: End, at: Anchors) => ("box" in end ? at.boxes.get(end.box) : at.folded.has(end.session) ? at.boxes.get((JSON.parse(end.session) as [string])[0]) : undefined);
const rowOf = (end: End, at: Anchors) => ("session" in end ? at.cards.get(end.session)?.y : undefined) ?? boxOf(end, at)?.top;

/** What an edge that does not face the other end costs more, so it is taken only when the facing one gives no way. */
const AWAY = 10;

/**
 * Where a way may touch an end, the edge that faces the `other` one first: a card's bottom or top to another row, the
 * side towards a neighbour in the same one, a box's top or bottom. A head (`goal`) stands on the border itself above
 * and below, and against it at the sides.
 */
function portsOf(end: End, other: End, at: Anchors, width: number, goal: boolean): Port[] {
  const card = "session" in end ? at.cards.get(end.session) : undefined;
  if (card) {
    const far = "session" in other ? at.cards.get(other.session) : undefined;
    const row = far?.y ?? boxOf(other, at)?.top ?? card.y;
    const beside = far !== undefined && far.y === card.y && Math.abs(far.x - card.x) < 2 * card.width;
    const prefer = beside ? (far.x > card.x ? 0 : 2) : far && far.y === card.y ? 1 : row > card.y ? 1 : 3;
    const cost = (face: number) => (face === prefer ? 0 : AWAY);
    const sides = Array.from({ length: card.height - 2 }, (_, i) => ({ y: card.y + 1 + i, more: i === 0 ? 0 : 1 }))
      .flatMap(({ y, more }) => [{ x: card.x - 1, y, face: 2, cost: cost(2) + more }, { x: card.x + card.width, y, face: 0, cost: cost(0) + more }]);
    const flat = Array.from({ length: card.width - 4 }, (_, i) => card.x + 2 + i).flatMap((x) => [
      { x, y: goal ? card.y + card.height - 1 : card.y + card.height, face: 1, cost: cost(1), on: goal },
      { x, y: goal ? card.y : card.y - 1, face: 3, cost: cost(3), on: goal },
    ]);
    return [...sides, ...flat];
  }
  const box = boxOf(end, at);
  if (!box) return [];
  const above = (rowOf(other, at) ?? 0) < box.top;
  const y = above ? box.top : box.bottom;
  return Array.from({ length: Math.max(0, width - SPINE - 3) }, (_, i) => ({ x: SPINE + 1 + i, y, face: above ? 3 : 1, cost: 0, on: true }));
}

const HEADS = ["▸", "▼", "◂", "▲"];
/** The head that shows a way going into its last cell from the one before. */
const headOf = ({ cells }: Way, ports: Port[]) => {
  const end = cells.at(-1)!;
  const face = ports.find((port) => port.x === end.x && port.y === end.y)!.face;
  return HEADS[(face + 2) % 4]!;
};

/** The longest stretch of a way that runs level, where its words fit in the line. */
function level({ cells, glyphs }: Way, ways: Ways): Cell[] {
  let best: Cell[] = [];
  let run: Cell[] = [];
  glyphs.forEach((glyph, i) => {
    run = glyph === "─" && ways.alone(cells[i]!) ? [...run, cells[i]!] : [];
    if (run.length > best.length) best = run;
  });
  return [...best].sort((a, b) => a.x - b.x);
}

/** The least room worth writing in, and the most a label takes. */
const LABEL_LEAST = 12;
const LABEL_MOST = 44;

/** Where and what to write about a way: on its level stretch or in the blank room beside its head, whichever says more. */
function labelOf(way: Way, words: string, ways: Ways, width: number): { at: Cell; text: string } | null {
  const written = (room: number) => ` ${fit(words, Math.min(room, LABEL_MOST) - 2).trimEnd()} `;
  const places: Array<{ at: Cell; text: string }> = [];
  const run = level(way, ways);
  if (run.length >= LABEL_LEAST + 2) {
    const text = written(run.length - 2);
    places.push({ at: { x: run[0]!.x + Math.floor((run.length - visibleWidth(text)) / 2), y: run[0]!.y }, text });
  }
  // Beside the way, from its head back: the nearest to the head of those that say most.
  for (const near of way.cells.slice(0, -1).reverse()) {
    for (const step of [1, -1]) {
      let room = 0;
      while (room < LABEL_MOST && near.x + step * (room + 1) < width && ways.blank(near.x + step * (room + 1), near.y)) room++;
      if (room < LABEL_LEAST) continue;
      const text = written(room);
      places.push({ at: { x: step > 0 ? near.x + 1 : near.x - visibleWidth(text), y: near.y }, text });
    }
  }
  return places.sort((a, b) => visibleWidth(b.text) - visibleWidth(a.text))[0] ?? null;
}

const RIM = /^[╭╮╰╯│┃─━┏┓┗┛┬┳]$/;
/** The border of a card as it is drawn, to paint it again in the colour of what joins it. */
function rimOf(lines: string[], { x, y, width, height }: Spot): Array<[Cell, string]> {
  return Array.from({ length: height }, (_, row) => {
    const chars = columns(lines[y + row]!);
    const at = row === 0 || row === height - 1 ? Array.from({ length: width }, (_, i) => x + i) : [x, x + width - 1];
    return at.filter((column) => RIM.test(chars[column] ?? "")).map((column): [Cell, string] => [{ x: column, y: y + row }, chars[column]!]);
  }).flat();
}

interface Tie { from: End; to: End; message: ExchangeView }
/** A tie as it is told: an end that isn't on the map is null. */
interface Ends { from: End | null; to: End | null; message: ExchangeView }
interface Said { message: ExchangeView; text: string }
const joins = (tie: Ends): tie is Tie => tie.from !== null && tie.to !== null;
const pairOf = (from: End, to: End) => JSON.stringify([JSON.stringify(from), JSON.stringify(to)].sort());

/** GPUI's REMEMBERED: the pairs whose last message is kept. */
const REMEMBERED = 64;

/**
 * The last message of each pair that wrote to each other, as GPUI ties them: `last` are the latest `PAIRS`, and
 * `chosen` what joins the chosen session in its last exchange. That began with what its user wrote, or with a
 * message of another one that answers nothing.
 */
function tiesOf(o: MapOptions, traffic: Turn[], replies: ReadonlySet<ExchangeView>): { last: Ends[]; chosen: Ends[] } {
  const names = o.machines?.map((m) => m.name) ?? [];
  const known = o.places ? (seenSessions.get(o.places) ?? seenSessions.set(o.places, new Set()).get(o.places)!) : undefined;
  if (known) for (const s of o.all) known.add(identity(s));
  const pin = (end: End | null, party: PartyView): End | null =>
    end && "box" in end && party.sessionId && known?.has(JSON.stringify([end.box, party.sessionId])) ? null : end;
  const place = (end: End | null, { machine, sessionId, label }: PartyView) => JSON.stringify(end ?? [machine, sessionId, label]);
  const pairs = new Map<string, Ends & { turn: number; at: number }>();
  let [turn, at, began] = [0, 0, 0];
  for (const { message } of traffic) {
    at = message.at ?? at;
    if (!isExchange(message) || message.subagent) continue;
    const from = pin(endOf(message.from, message.to, o.all, names), message.from);
    const to = pin(endOf(message.to, message.from, o.all, names), message.to);
    if (!(from && "session" in from) && !(to && "session" in to)) continue;
    turn++;
    const pair = [place(from, message.from), place(to, message.to)].sort().join("\n");
    pairs.delete(pair);
    pairs.set(pair, { from, to, message, turn, at });
    if (!message.ssh && !replies.has(message) && to && "session" in to && to.session === o.chosen) began = turn;
  }
  const user = o.all.find((s) => identity(s) === o.chosen);
  const wrote = Math.max(user?.recent?.askedAt ?? 0, ...(user?.messages.map((m) => (m.from === "user" ? (m.at ?? 0) : 0)) ?? []));
  const its = (end: End | null) => end !== null && "session" in end && end.session === o.chosen;
  const kept = [...pairs.values()].slice(-REMEMBERED);
  return { last: kept.slice(-PAIRS), chosen: kept.filter((tie) => (its(tie.from) || its(tie.to)) && tie.turn >= began && tie.at >= wrote) };
}

/** GPUI's told_in_words: what a card says of the last pairs, where no curve can join it to the other. */
function toldInWords(o: MapOptions, last: Ends[], oneColumn: boolean): Map<string, Said> {
  const words = new Map<string, Said>();
  for (const { from, to, message } of last) {
    const [writes, gets] = partiesOf(message, o.all);
    for (const [me, other, way, name] of [[from, to, "→", gets], [to, from, "←", writes]] as const) {
      if (me && "session" in me && (oneColumn || !other)) words.set(me.session, { message, text: `${way} ${name}: ${letterText(message.text)}` });
    }
  }
  return words;
}

/** The words of a folded line for a state: GPUI's `count_words`. */
const countWords = (count: number, state: FoldState) =>
  `${count} ${state === "needs-you" ? (count === 1 ? "needs you" : "need you") : state === "away" ? "not reachable" : state}`;

/** GPUI's share of the folded line that its dots may take. */
const DOTS_SHARE = 0.4;

/** The piece of a light's way that is on the lines from `top` up to `bottom`, its ends brought to the edge. */
function inSight(way: Cell[], window: MapOptions["window"]): Cell[] {
  if (!window) return way;
  const { top, bottom } = window;
  const seen = (cell: Cell, i: number) => i + 1 < way.length && Math.max(cell.y, way[i + 1]!.y) >= top && Math.min(cell.y, way[i + 1]!.y) < bottom;
  const first = way.findIndex(seen);
  if (first < 0) return [];
  const part = way.slice(first, way.findLastIndex(seen) + 2).map(({ x, y }) => ({ x, y: Math.min(bottom - 1, Math.max(top, y)) }));
  return part.filter((cell, i) => i === 0 || cell.x !== part[i - 1]!.x || cell.y !== part[i - 1]!.y);
}

export function layoutMap(shown: SessionView[], options: MapOptions): MapLayout {
  const stamps = options.written ?? new Map<string, string>();
  const sessions = asWritten(shown, stamps);
  const o: MapOptions = { ...options, all: asWritten(options.all, stamps) };
  const { paint } = o;
  const lines: string[] = [];
  const spots: Spot[] = [];
  const hiders: Hider[] = [];
  const projectAs = projectLabels(o.all);
  const border = (text: string) => paint.fg(ROLE.edge, text);
  const width = o.width - SPINE;
  const inner = width - 4;
  const traffic = trafficOf(o.all);
  let replies = answered.get(o.all);
  if (!replies) answered.set(o.all, replies = repliesOf(traffic.map((turn) => turn.message).filter(isExchange)));
  // The spine's first column, kept apart so a light can run down it.
  const gutters = new Map<number, [first: string, second: string]>();
  /** The blank rows between boxes: the dots behind the boxes show there. */
  const gaps: number[] = [];
  /** Cards and text: no way runs over them. */
  const blocked: Rect[] = [];
  const at: Anchors = { cards: new Map(), boxes: new Map(), folded: new Set() };
  const fitting = Math.min(COLUMNS_MAX, Math.floor((inner + GAP) / (CARD_MIN + GAP)));
  const oneColumn = fitting <= 1;
  const { last, chosen: exchange } = tiesOf(o, traffic, replies);
  const curves = oneColumn ? [] : exchange.filter(joins);
  // They have a card whether or not anyone is chosen.
  const tied = new Set([...last, ...exchange].filter(joins).flatMap(({ from, to }) => [from, to].flatMap((end) => ("session" in end ? [end.session] : []))));
  // Lanes only while there are curves; the same in every box, so one runs straight down past them all.
  const laned = !oneColumn && curves.length > 0;
  const margin = !laned ? 0 : Math.max(0, Math.min(MARGIN_WIDE, Math.floor((inner - fitting * CARD_MIN - (fitting - 1) * (GAP + 1)) / 2)));
  const gap = !laned ? GAP : Math.max(GAP, Math.min(GAP_WIDE, Math.floor((inner - 2 * margin - fitting * CARD_MIN) / (fitting - 1))));
  const told = toldInWords(o, last, oneColumn);

  const named: MachineView[] = o.machines ?? [...new Set(sessions.map((s) => s.machine ?? o.machine))].map((name) => ({ name, local: name === o.machine, status: "online" as const, since: null, reason: null }));
  // This computer first, then by name as people read it.
  const lower = (box: MachineView) => box.name.toLowerCase();
  const boxes = [...named].sort((a, b) => Number(b.local) - Number(a.local) || (lower(a) < lower(b) ? -1 : lower(a) > lower(b) ? 1 : 0));
  // A lost machine could carry this one's name; its box holds none of these.
  const inBoxOf = (box: MachineView) => sessions.filter((s) => (s.machine ?? o.machine) === box.name && (box.local || box.name !== o.machine));
  const drawn = o.query.trim() === "" ? boxes : boxes.filter((box) => inBoxOf(box).length > 0);
  const counted = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  // Both counts are of every session, whatever the search finds, as in GPUI; machines only when there are several.
  const machinesOf = new Set(o.all.map((s) => s.machine ?? o.machine)).size;
  const summary = `${counted(o.all.length, "session")}${machinesOf > 1 ? ` · ${counted(machinesOf, "machine")}` : ""}`;
  // The spine starts under the message field.
  lines.push(headLine(o.width, summary, findBox(paint.fg(ROLE.hint, fit(FIND, findRoom(o.width)).trimEnd().padEnd(findRoom(o.width))), paint), true, paint, { on: o.minimal === true, focused: o.onButton === true }));
  blocked.push({ x: 1, y: 0, width: o.width, height: 1 });

  drawn.forEach((box, m) => {
    const machine = box.name;
    const last = m === drawn.length - 1;
    let spine = `${border("│")} `;
    const push = (text: string) => { gutters.set(lines.length, [spine.slice(0, -1), " "]); lines.push(text); };
    const inBox = (text: string) => push(`${border("│")} ${fit(text, inner)} ${border("│")}`);
    const words = (text: string) => { blocked.push({ x: SPINE + 2, y: lines.length, width: visibleWidth(text), height: 1 }); inBox(text); };
    const all = inBoxOf(box);
    const open = o.unfolded.has(machine);
    // What the arrows are on stays where it is, also when they are on a line of its card.
    const on = [o.selected, o.hovered];
    const held = all.map(identity).filter((id) => on.some((key) => key === spotKey(id) || key === moreKey(id) || key?.startsWith(`a:${id}:`)));
    // A search shows what it finds as cards and leaves the places as they were.
    const { cards: carded, folded, pills: shownPills } = o.query.trim() !== "" ? { cards: all, folded: [], pills: [] }
      : boxOfMachine(all, machine, o.places, { tied, chosen: o.chosen, held, current: o.current, open, finished: (s) => o.finished?.(s) ?? false });
    for (const s of folded) at.folded.add(identity(s));

    gaps.push(lines.length);
    push("");
    const here = machine === o.machine && (box.local || !o.machines);
    const name = here ? "This computer" : fit(oneLine(machine), Math.min(inner - 16, 40)).trimEnd();
    const system = here ? process.platform : box.platform;
    const about = [system ? SYSTEMS[system] : undefined, counted(all.length, "session")].filter(Boolean).join(", ");
    const state = stateOf(box);
    const empty = all.length === 0;
    const chosen = empty && o.selected === foldKey(machine);
    const title = ` ${chosen ? paint.fg(ROLE.chosen, "› ") : ""}${paint.bold(name)}  ${paint.fg(ROLE.secondary, about)}${state ? ` ${paint.fg(ROLE.attention, `· ${state}`)}` : ""} `;
    gutters.set(lines.length, [border(last ? "╰" : "├"), border("╴")]);
    const top = lines.length;
    blocked.push({ x: SPINE + 1, y: lines.length, width: visibleWidth(title), height: 1 });
    if (empty && o.machines) spots.push({ key: foldKey(machine), machine, empty: true, x: SPINE, y: lines.length, width, height: 1 });
    lines.push(titled(title, width, border, "╭", "─", "╮"));
    if (last) spine = "  ";
    const columns = Math.max(1, Math.min(carded.length, fitting));
    const cardWidth = Math.min(CARD_MAX, Math.floor((inner - 2 * margin - gap * (columns - 1)) / columns));
    for (let i = 0; i < carded.length; i += columns) {
      if (i) inBox("");
      const cards = carded.slice(i, i + columns).map((session) => (session ? { session, ...card(session, cardWidth, o, told, projectAs, replies) } : null));
      // GPUI's cards of a row are one height, so what hangs from them starts level.
      const tall = Math.max(0, ...cards.map((c) => c?.head ?? 0));
      for (const c of cards) {
        if (!c || c.head === tall) continue;
        const more = tall - c.head;
        c.lines.splice(c.head - 1, 0, ...Array.from({ length: more }, () => c.blank));
        for (const h of c.hung) h.row += more;
        c.head = tall;
      }
      cards.forEach((c, column) => {
        if (!c) return;
        const key = identity(c.session);
        const place = { machine, session: c.session, x: SPINE + 2 + margin + column * (cardWidth + gap), width: cardWidth };
        const spot = { ...place, key: spotKey(key), y: lines.length, height: c.head };
        spots.push(spot);
        at.cards.set(key, spot);
        if (c.fold !== undefined) hiders.push({ key, x: place.x + c.fold, y: lines.length, width: 1, height: 1 });
        blocked.push({ x: place.x, y: lines.length, width: cardWidth, height: c.lines.length });
        for (const h of c.hung) spots.push({ ...place, key: h.key, agent: h.id, more: h.more, y: lines.length + h.row, height: h.height });
      });
      const height = Math.max(0, ...cards.map((c) => c?.lines.length ?? 0));
      for (let row = 0; row < height; row++) inBox(" ".repeat(margin) + cards.map((c) => fit(c?.lines[row] ?? "", cardWidth)).join(" ".repeat(gap)));
      // A second lane under each row of cards for the curves.
      if (curves.length > 1) inBox("");
    }
    // Room for a way to run under cards that stand side by side.
    if (columns > 1) inBox("");
    if (folded.length) {
      const row = (key: string, text: string, session?: SessionView) => {
        spots.push({ key, machine, session, folded: session !== undefined, x: SPINE + 2, y: lines.length, width: inner, height: 1 });
        const dim = session ? session.unreachable : box.status !== "online";
        words(o.selected === key ? paint.fg(ROLE.chosen, `› ${text}`) : `  ${paint.fg(dim ? ROLE.hint : ROLE.secondary, text)}`);
      };
      const stateOfPill = (s: SessionView) => foldStateOf(s, o.finished?.(s) ?? false);
      const DOT: Record<FoldState, [string, string]> = {
        "needs-you": [ROLE.attention, "●"], working: [ROLE.working, "●"], failed: [ROLE.failure, "●"], finished: [ROLE.done, "●"], idle: [ROLE.secondary, "○"], away: [ROLE.hint, "○"],
      };
      const dotFor = (s: SessionView) => { const [color, mark] = DOT[stateOfPill(s)]; return paint.fg(color as typeof ROLE.hint, mark); };
      const counts = FOLD_STATES.map((state) => [folded.filter((s) => stateOfPill(s) === state).length, state] as const)
        .filter(([count]) => count > 0).map(([count, state]) => countWords(count, state)).join(", ");
      const dots = folded.slice(0, Math.floor(inner * DOTS_SHARE)).map(dotFor).join("");
      row(foldKey(machine), `${dots} ${counts}  ${open ? "Fold" : "Show"}`);
      if (open) {
        const pills: Array<{ text: string; key: string; session: SessionView; width: number }> = shownPills.filter((s) => s !== null).map((s) => {
          const id = identity(s);
          const on = o.selected === spotKey(id);
          const label = fit(nameOf(s), Math.max(8, inner - 6)).trimEnd();
          const body = ` ${dotFor(s)} ${on ? paint.bold(label) : label} `;
          const styled = onBg(paint, on ? SURFACE.chosen : SURFACE.card, body);
          return { text: styled, key: spotKey(id), session: s, width: visibleWidth(body) };
        });
        let linePills: typeof pills = [];
        let used = 2;
        const flush = () => {
          if (!linePills.length) return;
          let x = SPINE + 2 + 2;
          for (const p of linePills) {
            spots.push({ key: p.key, machine, session: p.session, folded: true, x, y: lines.length, width: p.width, height: 1 });
            x += p.width + 1;
          }
          words(`  ${linePills.map((p) => p.text).join(" ")}`);
          linePills = [];
          used = 2;
        };
        for (const p of pills) {
          if (linePills.length && used + 1 + p.width > inner) flush();
          linePills.push(p);
          used += (linePills.length > 1 ? 1 : 0) + p.width;
        }
        flush();
      }
    }
    at.boxes.set(machine, { top, bottom: lines.length });
    push(border(`╰${"─".repeat(width - 2)}╯`));
  });
  for (const [row, [first, second]] of gutters) lines[row] = `${first}${second}${lines[row]}`;

  // No way leaves a box by its sides, so none reaches the spine.
  blocked.push({ x: 0, y: 0, width: o.width, height: Math.min(Infinity, ...[...at.boxes.values()].map((box) => box.top)) }, { x: 0, y: 0, width: SPINE + 1, height: lines.length }, { x: o.width - 1, y: 0, width: 1, height: lines.length });
  const painted: Array<[Cell, string]> = [];
  const heads: Array<[Cell, string]> = [];
  const laid = new Map<string, { from: End; cells: Cell[] }>();
  let room = new Ways(lines, blocked, o.width);
  const lay = (order: Tie[]) => {
    room = new Ways(lines, blocked, o.width);
    return order.flatMap((tie) => {
      const goals = portsOf(tie.to, tie.from, at, o.width, true);
      const way = room.lay(portsOf(tie.from, tie.to, at, o.width, false), goals);
      return way ? [{ ...tie, way, goals }] : [];
    });
  };
  const far = ({ from, to }: Tie) => {
    const [a, b] = [at.cards.get("session" in from ? from.session : ""), at.cards.get("session" in to ? to.session : "")];
    // A row away is farther than any column.
    return a && b ? Math.abs(a.y - b.y) * 1000 + Math.abs(a.x - b.x) : Number.MAX_SAFE_INTEGER;
  };
  // The nearest first, so neighbours are joined straight across; where there is no room for all, the newest first,
  // and the oldest yield, whole.
  let ways = lay([...curves].sort((a, b) => far(a) - far(b)));
  if (ways.length < curves.length) ways = lay([...curves].reverse());
  const labels: Array<[Cell, string]> = [];
  /** Cells with words: no light runs over them. */
  const written = new Set<string>();
  for (const { from, to, message, way, goals } of ways) {
    laid.set(pairOf(from, to), { from, cells: way.cells });
    const color = KIND_COLOR[message.subagent?.kind ?? (replies.has(message) ? "reply" : "message")];
    const mine = "session" in from && from.session === o.chosen;
    const other = mine ? to : from;
    const joined = "session" in other ? at.cards.get(other.session) : undefined;
    // The card at the other end is marked while it is joined.
    if (joined) for (const [cell, char] of rimOf(lines, joined)) painted.push([cell, paint.fg(color, char)]);
    // It grows from who wrote to who got it; its head comes as it gets there.
    const grown = o.grown?.(JSON.stringify([from, to])) ?? 1;
    way.glyphs.slice(0, Math.round(way.cells.length * grown)).forEach((glyph, i) => painted.push([way.cells[i]!, paint.fg(color, glyph)]));
    if (grown >= 1) heads.push([way.cells.at(-1)!, paint.fg(color, headOf(way, goals))]);
    const name = "box" in other ? oneLine(other.box) : joined?.session ? nameOf(joined.session) : "";
    const label = labelOf(way, `${mine ? "→" : "←"} ${name}: ${letterText(message.text)}`, room, o.width);
    if (!label) continue;
    labels.push([label.at, paint.fg(color, label.text)]);
    for (let i = 0; i < visibleWidth(label.text); i++) {
      room.take({ x: label.at.x + i, y: label.at.y });
      written.add(`${label.at.x + i},${label.at.y}`);
    }
  }
  // Words over their own line, heads over every line, so that no crossing hides who got one.
  painted.push(...labels, ...heads);
  /** The way of a light: its curve's when there is one, the same either way. */
  let free: Ways | undefined;
  const emptyWays = () => {
    (free ??= new Ways(lines, blocked, o.width)).clear();
    return free;
  };
  // A light's way is searched for once while nothing on the map moves: its trail keeps it there for seconds.
  const shape = o.places && o.lights.length ? JSON.stringify([o.width, lines.length, blocked]) : "";
  let kept = o.places && routes.get(o.places);
  if (o.places && shape && kept?.shape !== shape) routes.set(o.places, kept = { shape, ways: new Map() });
  const wayOf = (from: End, to: End): Cell[] | null => {
    const curve = laid.get(pairOf(from, to));
    if (curve) return JSON.stringify(curve.from) === JSON.stringify(from) ? curve.cells : [...curve.cells].reverse();
    const id = JSON.stringify([from, to]);
    let cells = kept?.ways.get(id);
    if (cells === undefined) {
      cells = emptyWays().lay(portsOf(from, to, at, o.width, false), portsOf(to, from, at, o.width, true))?.cells ?? null;
      kept?.ways.set(id, cells);
    }
    return cells;
  };
  // Only the lines a trail is on are read, each once.
  const read = new Map<number, string[]>();
  const blank = ({ x, y }: Cell) => ((read.get(y) ?? read.set(y, columns(lines[y] ?? "")).get(y)!)[x] ?? " ") === " ";
  /** The thin trail of a light, as far as it went; once it clears, from who wrote to who got it, with a soft edge. */
  const pulse = (way: Cell[], progress: number, dot: (cell: Cell, glyph: string) => void) => {
    const head = Math.floor(progress * (way.length - 1));
    const tail = Math.min(14, Math.ceil(way.length * 0.45));
    for (let i = Math.max(0, head - tail); i <= head; i++) {
      dot(way[i]!, i === head ? "●" : head - i <= Math.ceil(tail / 3) ? "•" : "·");
    }
  };
  const trailOf = (way: Cell[], travelled: number, cleared: number, color: Parameters<Paint["fg"]>[0]) => {
    const edge = (1 + SOFT) * smooth(cleared) - SOFT;
    way.forEach((cell, i) => {
      const on = i / Math.max(1, way.length - 1);
      if (on > travelled || (cleared > 0 && smooth((on - edge) / SOFT) < 0.5) || written.has(`${cell.x},${cell.y}`) || !blank(cell)) return;
      const before = way[i - 1] ?? way[i + 1] ?? cell;
      const next = way[i + 1];
      const bend = next && before.x !== next.x && before.y !== next.y;
      const glyph = bend ? (before.x < cell.x || next.x < cell.x
        ? before.y < cell.y || next.y < cell.y ? "╯" : "╮"
        : before.y < cell.y || next.y < cell.y ? "╰" : "╭")
        : before.y === cell.y ? "┈" : "┊";
      painted.push([cell, paint.fg(color, glyph)]);
    });
  };
  for (const { from, to, travelled, kind, trail } of o.lights) {
    if (from === null || (travelled >= 1 && trail === undefined)) continue;
    const dot = (cell: Cell | undefined, text: string) => { if (cell && !written.has(`${cell.x},${cell.y}`)) painted.push([cell, paint.fg(KIND_COLOR[kind], text)]); };
    if (from === "field") {
      const card = "session" in to ? at.cards.get(to.session) : undefined;
      if (!card || travelled >= 1) continue;
      const foot = card.y + card.height - 1;
      // The rest of its way is along the card's edge; out of sight it waits at the screen's.
      const away = o.window !== undefined && (foot < o.window.top || foot >= o.window.bottom);
      if (travelled >= DOWN && !away) continue;
      const way = inSight(Array.from({ length: foot + 1 }, (_, i) => ({ x: 0, y: 1 + i })), o.window);
      if (way.length) pulse(way, Math.min(1, travelled / DOWN), dot);
      continue;
    }
    const branch = agentWay(from, to, spots, at);
    const whole = branch ?? wayOf(from, to) ?? [];
    const way = inSight(whole, o.window);
    if (!way.length) continue;
    if (trail !== undefined && !laid.has(pairOf(from, to))) {
      trailOf(way, travelled, trail, KIND_COLOR[kind]);
      const end = way.at(-1)!;
      const last = whole.at(-1)!;
      if (!branch && travelled >= 1 && trail < 1 && end.x === last.x && end.y === last.y) {
        const port = portsOf(to, from, at, o.width, true).find(p => p.x === end.x && p.y === end.y);
        if (port) dot(end, HEADS[(port.face + 2) % 4]!);
      }
    }
    if (travelled < 1) pulse(way, travelled, dot);
  }
  // A run along a line is written at once: each write rebuilds the whole line.
  const bgAt = ({ x, y }: Cell): typeof SURFACE.card | typeof SURFACE.chosen | null => {
    for (const spot of at.cards.values()) {
      if (x >= spot.x && x < spot.x + spot.width && y >= spot.y && y < spot.y + spot.height) {
        if (spot.session?.unreachable) return null;
        return o.selected === spot.key ? SURFACE.chosen : SURFACE.card;
      }
    }
    return null;
  };
  const rows = new Map<number, Array<[number, string]>>();
  const write = ({ x, y }: Cell, text: string) => (rows.get(y) ?? rows.set(y, []).get(y)!).push([x, text]);
  for (let i = 0; i < painted.length;) {
    const [cell, first] = painted[i]!;
    const surface = bgAt(cell);
    let text = first;
    let end = cell.x + visibleWidth(text);
    while (i + 1 < painted.length && painted[i + 1]![0].y === cell.y && painted[i + 1]![0].x === end && bgAt(painted[i + 1]![0]) === surface) {
      i++;
      text += painted[i]![1];
      end += visibleWidth(painted[i]![1]);
    }
    i++;
    write(cell, surface ? onBg(paint, surface, text) : text);
  }
  for (const [y, writes] of rows) putRow(lines, y, writes);
  // The faint dots, where nothing is: no box, card, way or word is over them.
  for (const y of gaps) {
    const chars = columns(lines[y]!);
    const dots: Array<[number, string]> = [];
    for (let x = DOT_FROM; x < o.width; x++) // A blank between two words is not an empty cell.
      if (dotAt(x, y, o.width) && [x - 1, x, x + 1].every((at) => (chars[at] ?? " ") === " ")) dots.push([x, paint.fg(ROLE.edge, "·")]);
    if (dots.length) putRow(lines, y, dots);
  }
  const notes: MapLayout["notes"] = [];
  const top = o.window?.top ?? 0;
  const bottom = Math.min(lines.length, o.window?.bottom ?? lines.length);
  for (const note of o.notes ?? []) {
    const box = "box" in note.on ? at.boxes.get(note.on.box) : undefined;
    const anchor = "session" in note.on ? at.cards.get(note.on.session) : box && { x: SPINE, y: box.top, width: o.width - SPINE - 1, height: box.bottom - box.top };
    if (!anchor || anchor.y >= bottom || anchor.y + anchor.height <= top) continue;
    const wide = Math.min(NOTE_WIDE, anchor.width, o.width);
    const rows = noteBox(note, wide, paint);
    // Over the card; with no room there, as over the first row, under it.
    const over = anchor.y - rows.length;
    const y = over >= Math.max(top, 1) ? over : Math.max(top, Math.min(anchor.y + anchor.height, bottom - rows.length));
    const x = Math.max(0, Math.min(anchor.x + Math.floor((anchor.width - wide) / 2), o.width - wide));
    rows.forEach((row, i) => { if (y + i < lines.length) put(lines, { x, y: y + i }, row); });
    notes.push({ id: note.id, x, y, width: wide, height: rows.length });
  }
  return { lines, spots, hiders, notes, curves: curves.length, summary };
}

/** Down the line that joins a session's card and one of its subagents, or up it. */
function agentWay(from: End, to: End, spots: Spot[], at: Anchors): Cell[] | null {
  const end = "agent" in from && from.agent ? from : "agent" in to && to.agent ? to : null;
  if (!end || !("session" in end)) return null;
  const card = at.cards.get(end.session);
  if (!card) return null;
  const hung = spots.find((s) => s.session === card.session && s.agent === end.agent) ?? spots.find((s) => s.session === card.session && s.more);
  if (!hung) return null;
  const top = card.y + card.height - 1;
  const foot = hung.y + (hung.height > 1 ? 1 : 0);
  const down = Array.from({ length: foot - top + 1 }, (_, i) => ({ x: card.x + 2, y: top + i }));
  return end === to ? down : down.reverse();
}

/** The spot an arrow leads to: the nearest one that way, preferring those that share the column. */
export function neighbour(spots: Spot[], from: Spot, way: "up" | "down" | "left" | "right"): Spot | undefined {
  const sign = way === "down" || way === "right" ? 1 : -1;
  if (way === "up" || way === "down") {
    const ahead = spots.filter((s) => (s.y - from.y) * sign > 0).sort((a, b) => (a.y - b.y) * sign);
    return ahead.find((s) => s.x < from.x + from.width && from.x < s.x + s.width) ?? ahead[0];
  }
  // Sideways leads to a card, also from a subagent: the next column of the same row of cards.
  const cards = spots.filter((s) => s.agent === undefined && !s.more);
  const own = cards.find((s) => s.session === from.session && s.session !== undefined);
  return cards.filter((s) => s.y === own?.y && (s.x - from.x) * sign > 0).sort((a, b) => (a.x - b.x) * sign)[0];
}
