// What outlives the overlay: unsent text on disk, a new session's first message until there is proof of it,
// and sessions being closed or started again. The view draws it and takes the presses.
import { openDrafts, parseNewBound, REMOTE_NEW_PREFIX, type DraftsProblem, type SavedDrafts, type SavedMessage } from "../drafts/store.ts";
export { parseNewBound, REMOTE_NEW_PREFIX };
import type { Closed, Herdr, Target } from "../herdr/index.ts";
import type { SessionView } from "../protocol/index.ts";
import { sessionKey } from "../protocol/sessions.ts";
import { oneLine } from "./text.ts";
import { isTurn, needsYou } from "./fleet.ts";
import { placeName, realPathOf } from "./places.ts";
import type { Composer, Drafts } from "./view.ts";

/** Where a new session starts: machine (null for this machine) and folder path. */
export interface Destination {
  readonly machine: string | null;
  readonly folder: string;
}

/** One place that compares two destinations: real paths only for this machine, exact text for another. */
export function sameDestination(a: Destination, b: Destination): boolean {
  if (a.machine !== b.machine) return false;
  if (a.machine !== null) return a.folder === b.folder;
  return realPathOf(a.folder) === realPathOf(b.folder);
}

/** One place that says which local folder relative paths start from. */
export function localBaseOf(d: Destination, localCwd: string): string {
  return d.machine === null ? d.folder : localCwd;
}

/** One place that formats a destination for people. */
export function formatDestination(d: Destination): string {
  const name = placeName(d.folder);
  return d.machine ? `on ${oneLine(d.machine)} in ${name}` : `in ${name}`;
}

/** One place that extracts the destination of a new-session composer, if any. */
export function destinationOf(c: Composer): Destination | null {
  const target = parseNewBound(c.bound?.as);
  if (!target) return null;
  return { machine: c.machine ?? target.machine ?? null, folder: target.folder };
}

/** One place that derives both bound and destination of a kept or saved draft. */
export function draftTarget(
  bound: { to: string | null; as: string; held?: boolean } | null | undefined,
  machine?: string | null,
  folder?: string | null,
): { bound: { to: string | null; as: string; held?: boolean } | null; destination: Destination | null } {
  if (bound?.to) return { bound, destination: null };
  const parsed = parseNewBound(bound?.as);
  if (parsed) return { bound: bound ?? null, destination: { machine: machine ?? parsed.machine ?? null, folder: parsed.folder } };
  if (folder) {
    return {
      bound: { ...bound, to: null, as: formatNewBound(folder, machine) },
      destination: { machine: machine ?? null, folder },
    };
  }
  if (machine) {
    return {
      bound: { ...bound, to: null, as: `${REMOTE_NEW_PREFIX}${machine}`, held: true },
      destination: null,
    };
  }
  if (bound?.as.startsWith(REMOTE_NEW_PREFIX)) {
    return { bound: { ...bound, held: true }, destination: null };
  }
  return { bound: bound ?? null, destination: null };
}

/** One place that derives the destination of a kept or saved draft. */
export function draftDestination(bound: { to: string | null; as: string } | null | undefined, machine?: string | null, folder?: string | null): Destination | null {
  return draftTarget(bound, machine, folder).destination;
}

export type FileOf = (id: string, cwd: string) => string | null;

// ---- Unsent text on disk ----

const saved = (drafts: Drafts, machine: string): SavedDrafts => {
  const text = drafts.field.getValue();
  return {
    box: drafts.field.empty() ? null : { text, to: drafts.to, bound: drafts.bound, images: drafts.field.images, ...(drafts.field.files.length ? { files: drafts.field.files } : {}) },
    messages: [...drafts.composers.values()].filter((c) => c.input.getValue() !== "" || c.files?.length).map((c): SavedMessage => ({
      kind: c.kind,
      machine: c.machine ?? machine,
      sessionId: c.sessionId ?? "",
      name: c.name ?? "",
      ...(c.agent ? { agent: c.agent } : {}),
      text: c.input.getValue(),
      bound: c.unsent && c.bound ? { ...c.bound, held: true } : c.bound ?? null,
      state: c.unsent ? "returned" : c.sending ? "sending" : c.maybe ? "maybe" : waiting(c) ? "starting" : "returned",
      ...(c.failed ? { reason: c.failed } : {}),
      ...(c.pane && !c.unsent ? { pane: c.pane } : {}),
      ...(c.tab ? { tab: c.tab } : {}),
      ...(c.images?.length ? { images: c.images } : {}), ...(c.files?.length ? { files: c.files } : {}),
    })),
  };
};

