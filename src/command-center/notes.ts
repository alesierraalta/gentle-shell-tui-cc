// What sessions tell each other, as GPUI's command_center.rs keeps it: the lights' turns, what each message says for
// six seconds, one note for a notice to many, and what was seen of each session's notice.
import { sliceByColumn, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { sessionKey } from "../protocol/sessions.ts";
import type { SessionView } from "../protocol/types.ts";
import { CLEARS, type End, LightQueue, LINGERS, TRAVEL } from "./links.ts";
import { cardNotice, type NoticeSeen, seenNotice } from "./notices.ts";
import { fit, KIND_COLOR, letterText, onBg, type Paint, ROLE, SURFACE, wrap } from "./text.ts";
import type { Drafts } from "./view.ts";

/** How long a note stays once it arrived. */
const STAYS = 6000;
/** The lines at most of a note's message over a card. */
const NOTE_LINES = 3;
/** GPUI's LETTER_MOST: the letters at most of a note's message. */
const LETTER_MOST = 160;

export type Kind = keyof typeof KIND_COLOR;
/** A message as it is told: `who` heads its note over a card, `names` in the panel's list. `field` is the message box. */
export interface Told { from: End | "field" | null; to: End; who: string; names: [from: string, to: string]; text: string; kind: Kind }
/** A note as it is drawn: `on` is where it goes over the map, `head` and `title` over a card and in the list. */
export interface NoteView { id: number; on: End; head: string; title: string; text: string; kind: Kind; from: Told["from"]; to: End }
/** What is kept of the screen from one time it shows to the next. */
export interface Kept { seen: Map<string, NoticeSeen>; own?: { to: string; text: string; at: number } }

const keptFor = new WeakMap<Drafts, Kept>();
export const keptBy = (owner: Drafts): Kept => keptFor.get(owner) ?? keptFor.set(owner, { seen: new Map() }).get(owner)!;

export const endKey = (end: End) => ("box" in end ? end.box : end.session);
const sender = (from: Told["from"]) => (from === null || from === "field" ? String(from) : endKey(from));
/** Between two sessions, or one and a machine's box: what leaves a trail, and what a notice is made of. */
const between = ({ from, to }: Told) => from !== null && from !== "field" && endKey(from) !== endKey(to);

interface Note { id: number; told: Told; count: number; many: number; arrives: number; comes: number; read: number; onCard: boolean; inList: boolean; held: boolean; overWith: boolean }
/** What a session writes to others, one message after the other. */
interface Notice { from: string; to: Set<string>; until: number; text: string; answers: boolean }

const onOf = (note: Note): End => (note.many === 1 ? note.told.to : note.told.from as End);
const up = (note: Note, now: number) => note.held || now < note.read;

export class Traffic {
  private readonly queue: LightQueue<Told>;
  private notes: Note[] = [];
  private notices: Notice[] = [];
  private made = 0;
  private beside: boolean | undefined;
  private readonly kept: Kept;

  constructor(kept: Kept) {
    this.kept = kept;
    this.queue = new LightQueue<Told>((told) => this.toMany(told), ({ told, count, start }) => {
      if (this.toMany(told)) return;
      const arrives = told.from === null ? start : start + TRAVEL;
      this.note(told, count, 1, arrives, arrives + STAYS, start);
    });
  }

  tell(told: Told, now: number): void {
    const from = sender(told.from);
    const to = endKey(told.to);
    if (told.from === "field") this.kept.own = { to, text: told.text, at: now };
    this.notice(told, now);
    this.queue.tell([from, to].sort().join("\n"), from, to, told, now, between(told));
    this.queue.step(now);
  }

  /** The lights that are on; `cleared` is how much of its trail's clearing passed, absent where it leaves none. */
  lights(now: number) {
    return this.queue.step(now).map(({ told, start, trail }) => ({
      from: told.from, to: told.to, kind: told.kind, start,
      travelled: told.from === null ? 1 : Math.min(1, (now - start) / TRAVEL),
      ...(trail ? { trail: Math.max(0, Math.min(1, (now - start - TRAVEL - LINGERS) / CLEARS)) } : {}),
    }));
  }

  /** No subagent is on the map any more: what goes to one or comes from one neither waits nor moves. */
  withoutSubagents(): void {
    const has = ({ from, to }: Told) => "agent" in to || (from !== null && from !== "field" && "agent" in from);
    this.queue.drop(has);
    this.notes = this.notes.filter((note) => !has(note.told));
  }

  /** Drops non-drawable lights whose session ends are gone; keeps notes when the receiving end survives. */
  withoutSessions(present: ReadonlySet<string>): void {
    const gone = (end: End) => "session" in end && !present.has(end.session);
    const hasLight = ({ from, to }: Told) => gone(to) || (from !== null && from !== "field" && gone(from));
    this.queue.drop(hasLight);
    this.notes = this.notes.filter((note) => !gone(note.told.to));
  }

  get own(): Kept["own"] { return this.kept.own; }

  /** Whether the notes go in the panel; where that changes, the ones that were there go. */
  place(beside: boolean, now: number): boolean {
    if (this.beside === beside) return false;
    if (this.beside !== undefined) this.notes = this.notes.filter((note) => note.arrives > now);
    this.beside = beside;
    return true;
  }

  /** Over the cards: none while they go in the panel. */
  over(now: number): NoteView[] {
    this.step(now);
    return this.beside ? [] : this.notes.filter((note) => note.onCard && note.arrives <= now).map(viewOf);
  }

  /** In the panel, the newest first, each where it came. */
  listed(now: number): NoteView[] {
    this.step(now);
    return this.notes.filter((note) => note.inList && note.arrives <= now).sort((a, b) => b.comes - a.comes || b.id - a.id).map(viewOf);
  }

  /** The mouse is on the note `id`, or on none; whether that changed. */
  hold(id: number | null, now: number): boolean {
    let changed = false;
    for (const note of this.notes) {
      const held = note.id === id && up(note, now);
      if (held === note.held) continue;
      if (note.held) note.read = Math.max(note.read, now);
      note.held = held;
      changed = true;
    }
    return changed;
  }

  /** When something changes by itself next; null when it holds still. */
  next(now: number): number | null {
    const times = [this.queue.next(now), ...this.notes.flatMap((note) => [note.arrives, note.held ? null : note.read])]
      .filter((time): time is number => time !== null && time > now);
    return times.length ? Math.min(...times) : null;
  }

  /** Choosing a note chooses who wrote, or who got it when it answers its notice; the second one when the first cannot be. */
  leads(id: number, sessions: SessionView[]): End[] {
    const note = this.notes.find((n) => n.id === id);
    if (!note) return [];
    const { from, to } = note.told;
    if (from === null || from === "field" || "box" in from) return [to];
    const find = (end: End) => sessions.find((s) => sessionKey(s) === endKey(end));
    const writes = find(from);
    const answers = writes !== undefined && find(to)?.told?.recipients.some((one) => one.answer !== undefined
      && (one.address === writes.id || (writes.activation !== undefined && one.address.endsWith(`/${writes.activation}`))));
    return answers ? [to, from] : [from, to];
  }

  /** The chosen card's line, as it was when it was chosen: the map does not move under its arrows. */
  private held?: { of: string; line: string | null };

  /** The card's line of its session's last notice, until it was seen. */
  mark(s: SessionView): string | null {
    const of = sessionKey(s);
    return this.held?.of === of ? this.held.line : cardNotice(s, this.kept.seen.get(of));
  }

  /** `s` is the chosen session whose conversation the panel shows, if any: showing it is seeing its notice. */
  read(s?: SessionView): void {
    if (this.held?.of !== (s && sessionKey(s))) this.held = undefined;
    if (!s) return;
    if (!this.held) this.held = { of: sessionKey(s), line: this.mark(s) };
    else if (this.held.line !== null) this.held.line = cardNotice(s) ?? this.held.line;
    if (s.told) this.kept.seen.set(sessionKey(s), seenNotice(s.told));
  }

  private step(now: number): void {
    this.queue.step(now);
    this.notes = this.notes.filter((note) => up(note, now)).sort((a, b) => a.arrives - b.arrives);
    // Over each one there is the last one that arrived.
    const taken = new Set<string>();
    for (let i = this.notes.length - 1; i >= 0; i--) {
      const note = this.notes[i]!;
      const on = endKey(onOf(note));
      if (taken.has(on)) note.onCard = false;
      if (note.arrives <= now) taken.add(on);
    }
    this.notes = this.notes.filter((note) => note.inList || note.onCard);
  }

  private toMany(told: Told): boolean {
    return this.notices.some((notice) => notice.from === sender(told.from) && notice.to.size > 1 && notice.to.has(endKey(told.to)));
  }

  private closeNotice(from: string): void {
    this.notices = this.notices.filter((notice) => notice.from !== from);
    for (const note of this.notes) if (sender(note.told.from) === from) note.overWith = true;
  }

  /**
   * What a session writes to different ones while what it wrote before is up is one notice, which a single note over it
   * says; what the user writes to it begins another.
   */
  private notice(told: Told, now: number): void {
    if (told.from === "field") return this.closeNotice(endKey(told.to));
    if (!between(told) || "box" in (told.from as End)) return;
    const from = sender(told.from);
    const its = (note: Note) => sender(note.told.from) === from && !note.overWith;
    const isUp = this.notes.some((note) => its(note) && up(note, now));
    this.notices = this.notices.filter((notice) => now < notice.until || (isUp && notice.from === from));
    // What answers one is told to others too only when it says the same.
    const answers = told.kind === "reply";
    const apart = this.notices.find((notice) => notice.from === from && (answers || notice.answers) && notice.text !== told.text);
    if (apart) {
      if (answers && !apart.answers) return;
      this.closeNotice(from);
    }
    let notice = this.notices.find((n) => n.from === from);
    if (!notice) this.notices.push(notice = { from, to: new Set(), until: now, text: "", answers });
    const read = now + TRAVEL + STAYS;
    notice.until = read;
    notice.text = told.text;
    notice.answers &&= answers;
    notice.to.add(endKey(told.to));
    const many = notice.to.size;
    if (many === 1) return;
    // The note of the first one, over who got it, goes: in the list it is the one of them all.
    let first: { comes: number; id: number } | undefined;
    for (const note of this.notes) {
      if (note.many !== 1 || !its(note) || !notice.to.has(endKey(note.told.to)) || !note.inList) continue;
      if (note.arrives <= now && up(note, now) && (!first || note.comes < first.comes)) first = { comes: note.comes, id: note.id };
      note.id = ++this.made;
      note.inList = false;
      note.onCard &&= note.arrives <= now;
      note.read = Math.min(note.read, now);
      note.held = false;
    }
    this.notes = this.notes.filter((note) => note.inList || note.onCard);
    const there = this.notes.find((note) => note.many > 1 && its(note) && up(note, now));
    if (there) Object.assign(there, { told, many, arrives: now, read, onCard: true });
    else {
      const note = this.note(told, 1, many, now, read, now);
      if (first) Object.assign(note, first);
    }
  }

  private note(told: Told, count: number, many: number, arrives: number, read: number, now: number): Note {
    const note: Note = { id: ++this.made, told, count, many, arrives, comes: arrives, read, onCard: true, inList: true, held: false, overWith: false };
    // The one that is there waits for it, and only changes.
    const on = endKey(onOf(note));
    for (const before of this.notes) if (before.onCard && endKey(onOf(before)) === on && up(before, now)) before.read = Math.max(before.read, arrives);
    this.notes.push(note);
    return note;
  }
}

/** The message as a note says it: plain, without marks, and no longer than GPUI's letters. */
const said = (text: string) => {
  const letters = Array.from(letterText(text));
  return letters.length > LETTER_MOST ? `${letters.slice(0, LETTER_MOST - 1).join("")}…` : letters.join("");
};

function viewOf(note: Note): NoteView {
  const { told, count, many } = note;
  const [from, to] = told.names;
  const more = count > 1 ? ` (${count})` : "";
  return {
    id: note.id, on: onOf(note), from: told.from, to: told.to, kind: told.kind, text: said(told.text),
    head: many > 1 ? `To ${many} sessions` : `${told.who}${more}`,
    title: `${from} → ${many > 1 ? `${many} sessions` : `${to}${more}`}`,
  };
}

/** A note over the map: who it is from and up to three lines of it, `width` wide. */
export function noteBox({ head, text, kind }: NoteView, width: number, paint: Paint): string[] {
  const room = Math.max(1, width - 1);
  const whole = wrap(text, room);
  const lines = whole.slice(0, NOTE_LINES);
  if (whole.length > NOTE_LINES) {
    const last = lines[NOTE_LINES - 1]!;
    lines[NOTE_LINES - 1] = `${visibleWidth(last) < room ? last.trimEnd() : sliceByColumn(last, 0, room - 1, true)}…`;
  }
  const color = KIND_COLOR[kind];
  const row = (words: string) => onBg(paint, SURFACE.chosen, `${paint.fg(color, "▌")}${words}`);
  return [row(paint.fg(color, paint.bold(fit(head, room)))), ...lines.map((line) => row(paint.fg(ROLE.text, fit(line, room))))];
}

/**
 * The notes under what the panel says: who wrote to whom and all of the message, the newest on top, as many as fit in
 * `room` lines, always the newest. `marks` are the lines of each one.
 */
export function notedRows(notes: NoteView[], width: number, room: number, paint: Paint): { lines: string[]; marks: Array<[line: number, id: number]> } {
  const lines: string[] = [];
  const marks: Array<[number, number]> = [];
  for (const [i, note] of notes.entries()) {
    const rows = [paint.fg(KIND_COLOR[note.kind], paint.bold(truncateToWidth(note.title, width, "…"))), ...wrap(note.text, width).map((line) => paint.fg(ROLE.text, line))];
    if (i > 0 && lines.length + rows.length + 1 > room) break;
    lines.push("");
    for (const row of rows) { marks.push([lines.length, note.id]); lines.push(row); }
  }
  return { lines, marks };
}
