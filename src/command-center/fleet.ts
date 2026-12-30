// What the fleet means to the Command Center, free of drawing: names, order, who needs the user, the shared traffic.
import type { ActionOutcome, ExchangeView, MessageView, PartyView, SessionView, SubagentView, TurnView } from "../protocol/index.ts";
import { sessionKey } from "../protocol/sessions.ts";
import { hostname } from "node:os";
import { fit, oneLine } from "./text.ts";
import { failedOf } from "./outcomes.ts";

const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
export const projectOf = (s: SessionView) => oneLine(lastPart(s.project.cwd)) || "no project";
export const nameOf = (s: SessionView) => oneLine(s.name ?? "") || oneLine(lastPart(s.project.cwd)) || oneLine(s.id).slice(0, 8) || "session";
export const agentName = (a: SubagentView) => oneLine(a.name) || oneLine(a.id) || "subagent";
/** The end of the id: ids start with their time, which sessions opened together share. */
export const shortId = (s: SessionView) => oneLine(s.id).slice(-8);

/** The name within `width`; when another session's looks the same there, where it is follows, as GPUI's "title · place". */
export function titleOf(s: SessionView, sessions: SessionView[], width: number, local = hostname()): string {
  const shown = (x: SessionView) => fit(nameOf(x), width).trimEnd();
  const twins = sessions.filter((x) => sessionKey(x) !== sessionKey(s) && shown(x) === shown(s));
  if (twins.length === 0) return shown(s);
  const place = (x: SessionView) => (x.machine !== null && x.machine !== local ? `${oneLine(x.machine)} · ${projectOf(x)}` : projectOf(x));
  if (twins.every((x) => place(x) !== place(s))) return `${shown(s)} · ${place(s)}`;
  // Where the place is the same too it says nothing: only the id tells which one is closed or written to.
  return `${shown(s)} · ${twins.every((x) => shortId(x) !== shortId(s)) ? shortId(s) : oneLine(s.id)}`;
}

export const needsYou = (s: SessionView) => s.question !== null || s.state === "blocked";

/** What was at work when last looked at, and what has stopped since and was not opened; by `sessionKey`. */
export type Finished = Map<string, "busy" | "unseen">;
/** The session Pi itself is in is seen as it happens. `listed` says whether a machine's sessions are all there. */
export function noteFinished(known: Finished, sessions: SessionView[], current: string | null, listed: (machine: string) => boolean): void {
  const live = new Set(sessions.map(sessionKey));
  for (const key of known.keys()) if ((!live.has(key) && listed((JSON.parse(key) as [string])[0])) || key === current) known.delete(key);
  for (const s of sessions) {
    const key = sessionKey(s);
    // Waiting is background work and blocked a question: the turn is not over.
    // Read from a transcript, or last known: it could be wrong, so it tells nothing either way.
    if (key === current || s.inferred || s.unreachable) continue;
    if (s.state !== "idle" || s.question !== null || s.activeSubagents > 0) known.set(key, "busy");
    else if (known.get(key) === "busy") known.set(key, "unseen");
  }
}

/** Sessions left for later, each with the question it asked then, in the order they were put off; by `sessionKey`. */
export type PutOff = Map<string, string>;
export const askedOf = (s: SessionView) => JSON.stringify([s.question?.toolCallId ?? null, s.question?.openedAt ?? null]);
/** Without a question to tell by, a put off session is forgotten once it stops needing the user. */
export const UNTOLD = JSON.stringify([null, null]);

/** Who waits for the user, as GPUI: oldest question first, the put off ones last. A new question ends the putting off. */
export function queueOf(sessions: SessionView[], later: PutOff, keep?: string): SessionView[] {
  const order = [...later.keys()];
  const place = (s: SessionView) => (later.get(sessionKey(s)) === askedOf(s) ? order.indexOf(sessionKey(s)) : -1);
  const age = (s: SessionView) => s.question?.openedAt ?? Number.MAX_VALUE;
  // Nothing can be done for one out of reach, so it does not wait in the queue.
  return sessions.filter((s) => (needsYou(s) && !s.unreachable) || sessionKey(s) === keep).sort((a, b) => place(a) - place(b) || age(a) - age(b));
}