/** Back onto the screen as it was; nothing is sent or started. */
function restore(drafts: Drafts, from: SavedDrafts, machine: string): void {
  const add = (m: Omit<Composer, "input" | "sending">, text: string) =>
    drafts.composers.set(`restored:${drafts.composers.size}:${Date.now()}`, { ...m, input: { getValue: () => text }, sending: false });
  const { box } = from;
  if (box && drafts.field.empty()) {
    drafts.field.setText(box.text, box.images, box.files);
    drafts.to = box.to;
    drafts.bound = box.bound;
    if (!box.to) drafts.destination = draftDestination(box.bound);
  } else if (box) {
    const target = !box.to ? parseNewBound(box.bound?.as) : null;
    const [at, sessionId] = box.to ? (JSON.parse(box.to.key) as [string, string]) : [target?.machine ?? machine, ""];
    add({
      kind: box.to ? "message" : "new",
      sessionId,
      ...(at === machine ? {} : { machine: at }),
      name: box.to?.name ?? (target ? `a new session ${formatDestination(target)}` : "a new session"),
      ...(box.to?.agent ? { agent: box.to.agent } : {}),
      bound: box.bound,
      returned: true,
      ...(box.images ? { images: box.images } : {}),
      ...(box.files ? { files: box.files } : {}),
    }, box.text);
  }
  for (const m of from.messages) {
    const starting = m.state === "starting" && m.pane !== undefined;
    add({
      kind: m.kind, sessionId: m.sessionId, ...(m.machine === machine ? {} : { machine: m.machine }), name: m.name, ...(m.agent ? { agent: m.agent } : {}),
      bound: m.bound, maybe: m.state === "maybe" || (m.state === "starting" && !starting), returned: m.state === "returned",
      ...(m.reason ? { failed: m.reason } : {}), ...(m.pane ? { pane: m.pane } : {}), ...(m.tab ? { tab: m.tab } : {}), ...(m.images ? { images: m.images } : {}), ...(m.files ? { files: m.files } : {}), restored: true,
    }, m.text);
  }
}

/** GPUI's command_center.refused.image_lost. */
export const IMAGE_LOST = "An image of your message couldn't be read again. Attach it once more if you need it.";

const PROBLEMS: Record<DraftsProblem["kind"], string> = {
  damaged: "A saved draft file is damaged and was left as it is.",
  newer: "A saved draft file is from a newer version and was left as it is.",
  "too-large": "Unsent text is too large to save to disk.",
  unsafe: "Unsent text can't be saved: its folder isn't private.",
  unreadable: "Saved unsent text couldn't be read.",
  "write-failed": "Unsent text couldn't be saved to disk.",
};

/** The store is opened once a process, and what it restored is merged in before anything is written. */
export function attachStore(drafts: Drafts, agentDir: string, machine: string): void {
  if (drafts.store) return;
  const store = openDrafts(agentDir, (problem) => { drafts.problem = PROBLEMS[problem.kind]; drafts.onProblem?.(); });
  restore(drafts, store.restored, machine);
  if (store.restored.lost) drafts.problem = IMAGE_LOST;
  drafts.store = store;
}

export function keepDrafts(drafts: Drafts, machine: string, now = false): void {
  drafts.store?.set(saved(drafts, machine));
  if (now) drafts.store?.flush();
}

// ---- A new session's first message ----

