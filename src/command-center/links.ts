// Messages between sessions, also between machines: each one told once with both its ends, the box-drawing ways
// between places of the map, and the turns their lights take. After GPUI's traffic.rs.
import { sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { sessionKey } from "../protocol/sessions.ts";
import type { ExchangeView, MessageView, PartyView, SessionView } from "../protocol/types.ts";

/** How many messages between parties of one session are looked at: the newest. */
const PER_SESSION = 200;

/**
 * Gives every party the machine it is on, and keeps one copy of a message recorded more than once. The sender's own
 * record says who wrote, the recipient's who got it and when. An end that cannot be told apart stays as recorded.
 * An `ssh` stays only where it reaches another of the `machines`.
 */
export function linkMessages(sessions: SessionView[], machines: string[], local: string): SessionView[] {
  const names = new Map([local, ...machines, ...sessions.map((s) => s.machine ?? local)].map((name) => [name.toLowerCase(), name]));
  const resolve = ({ host, ...party }: PartyView, session: SessionView): PartyView => {
    const told = host ?? party.machine ?? (party.sessionId === null ? undefined : session.machine ?? local);
    return told === undefined ? party : { ...party, machine: names.get(told.toLowerCase()) ?? told };
  };
  // Which session of another machine it is, only its activation says: never its title, and never unless exactly one.
  const activated = ({ activation, ...party }: PartyView, owner: SessionView): PartyView => {
    if (activation === undefined) return party;
    const on = (s: SessionView) => s.machine ?? local;
    const there = party.machine !== on(owner) && sessions.some((s) => on(s) === party.machine) ? party.machine : undefined;
    const found = sessions.filter((s) => s !== owner && s.activation === activation && (there === undefined || on(s) === there));
    return found.length === 1 ? { ...party, sessionId: found[0]!.id, machine: on(found[0]!) } : party;
  };
  const linked = sessions.map((s) => {
    let room = PER_SESSION;
    const messages: MessageView[] = [];
    for (let i = s.messages.length - 1; i >= 0; i--) {
      const message = s.messages[i]!;
      if (message.to === null) { messages.push(message); continue; }
      if (room <= 0) continue;
      room--;
      const exchange = message as ExchangeView;
      const to = activated(resolve(exchange.to, s), s);
      if (exchange.ssh && (to.machine === (s.machine ?? local) || !machines.includes(to.machine!))) continue;
      messages.push({ ...exchange, from: activated(resolve(exchange.from, s), s), to });
    }
    return { ...s, messages: messages.reverse() };
  });

  // The records of one message to one session, wherever copies of either chat are.
  const records = new Map<string, { got: ExchangeView[]; sent: ExchangeView[] }>();
  for (const session of linked) {
    for (const message of session.messages) {
      if (message.to === null || !(message as ExchangeView).id) continue;
      const exchange = message as ExchangeView;
      const key = JSON.stringify([exchange.id, exchange.to.sessionId]);
      let found = records.get(key);
      if (!found) records.set(key, found = { got: [], sent: [] });
      (exchange.sent ? found.sent : found.got).push(exchange);
    }
  }
  const replaced = new Map<MessageView, MessageView | null>();
  for (const { got, sent } of records.values()) {
    const senders = new Map<string | null, ExchangeView[]>();
    for (const message of got) {
      const copies = senders.get(message.from.sessionId);
      if (copies) copies.push(message);
      else senders.set(message.from.sessionId, [message]);
    }
    const told = new Map<string | null, ExchangeView>();
    for (const message of sent) if (!told.has(message.from.sessionId)) told.set(message.from.sessionId, message);
    const matched = new Set<string | null>();
    for (const [sender, record] of told) {
      const from = senders.has(sender) ? sender : null;
      const copies = senders.get(from);
      if (!copies || matched.has(from)) { if (copies) replaced.set(record, null); continue; }
      matched.add(from);
      const kept = copies.find((copy) => copy.to.machine === record.to.machine) ?? copies[0]!;
      for (const copy of copies) replaced.set(copy, null);
      replaced.set(kept, { ...kept, from: record.from });
    }
    for (const [sender, copies] of senders) if (!matched.has(sender)) for (const copy of copies.slice(1)) replaced.set(copy, null);
    // With no recipient's record, the sender's first one stands.
    for (const message of sent) if (senders.size > 0 || told.get(message.from.sessionId) !== message) replaced.set(message, null);
  }
  return linked.map((s) => ({ ...s, messages: s.messages.flatMap((m) => { const now = replaced.get(m); return now === null ? [] : [now ?? m]; }) }));
}

/** What goes back to the last message between two sessions replies to it, and so does what follows a reply the same way. `messages` are in order. */
export function repliesOf(messages: ExchangeView[]): Set<ExchangeView> {
  const replies = new Set<ExchangeView>();
  const last = new Map<string, { from: string; reply: boolean }>();
  const named = ({ sessionId, machine, label }: PartyView) => JSON.stringify(sessionId === null ? [machine, "", label] : [machine, sessionId]);
  for (const message of messages) {
    // Between a session and its subagent the letter says what it is; an ssh says nothing.
    if (message.subagent || message.ssh) continue;
    const from = named(message.from);
    const pair = [from, named(message.to)].sort().join("\n");
    const before = last.get(pair);
    const reply = before !== undefined && (before.from !== from) === !before.reply;
    if (reply) replies.add(message);
    last.set(pair, { from, reply });
  }
  return replies;
}

/** GPUI's: how long a curve takes to go from who wrote to who got it. */
export const GROWS = 320;

// GPUI's: the way of a light, the shine of who got it, how long its trail stays whole and then takes to clear, and how long one waits its turn.
export const TRAVEL = 700;
const SHINE = 220;
export const LINGERS = 1400;
export const CLEARS = 900;
const WAITS = 2000;
const AT_ONCE = 4;

export interface Queued<T> { told: T; count: number; start: number; trail: boolean }
interface Waiting<T> extends Queued<T> { line: string; from: string; to: string }

/** When a light is over: its way, and what it leaves, whole and then clearing where it has a trail. */
const endOfLight = ({ start, trail }: { start: number; trail: boolean }) => start + TRAVEL + LINGERS + (trail ? CLEARS : 0);

/**
 * GPUI's turns for the lights: one moves on each line and four on the map, but for the ones of a notice to `many`, what
 * comes while one waits on a line goes together with it, and one that waited over two seconds is only written. A trail
 * holds no light back. `start` is when it leaves, and `leaves` is told then.
 */
export class LightQueue<T> {
  private going: Waiting<T>[] = [];
  private waiting: Waiting<T>[] = [];
  private readonly many: (told: T) => boolean;
  private readonly leaves: (light: Queued<T>) => void;

  constructor(many: (told: T) => boolean = () => false, leaves: (light: Queued<T>) => void = () => {}) {
    this.many = many;
    this.leaves = leaves;
  }

  /** `line` is the pair it goes along, either way; `from` and `to` say which way; `trail` when it goes by a way it leaves marked. */
  tell(line: string, from: string, to: string, told: T, now: number, trail = false): void {
    const moving = this.going.filter((light) => light.line === line && now < light.start + TRAVEL + SHINE).length;
    const queued = this.waiting.filter((light) => light.line === line);
    const last = queued.at(-1);
    if (last && moving + queued.length > 1 && last.from === from && last.to === to) Object.assign(last, { told, count: last.count + 1, start: now, trail });
    else this.waiting.push({ line, from, to, told, count: 1, start: now, trail });
  }

  /** Lets those whose turn came leave, and returns the lights that are on. */
  step(now: number): Queued<T>[] {
    this.going = this.going.filter((light) => now < endOfLight(light));
    const moving = () => this.going.filter((light) => now < light.start + TRAVEL + SHINE);
    const held = new Set<string>();
    this.waiting = this.waiting.filter((light) => {
      if (now >= light.start + WAITS) return false;
      const on = moving();
      const many = this.many(light.told);
      const full = !many && on.filter((other) => !this.many(other.told)).length >= AT_ONCE;
      if (full || held.has(light.line) || on.some((other) => other.line === light.line)) { held.add(light.line); return true; }
      const gone = { ...light, start: now };
      this.going.push(gone);
      this.leaves(gone);
      return false;
    });
    return this.going.map(({ told, count, start, trail }) => ({ told, count, start, trail }));
  }

  /** What `gone` picks is neither on nor waiting any more. */
  drop(gone: (told: T) => boolean): void {
    this.going = this.going.filter((light) => !gone(light.told));
    this.waiting = this.waiting.filter((light) => !gone(light.told));
  }

  /** When it changes by itself next; null when it holds still. */
  next(now: number): number | null {
    const times = this.going.flatMap((light) => [endOfLight(light), ...(light.trail ? [light.start + TRAVEL + LINGERS] : [])]);
    if (this.waiting.length) times.push(...this.going.map((light) => light.start + TRAVEL + SHINE), ...this.waiting.map((light) => light.start + WAITS));
    const ahead = times.filter((time) => time > now);
    return ahead.length ? Math.min(...ahead) : null;
  }
}

/** Where a message ends on the map, when it can be told: a session here or there, or only its machine. */
export type End = { session: string; agent?: string } | { box: string };

export function endOf(party: PartyView, other: PartyView, sessions: SessionView[], machines: string[]): End | null {
  if (party.sessionId !== null) {
    const key = sessionKey({ machine: party.machine ?? null, id: party.sessionId });
    if (sessions.some((s) => sessionKey(s) === key)) return { session: key };
  }
  const { machine } = party;
  return machine !== undefined && machine !== other.machine && machines.includes(machine) ? { box: machine } : null;
}

export interface Rect { x: number; y: number; width: number; height: number }
export interface Cell { x: number; y: number }
/** A cell where a way may begin or end; `face` is the direction out of what it touches. `on`: a head there stands on the border itself. */
export interface Port extends Cell { face: number; cost: number; on?: boolean }
/** The cells of a way from its sender's end to its head, and what to draw on each but the last. */
export interface Way { cells: Cell[]; glyphs: string[] }

/** Right, down, left, up. */
const STEPS = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;
const TURN = 3;
const CROSSING = 4;
/** The frame characters a way may cross, and only straight through. */
const FRAMES: Record<string, (direction: number) => boolean> = { "─": (d) => d % 2 === 1, "╴": (d) => d % 2 === 1, "┄": (d) => d % 2 === 1, "│": (d) => d % 2 === 0 };
const BENDS: Record<string, string> = { "01": "╮", "03": "╯", "21": "╭", "23": "╰", "10": "╰", "12": "╯", "30": "╭", "32": "╮" };
/** What a cell holds of the ways laid: a run one way, or something no other may touch. */
const RUNS_ACROSS = 1;
const RUNS_DOWN = 2;
const TAKEN = 3;

/** The character of each column of a styled line; the columns after a wide one hold NUL. */
export const columns = (line: string) => {
  const cells: string[] = [];
  for (const char of stripTerminalSequences(line)) {
    // Latin and box drawing are one column each; asking for every one of them costs more than the routing.
    const width = (char >= " " && char <= "~") || (char >= "\u2500" && char <= "\u257f") ? 1 : visibleWidth(char);
    if (width === 0) continue;
    cells.push(char);
    for (let i = 1; i < width; i++) cells.push("\0");
  }
  return cells;
};

/**
 * The ways laid over a map: through blank room and straight across frames, never over `blocked` (cards, text and the
 * spine). Each keeps cells of its own; two only cross, straight, as `┼`.
 */
export class Ways {
  private readonly rows: string[][];
  private readonly taken: Uint8Array;
  private readonly used: Uint8Array;
  private readonly width: number;

  constructor(lines: string[], blocked: Rect[], width: number) {
    this.width = width;
    this.rows = lines.map(columns);
    this.taken = new Uint8Array(width * lines.length);
    this.used = new Uint8Array(width * lines.length);
    for (const r of blocked) for (let y = r.y; y < r.y + r.height && y < lines.length; y++) for (let x = Math.max(0, r.x); x < r.x + r.width && x < width; x++) this.taken[y * width + x] = 1;
  }

  /** The same room with no way laid: a light goes its own way, whatever the others take. */
  clear(): void {
    this.used.fill(0);
  }

  /** Whether that cell is blank room no way took. */
  blank(x: number, y: number): boolean {
    const at = y * this.width + x;
    return x >= 0 && y >= 0 && x < this.width && y < this.rows.length && !this.used[at] && !this.taken[at] && (this.rows[y]![x] ?? " ") === " ";
  }

  /** Whether that cell of a level stretch is still its own way's alone: nothing crosses it. */
  alone({ x, y }: Cell): boolean {
    return this.used[y * this.width + x] === RUNS_ACROSS;
  }

  /** Takes a cell for what is written beside a way. */
  take({ x, y }: Cell): void {
    this.used[y * this.width + x] = TAKEN;
  }

  /** Lays the shortest way with few turns and crossings from one of `starts` into one of `goals`; null, and nothing laid, where there is no room. */
  lay(starts: Port[], goals: Port[]): Way | null {
    const { width, used } = this;
    const height = this.rows.length;
    const frame = (at: number) => FRAMES[this.rows[(at / width) | 0]![at % width] ?? " "];
    const open = (x: number, y: number, direction: number) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return false;
      const at = y * width + x;
      if (this.taken[at] || used[at] === TAKEN) return false;
      if (used[at] && used[at] !== (direction % 2 ? RUNS_ACROSS : RUNS_DOWN)) return false;
      const char = this.rows[y]![x] ?? " ";
      return char === " " || FRAMES[char]?.(direction) === true;
    };
    const border = ({ x, y }: Cell) => x >= 0 && x < width && y >= 0 && y < height && !used[y * width + x] && (this.rows[y]![x] === "─" || this.rows[y]![x] === "━");
    const ends = new Map<number, number>();
    // A head on a border is reached there, though nothing else enters it.
    const on = new Set<number>();
    for (const goal of goals) {
      if (!(goal.on ? border(goal) : this.blank(goal.x, goal.y))) continue;
      ends.set((goal.y * width + goal.x) * 4 + ((goal.face + 2) % 4), goal.cost);
      if (goal.on) on.add(goal.y * width + goal.x);
    }
    if (ends.size === 0) return null;

    // A state is a cell and the way it was entered; costs are small, so buckets order them.
    const cost = new Int32Array(width * height * 4).fill(-1);
    const came = new Int32Array(width * height * 4).fill(-1);
    const buckets: number[][] = [];
    const offer = (state: number, price: number, before: number) => {
      if (cost[state]! >= 0 && cost[state]! <= price) return;
      cost[state] = price;
      came[state] = before;
      (buckets[price] ??= []).push(state);
    };
    for (const start of starts) {
      const ok = start.on ? border(start) && !this.taken[start.y * width + start.x] : this.blank(start.x, start.y);
      if (ok) offer((start.y * width + start.x) * 4 + start.face, start.cost, -1);
    }
    let best = -1;
    let bestPrice = Number.POSITIVE_INFINITY;
    for (let price = 0; price < buckets.length && price < bestPrice; price++) {
      for (const state of buckets[price] ?? []) {
        if (cost[state] !== price) continue;
        const end = ends.get(state);
        if (end !== undefined && price + end < bestPrice) { best = state; bestPrice = price + end; }
        const at = state >> 2;
        if (on.has(at)) continue;
        const x = at % width;
        const y = (at - x) / width;
        const heading = state & 3;
        // A crossed frame or way is left the way it was entered.
        const straight = used[at] !== 0 || frame(at) !== undefined;
        for (let d = 0; d < 4; d++) {
          if (d === (heading + 2) % 4 || (straight && d !== heading)) continue;
          const nx = x + STEPS[d]![0];
          const ny = y + STEPS[d]![1];
          const next = ny * width + nx;
          if (!open(nx, ny, d) && !(nx >= 0 && nx < width && on.has(next) && ends.has(next * 4 + d))) continue;
          // Beside another that runs the same way, the two are harder to follow.
          const run = d % 2 ? RUNS_DOWN : RUNS_ACROSS;
          const beside = d % 2 ? used[next - 1] === run || used[next + 1] === run : used[next - width] === run || used[next + width] === run;
          offer(next * 4 + d, price + 1 + (d === heading ? 0 : TURN) + (used[next] ? CROSSING : 0) + (beside ? 1 : 0), state);
        }
      }
    }
    if (best < 0) return null;
    const states: number[] = [];
    for (let state = best; state >= 0; state = came[state]!) states.push(state);
    states.reverse();
    const at = states.map((state) => state >> 2);
    if (new Set(at).size !== at.length) return null;
    const glyphs = states.slice(0, -1).map((state, i) => {
      const enter = state & 3;
      const leave = states[i + 1]! & 3;
      if (i === 0 && !used[at[i]!]) {
        const startChar = this.rows[(at[i]! / width) | 0]![at[i]! % width];
        if (startChar === "─" || startChar === "━") return leave === 3 ? "┴" : leave === 1 ? "┬" : "┼";
      }
      if (enter !== leave) return BENDS[`${enter}${leave}`]!;
      if (used[at[i]!] || frame(at[i]!)) return "┼";
      return enter % 2 ? "│" : "─";
    });
    at.forEach((cell, i) => {
      const enter = states[i]! & 3;
      // Its first cell too: one that leaves straight may be crossed, so it does not wall off a lane.
      const through = i < at.length - 1 && !used[cell] && (states[i + 1]! & 3) === enter;
      used[cell] = through ? (enter % 2 ? RUNS_DOWN : RUNS_ACROSS) : TAKEN;
    });
    return { cells: at.map((cell) => ({ x: cell % width, y: (cell / width) | 0 })), glyphs };
  }
}