/** The session to go to after answering `id`: the one behind it in the queue, round to the start. */
export function nextWaiting(sessions: SessionView[], key: string, later: PutOff): SessionView | undefined {
  // The answered one holds its place even when its question is already gone from the files.
  const queue = queueOf(sessions, later, key);
  const here = queue.findIndex((s) => sessionKey(s) === key && needsYou(s));
  return [...queue.slice(here + 1), ...queue.slice(0, here + 1)].find((s) => sessionKey(s) !== key);
}

/** How long its question has waited, as GPUI words it; empty under a minute or when unknown. */
export function waitOf(s: SessionView): string {
  const since = s.question?.openedAt;
  const minutes = since == null ? 0 : Math.floor((Date.now() - since) / 60_000);
  if (minutes < 1) return "";
  return minutes < 60 ? `${minutes} min` : minutes < 1440 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 1440)} d`;
}

const plain = (text: string) => oneLine(text).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const finds = (query: string, texts: Array<string | null>) => texts.some((text) => text !== null && plain(text).includes(plain(query)));
/** Found by itself: its name, where it is or what it asks. Else by a subagent. */
export const foundItself = (s: SessionView, query: string) =>
  finds(query, [nameOf(s), projectOf(s), s.machine, ...(s.question?.parts.flatMap((p) => [p.header, p.question]) ?? [])]);
export const foundAgent = (a: SubagentView, query: string) => finds(query, [agentName(a), a.step]);
export const found = (s: SessionView, query: string) => foundItself(s, query) || s.subagents.some((a) => foundAgent(a, query));

/** GPUI's cards per box. */
const CARDS_MOST = 12;

/** The states of GPUI's folded line that are published here, in the order it counts them. */
export const FOLD_STATES = ["needs-you", "working", "failed", "finished", "idle", "away"] as const;
export type FoldState = (typeof FOLD_STATES)[number];

export function foldStateOf(s: SessionView, finished: boolean): FoldState {
  if (s.unreachable) return "away";
  if (needsYou(s)) return "needs-you";
  if (failedOf(s)) return "failed";
  if (s.state === "working" || s.state === "waiting" || s.jobs.running.length > 0 || s.subagents.some((a) => a.running)) return "working";
  return finished ? "finished" : "idle";
}

/** Which sessions with nothing going on take the room for cards first; absent for those that always have one. */
const TURNS: Partial<Record<FoldState, number>> = { finished: 0, idle: 1, away: 2 };

/** Each machine's places, kept from one drawing to the next: the session in every place, `null` in a blank one. */
export type Places = Map<string, { cards: Array<string | null>; pills: Array<string | null>; past: Set<string> }>;
export interface Boxed { cards: Array<SessionView | null>; folded: SessionView[]; pills: Array<SessionView | null> }
export interface BoxOptions {
  /** By `sessionKey`: the sessions that wrote to each other, the chosen one and the ones that stay where they are. */
  tied: ReadonlySet<string>; chosen: string | null; held: readonly string[]; current: string | null; open: boolean;
  finished: (s: SessionView) => boolean;
}

/** GPUI's `machine_box`: which of a machine's sessions, in the app's order, are cards and which fold, each in its place. */
export function boxOfMachine(sessions: SessionView[], machine: string, places: Places | undefined, o: BoxOptions): Boxed {
  const slots = places?.get(machine) ?? { cards: [], pills: [], past: new Set<string>() };
  places?.set(machine, slots);
  // With no memory of the places, what is held is taken to have had a card.
  const had = (key: string) => (places ? slots.cards.includes(key) : !o.open);
  const stays = (key: string) => o.chosen === key || (o.held.includes(key) && had(key));
  const cards: SessionView[] = [], alone: Array<{ s: SessionView; turn: number }> = [], folded: SessionView[] = [];
  for (const s of sessions) {
    const key = sessionKey(s);
    // A state only guessed from a transcript could be wrong, so it never folds.
    const turn = s.inferred ? undefined : TURNS[foldStateOf(s, o.finished(s))];
    if (o.held.includes(key) && slots.pills.includes(key)) folded.push(s);
    else if (turn === undefined || o.tied.has(key) || key === o.current) cards.push(s);
    else alone.push({ s, turn });
  }
  const place = (s: SessionView) => {
    const at = slots.past.has(sessionKey(s)) ? -1 : slots.cards.indexOf(sessionKey(s));
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  };
  alone.sort((a, b) => a.turn - b.turn || place(a.s) - place(b.s));
  const room = Math.max(0, CARDS_MOST - cards.length);
  cards.push(...alone.slice(0, room).map((a) => a.s));
  slots.past = new Set();
  for (const { s } of alone.slice(room)) {
    if (stays(sessionKey(s))) { slots.past.add(sessionKey(s)); cards.push(s); } else folded.push(s);
  }
  const rank = (s: SessionView) => FOLD_STATES.indexOf(foldStateOf(s, o.finished(s)));
  folded.sort((a, b) => rank(a) - rank(b));
  const inOrder = sessions.filter((s) => cards.includes(s));
  return { cards: settle(slots.cards, inOrder, o.held), folded, pills: settle(slots.pills, o.open ? folded : [], o.held) };
}

/**
 * Gives each session its place: the one it had, else the first free one, else the end. A place nobody takes closes,
 * unless something is held. `slots` is left as what was drawn.
 */
function settle(slots: Array<string | null>, sessions: SessionView[], held: readonly string[]): Array<SessionView | null> {
  let settled: Array<SessionView | null> = slots.map(() => null);
  const fresh: SessionView[] = [];
  for (const s of sessions) {
    const at = slots.indexOf(sessionKey(s));
    if (at < 0) fresh.push(s);
    else settled[at] = s;
  }
  settled = settled.map((s) => s ?? fresh.shift() ?? null).concat(fresh);
  if (settled.some((s) => s !== null && held.includes(sessionKey(s)))) {
    while (settled.length && settled.at(-1) === null) settled.pop();
  } else settled = settled.filter((s) => s !== null);
  slots.splice(0, slots.length, ...settled.map((s) => (s ? sessionKey(s) : null)));
  return settled;
}

/** What a session's feed says of itself now; a message just sent counts as work until this moves. */
export const feedStamp = (s: SessionView) => JSON.stringify([s.updatedAt, s.activeAt ?? null, s.state]);

/** `sessions` with the just-written ones at work, by `sessionKey` and the stamp they had when written to. */
export function asWritten(sessions: SessionView[], written: ReadonlyMap<string, string>): SessionView[] {
  return sessions.map((s) => (written.get(sessionKey(s)) === feedStamp(s) && !s.unreachable ? { ...s, state: "working" as const } : s));
}

const endsOf = (path: string) => [...path.matchAll(/\//g)].map((m) => path.slice(m.index + 1)).reverse();

/** GPUI's `tell_apart` for projects: two folders of one machine with the same name say the end of where they are. */
export function projectLabels(sessions: SessionView[]): (s: SessionView) => string {
  const folder = (s: SessionView) => s.project.cwd.replaceAll("\\", "/").replace(/\/+$/, "");
  const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
  const alike = new Map<string, Set<string>>();
  for (const s of sessions) {
    const name = JSON.stringify([s.machine, projectOf(s)]);
    alike.set(name, (alike.get(name) ?? new Set()).add(folder(s)));
  }
  return (s) => {
    const own = folder(s);
    const others = [...(alike.get(JSON.stringify([s.machine, projectOf(s)])) ?? [])].filter((path) => path !== own).map(parent);
    const at = parent(own);
    if (others.length === 0 || at === "") return projectOf(s);
    const end = endsOf(at).find((part) => part !== "" && !others.some((other) => other === part || other.endsWith(`/${part}`)));
    return `${projectOf(s)} (${oneLine(end ?? at)})`;
  };
}

/** A stable order, so a live update never shuffles the cards. The user's own session leads. */
export function ordered(sessions: SessionView[], current: string | null): SessionView[] {
  const key = (s: SessionView) => [sessionKey(s) === current ? "0" : "1", projectOf(s), nameOf(s), s.id, s.machine].join("\u0000");
  return [...sessions].sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

export const isExchange = (message: MessageView): message is ExchangeView => message.to !== null;
export const isTurn = (message: MessageView): message is TurnView => message.to === null;

/** The session's name when it is live, else the published label. A label alone never points to a session. */
export function partyName(party: PartyView, sessions: SessionView[], unknown: string): string {
  const { sessionId, label, machine } = party;
  const session = sessions.find((s) => isParty(party, s));
  return session ? nameOf(session) : oneLine(label ?? "") || (sessionId === null ? unknown : `session ${oneLine(sessionId).slice(0, 8)}${machine ? ` on ${oneLine(machine)}` : ""}`);
}

/** Whether this end is that session: the id and the machine, since ids repeat. */
export const isParty = ({ sessionId, machine }: PartyView, s: SessionView) => sessionId === s.id && (machine ?? s.machine) === s.machine;

export interface Turn { session: SessionView; message: MessageView }

/** The published messages of every session, oldest first. One without a time stays after the one before it. */
export function trafficOf(sessions: SessionView[]): Turn[] {
  const turns = sessions.flatMap((session) => {
    let last = 0;
    return session.messages.map((message) => ({ session, message, order: (last = message.at ?? last) }));
  });
  return turns.sort((a, b) => a.order - b.order);
}

export const delivered = (outcome: ActionOutcome) => outcome.status === "accepted" || outcome.status === "consumed" || outcome.status === "queued";

export function outcomeWords(outcome: ActionOutcome): string {
  if (outcome.status === "rejected" && outcome.code === "not_attributable") return "not sent: it could not be kept apart from your own answers. Answer it in its own session";
  switch (outcome.status) {
    case "accepted": return "accepted by the session";
    case "consumed": return "picked up by the session; the result is unknown";
    case "queued": return "queued; the session runs it when it next reads its inbox";
    case "rejected": return outcome.code === "question_changed" ? oneLine(outcome.message) : `rejected: ${oneLine(outcome.message) || "no reason given"}`;
    case "timeout": return outcome.retracted ? "no answer in time; it was taken back and will not run" : "no answer in time; it may still run";
    case "unavailable": return `not sent: ${outcome.reason}`;
  }
}

const capital = (text: string) => { const [first = "", ...rest] = text; return `${first.toUpperCase()}${rest.join("")}`; };
const agentTitle = (real: string) => capital(real.replace(/^gentle-ai-(?=.)/, ""));

/** Who a message is from and to, a subagent called as on its card. */
export function partiesOf(message: ExchangeView, sessions: SessionView[]): [from: string, to: string] {
  const say = (party: PartyView, unknown: string) => {
    const name = partyName(party, sessions, unknown);
    return message.subagent && party.sessionId === null ? agentTitle(name) : name;
  };
  return [say(message.from, "unknown sender"), say(message.to, "unknown recipient")];
}

/** GPUI's names: its own prefix gone, capitalised, and numbered when two share one; `real` is what the session knows. */
export function subagentNames(s: SessionView): Array<{ name: string; real: string }> {
  const raw = s.subagents.map(agentName);
  return raw.map((real, i) => {
    const number = raw.filter((other) => other === real).length > 1 ? ` ${raw.slice(0, i + 1).filter((other) => other === real).length}` : "";
    return { name: `${agentTitle(real)}${number}`, real: `${real}${number}` };
  });
}

/** The to-do as GPUI counts it: dropped tasks are no part of it. */
export function toDoOf({ tasks }: SessionView): { done: number; total: number; current: string; states: string[] } {
  const items = tasks.items.filter((t) => t.state !== "dropped");
  if (tasks.items.length === 0) return { done: tasks.done, total: tasks.total, current: oneLine(tasks.current ?? ""), states: [] };
  const now = items.find((t) => t.state === "in_progress");
  return { done: items.filter((t) => t.state === "done").length, total: items.length, current: oneLine(now?.title ?? tasks.current ?? ""), states: items.map((t) => t.state) };
}

/** The session's latest words: the turn it publishes, else what its transcript ends with. */
export const lastWordsOf = (s: SessionView): { text: string; at: number | null } | null =>
  s.messages.filter(isTurn).filter((m) => m.from === "agent").at(-1) ?? s.said ?? null;