function startedRefused(c: Composer): string {
  const target = parseNewBound(c.bound?.as);
  const folder = target?.folder || undefined;
  const machine = c.machine ?? target?.machine ?? null;
  if (machine && folder) return `A session couldn't start on ${machine} in ${folder}. Your message is still here.`;
  if (folder) return `A session couldn't start in ${folder}. Your message is still here.`;
  if (machine) return `A session couldn't start on ${machine}. Your message is still here.`;
  return "A session couldn't start. Your message is still here.";
}
export const STARTED_UNKNOWN = "Herdr didn't say whether the session started. Look there before you send it again: your message is kept below.";
const STOPPED = "Its agent isn't running. Start it again and send your message, which is still here.";

/** Shown as starting: Herdr gave it a pane, and nothing has been told against it. */
export const waiting = (c: Composer): boolean => c.kind === "new" && c.pane !== undefined && !c.maybe && !c.returned;
/** The draft comes back to be sent by hand: nothing sends it from here on. */
export function hold(c: Composer): void {
  delete c.unsent;
  delete c.pane;
  c.sending = false;
  c.returned = true;
  if (c.bound) c.bound = { ...c.bound, held: true };
}
/** Unambiguous bound meaning for a new session: local stays `"new <path>"`; remote is `"new-on <machine>\\0<path>"` so older cc holds it instead of treating it as local. */
export function formatNewBound(folder: string, machine?: string | null): string {
  return machine ? `${REMOTE_NEW_PREFIX}${machine}\0${folder}` : `new ${folder}`;
}

/** The folder a new session was started in. */
export const folderOf = (c: Composer): string | null => parseNewBound(c.bound?.as)?.folder ?? null;

/** The remote machine a new session was started on, or null for this machine. */
export const remoteMachineOf = (c: Composer): string | null => c.machine ?? parseNewBound(c.bound?.as)?.machine ?? null;

/** Exact prompt match for a session already matched by its pane. */
const hasPrompt = (s: SessionView, prompt: string): boolean => {
  if (!prompt) return false;
  if (s.recent?.asked === prompt) return true;
  return s.messages.some((m) => isTurn(m) && m.from === "user" && m.text === prompt);
};

/** The session in a new session's pane, on its target machine. A pane kept from an earlier run must also be of its folder. */
export const sessionAt = (c: Composer, sessions: SessionView[], machine: string): SessionView | undefined => {
  const target = c.machine ?? machine;
  return sessions.find((s) => s.herdr?.paneId === c.pane && (s.machine ? s.machine === target : target === machine) && (!c.sessionId || s.id === c.sessionId) && (!c.restored || s.project.cwd === folderOf(c)));
};

/** Drops what a session is now known to have: it published a turn, its prompt, or its file is there. */
export function proven(drafts: Drafts, sessions: SessionView[], machine: string, file: FileOf | undefined): boolean {
  let any = false;
  for (const [id, c] of drafts.composers) {
    if (c.kind !== "new" || c.unsent || c.sending || c.pane === undefined || c.returned) continue;
    const session = sessionAt(c, sessions, machine);
    if (!session) continue;
    if (c.sessionId !== session.id) { c.sessionId = session.id; any = true; }
    const delivered = (session.turns !== undefined && session.turns > 0)
      || session.messages.some(isTurn)
      || Boolean(session.said)
      || hasPrompt(session, c.input.getValue())
      || Boolean(file?.(session.id, session.project.cwd));
    if (!delivered) continue;
    drafts.composers.delete(id);
    any = true;
  }
  return any;
}

/**
 * Asks Herdr after the panes that have shown no session: what it gave back, to be said and put back in the box.
 * Nothing is ever sent again from here.
 */
export async function lostPanes(drafts: Drafts, sessions: () => SessionView[], machine: string, herdr: Herdr | null): Promise<Array<{ entry: [string, Composer]; why: string }>> {
  const lost: Array<{ entry: [string, Composer]; why: string }> = [];
  for (const entry of [...drafts.composers]) {
    const [id, c] = entry;
    if (!waiting(c) || c.unsent || c.sending || (c.machine && c.machine !== machine) || sessionAt(c, sessions(), machine)) continue;
    const pane = herdr ? await herdr.pane(c.pane!) : "unknown";
    if (pane === "there" || drafts.composers.get(id) !== c || !waiting(c) || sessionAt(c, sessions(), machine)) continue;
    // One that was up may have got it, and so may one nothing is known of.
    c.maybe = pane === "unknown" || c.sessionId !== "";
    c.failed = pane === "unknown" ? STARTED_UNKNOWN : c.sessionId !== "" ? STOPPED : startedRefused(c);
    if (pane === "gone") { c.returned = !c.maybe; delete c.pane; }
    lost.push({ entry, why: c.failed });
  }
  return lost;
}