/** `text` written over the cells of a styled line from that one on. */
export function put(lines: string[], { x, y }: Cell, text: string): void {
  const line = lines[y];
  if (line === undefined) return;
  const wide = visibleWidth(text);
  lines[y] = `${sliceByColumn(line, 0, x, true)}${" ".repeat(Math.max(0, x - visibleWidth(line)))}${text}${sliceByColumn(line, x + wide, Math.max(0, visibleWidth(line) - x - wide), true)}`;
}

/** An escape sequence, as the themes and the cursor marker write them. */
const CODE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]_][^\x07\x1b]*(?:\x07|\x1b\\))/y;
const segmenter = new Intl.Segmenter();

/**
 * `put` for all the cells of one row: writes that do not overlap are made in one reading of the line, where each `put`
 * reads it all again. One that lands on another starts the next reading, so it goes over it.
 */
export function putRow(lines: string[], y: number, writes: Array<[x: number, text: string]>): void {
  if (lines[y] === undefined) return;
  let apart: Array<{ x: number; end: number; text: string }> = [];
  for (const [x, text] of writes) {
    const end = x + visibleWidth(text);
    if (apart.some((other) => other.x < end && x < other.end)) {
      lines[y] = writeApart(lines[y], apart);
      apart = [];
    }
    apart.push({ x, end, text });
  }
  lines[y] = writeApart(lines[y], apart);
}