// ---- Closing, and starting again ----

const UNDO_MS = 5 * 60_000;

export type Cut = "working" | "subagents" | "asks" | "message";
export const CUT_WORDS: Record<Cut, string> = {
  working: "It is working: closing stops what it is doing.",
  subagents: "Its subagents are working: closing stops them too.",
  asks: "It waits for your answer.",
  message: "A message still waits for it: closing doesn't send it.",
};
const AGAIN: Record<Cut, string> = { working: "it is working again", subagents: "its subagents are working", asks: "it waits for your answer", message: "a message of yours waits for it" };

/** Whether something written here for that session has not reached it. */
const holdsText = (drafts: Drafts, key: string, machine: string): boolean =>
  (!drafts.field.empty() && drafts.to?.key === key)
  || [...drafts.composers.values()].some((c) => c.kind !== "new" && (c.input.getValue() !== "" || c.files?.length) && sessionKey({ machine: c.machine ?? machine, id: c.sessionId }) === key);

/** What closing a session now would cut short. */
export function cutsOf(session: SessionView, drafts: Drafts, machine: string): Cut[] {
  const is: Record<Cut, boolean> = {
    working: session.state === "working",
    subagents: session.activeSubagents > 0 || session.subagents.some((a) => a.running),
    asks: needsYou(session),
    message: holdsText(drafts, sessionKey(session), machine),
  };
  return (Object.keys(is) as Cut[]).filter((cut) => is[cut]);
}

/** What a session says of its own conversation. Not its write time, which a new branch or a dirty file moves too. */
function marksOf(s: SessionView) {
  const turn = (from: "user" | "agent") => s.messages.filter(isTurn).findLast((m) => m.from === from);
  const words = (said: { at: number | null; text: string } | null | undefined) => said ? `${said.at} ${said.text}` : undefined;
  const prompt = turn("user");
  return {
    said: { prompt: words(prompt), asked: s.recent?.asked, answer: words(turn("agent")), said: words(s.said), cost: s.cost > 0 ? s.cost : undefined },
    /** When each prompt was sent, where that is known. */
    sent: { prompt: prompt?.at, asked: s.recent?.askedAt, answer: undefined, said: undefined, cost: undefined },
  };
}

/** The latest time a session showed, by its own machine's clock. */
const latestOf = (s: SessionView) => Math.max(s.updatedAt, s.recent?.askedAt ?? 0, s.said?.at ?? 0, ...s.messages.filter(isTurn).map((m) => m.at ?? 0));

/** Whether it was used since Close was pressed; `pressed` is that moment on the session's own clock, where cc has it. */
function usedSince(was: SessionView, now: SessionView, pressed: number | undefined): "yes" | "no" | "unknown" {
  const counted = was.turns !== undefined && now.turns !== undefined;
  if (counted && now.turns! < was.turns!) return "yes";
  // One closed at work goes on answering, and being counted: only a prompt says it was used.
  const busy = was.state === "working" || was.activeSubagents > 0 || was.subagents.some((a) => a.running);
  if (counted && !busy && now.turns !== was.turns) return "yes";
  const then = marksOf(was).said;
  const { said: is, sent } = marksOf(now);
  const since = pressed ?? latestOf(was);
  // The count holds every answer, but not a prompt nobody has answered yet.
  const keys = busy || counted ? (["prompt", "asked"] as const) : (["prompt", "asked", "answer", "said", "cost"] as const);
  // A prompt that carries its time is judged by it: the hub shows a turn's own prompt late, and one may repeat another.
  if (keys.some((k) => { const at = sent[k]; return typeof at === "number" ? at > since : is[k] !== undefined && is[k] !== then[k]; })) return "yes";
  if (counted && now.turns === was.turns) return "no";
  const blind = !now.recent && Object.values(is).every((mark) => mark === undefined);
  return now.recent?.failed || blind || keys.some((k) => then[k] !== undefined && is[k] === undefined) ? "unknown" : "no";
}

const didNotClose = (name: string, why: string) => `“${name}” didn't close: ${why}. It is still here.`;

export function closeWords(result: Exclude<Closed, "closed">, name: string, machine: string): string {
  return result === "may-have-closed" ? `It isn't known whether “${name}” closed: Herdr didn't say.`
    : result === "not-that-session" ? `“${name}” didn't close: its Herdr pane could not be made sure to be this session's. It is still here.`
      : result === "no-machine" ? `“${name}” didn't close: no saved Herdr machine is called ${machine}. It is still here.`
        : `“${name}” didn't close. It is still here.`;
}

/** A session this cc is closing, has closed or is starting again. */
export interface Launch {
  state: "waiting" | "closing" | "closed" | "loading" | "failed" | "unknown";
  key: string;
  id: string;
  name: string;
  /** "" for this machine. */
  away: string;
  cwd: string;
  file: string | null;
  why?: string;
  /** Closed, and seen to have left the published sessions: listed again, it is running again. */
  left?: boolean;
  pane?: string;
  timer?: ReturnType<typeof setTimeout>;
  /** When Close was pressed, for a session of this machine only: cc's clock says nothing of another's. */
  pressed?: number;
  close?: CloseOrder;
}

export interface CloseOrder {
  target: Target;
  cuts: Cut[];
  herdr: Herdr;
  /** The session as it was when Close was pressed. */
  was: SessionView;
  /** The session as published now, null if it ended, undefined when its machine can't be read. */
  now(): SessionView | null | undefined;
  drafts: Drafts;
  machine: string;
}

export class Launches {
  readonly all = new Map<string, Launch>();
  /** The open overlay: it redraws, and says what is given. */
  listener: ((said?: string) => void) | null = null;
  /** Says it in Pi while no overlay is open. */
  notify: ((said: string) => void) | null = null;
  /** Said in Pi and still its last line: Pi replaces that one, so the next carries these too. */
  unseen: string[] = [];

  /** Its card is not drawn: it is being closed, or was, and may still be published. */
  hides(key: string): boolean {
    const state = this.all.get(key)?.state;
    return state === "waiting" || state === "closing" || state === "closed";
  }

  private tell(said: string | undefined, also?: string): void {
    if (this.listener) this.listener(said);
    else if (this.notify && (said ?? also)) {
      this.unseen.push((said ?? also)!);
      this.notify(this.unseen.join("\n"));
    }
  }

  /** The card goes now; the pane is closed only when the wait ends. */
  close(entry: Omit<Launch, "state" | "timer" | "pressed" | "close">, order: CloseOrder): void {
    const launch: Launch = { ...entry, state: "waiting", close: order, ...(entry.away ? {} : { pressed: Date.now() }) };
    launch.timer = setTimeout(() => void this.perform(launch), UNDO_MS);
    launch.timer.unref?.();
    this.all.delete(launch.key);
    this.all.set(launch.key, launch);
  }

  /** The last one still waiting, or the one named; false when its wait is over. */
  undo(key = [...this.all.values()].findLast((l) => l.state === "waiting")?.key): string | null {
    const launch = key === undefined ? undefined : this.all.get(key);
    if (launch?.state !== "waiting") return null;
    clearTimeout(launch.timer);
    this.all.delete(launch.key);
    return launch.key;
  }