/** `line` with each of `runs`, none over another, written at its cell. */
function writeApart(line: string, runs: Array<{ x: number; end: number; text: string }>): string {
  runs.sort((a, b) => a.x - b.x);
  let out = "", styles = "", column = 0, at = 0;
  const pending: Array<{ text: string; wide: number }> = [];
  /** The next character of the line before `limit`, with the escape sequences on the way handed to `code`. */
  const next = (limit: number, code: (sequence: string) => void): { text: string; wide: number } | undefined => {
    while (column < limit) {
      if (pending.length) return pending.shift();
      if (at >= line.length) return undefined;
      CODE.lastIndex = at;
      const found = line.charCodeAt(at) === 27 ? CODE.exec(line) : null;
      if (found) { code(found[0]); at += found[0].length; continue; }
      let end = line.indexOf("\x1b", at + 1);
      if (end < 0) end = line.length;
      for (const { segment } of segmenter.segment(line.slice(at, end))) pending.push({ text: segment, wide: visibleWidth(segment) });
      at = end;
    }
    return undefined;
  };
  for (const run of runs) {
    for (let char; (char = next(run.x, (sequence) => { out += sequence; styles += sequence; }));) {
      // A wide one cut in two leaves blank what is left of it.
      if (column + char.wide > run.x) { pending.unshift(char); break; }
      out += char.text;
      column += char.wide;
    }
    out += " ".repeat(Math.max(0, run.x - column)) + run.text;
    for (let char; (char = next(run.end, (sequence) => { styles += sequence; }));) column += char.wide;
    column = Math.max(column, run.end);
    // What was open where the line goes on is open again, whatever the write closed.
    out += styles;
  }
  return out + pending.map((char) => char.text).join("") + line.slice(at);
}