  private async perform(launch: Launch): Promise<string> {
    const { name, close } = launch;
    const { target, herdr, now, cuts, was, drafts, machine } = close!;
    clearTimeout(launch.timer);
    const stays = (said: string) => { this.all.delete(launch.key); this.tell(said); return said; };
    const session = now();
    // Reading it may have called the close off.
    if (this.all.get(launch.key) !== launch) return `“${name}” didn't close. It is still here.`;
    if (session === null) return stays(`“${name}” had already ended. Nothing was closed.`);
    if (session === undefined) return stays(didNotClose(name, "it could not be checked"));
    const cut = cutsOf(session, drafts, machine).find((c) => !cuts.includes(c));
    if (cut) return stays(didNotClose(name, AGAIN[cut]));
    if (session.pid !== target.pid || session.herdr?.paneId !== target.paneId) return stays(closeWords("not-that-session", name, launch.away));
    const held = session.pending?.messages ? "a message is waiting in it" : session.pending?.compacting ? "it is compacting" : null;
    if (held) return stays(didNotClose(name, held));
    const used = usedSince(was, session, launch.pressed);
    if (used !== "no") return stays(didNotClose(name, used === "yes" ? AGAIN.working : "it could not be checked"));
    launch.state = "closing";
    this.tell(undefined);
    const result = await herdr.close(target);
    if (result !== "closed") return stays(closeWords(result, name, launch.away));
    launch.state = "closed";
    this.tell(undefined, `“${name}” is closed`);
    return `“${name}” is closed`;
  }

  /** Pi is quitting: what still waits is closed now, as asked, and what happened is returned to be said. */
  finish(): Promise<string[]> {
    return Promise.all([...this.all.values()].filter((l) => l.state === "waiting").map((l) => this.perform(l)));
  }

  /** Takes in what is published; returns what to say of a close that no longer goes ahead. */
  sync(sessions: SessionView[]): string | undefined {
    const live = new Map(sessions.map((s) => [sessionKey(s), s]));
    let said: string | undefined;
    for (const [key, launch] of this.all) {
      const session = live.get(key);
      if (launch.state === "waiting" && session) {
        const { cuts, was, drafts, machine } = launch.close!;
        const now = cutsOf(session, drafts, machine);
        // A turn that began and ended between two readings reads as working again.
        const cut = now.find((c) => !cuts.includes(c)) ?? (usedSince(was, session, launch.pressed) === "yes" ? "working" : undefined);
        if (!cut) {
          launch.close!.cuts = cuts.filter((c) => now.includes(c));
          continue;
        }
        clearTimeout(launch.timer);
        this.all.delete(key);
        said = didNotClose(launch.name, AGAIN[cut]);
      } else if (launch.state === "closed") {
        if (!session) launch.left = true;
        else if (launch.left) this.all.delete(key);
      } else if ((launch.state === "loading" || launch.state === "failed" || launch.state === "unknown") && session) this.all.delete(key);
    }
    return said;
  }

  /** One press: it stays loading until the session publishes itself or its tab is seen to have gone. */
  load(entry: Pick<Launch, "key" | "id" | "name" | "cwd" | "file">, herdr: Herdr, live: SessionView[]): void {
    const prior = this.all.get(entry.key)?.state;
    if (prior === "loading" || prior === "unknown" || entry.file === null) return;
    const launch: Launch = { ...entry, away: "", state: "loading" };
    this.all.set(entry.key, launch);
    void herdr.resume(entry.cwd, entry.file, live).then((started) => {
      if (this.all.get(entry.key) !== launch) return;
      if (started.ok) { launch.pane = started.paneId; return; }
      launch.state = started.unknown ? "unknown" : "failed";
      launch.why = started.unknown ? "Herdr didn't say whether it started. Look there before you try again."
        : started.why === "That folder is gone" ? `A session couldn't start in ${entry.cwd}.` : `Its tab couldn't open. ${started.why}`;
      this.tell(undefined);
    });
  }

  async lostTabs(herdr: Herdr | null): Promise<boolean> {
    let any = false;
    for (const launch of this.all.values()) {
      if (launch.state !== "loading" || !launch.pane || !herdr) continue;
      if ((await herdr.pane(launch.pane)) !== "gone" || this.all.get(launch.key) !== launch || launch.state !== "loading") continue;
      launch.state = "failed";
      launch.why = "Its tab couldn't open.";
      any = true;
    }
    return any;
  }
}
