import { existsSync } from "node:fs";
// The Command Center overlay: owns what the user is doing (the one text and its recipient, the map's cursor,
// confirmations) and turns explicit presses into actions. Drawing of cards and panel lives in map.ts and detail.ts.
import { type Component, CURSOR_MARKER, decodePrintableKey, type Focusable, Input, type Keybinding, type KeybindingsManager, matchesKey, renderFakeCursor, sliceByColumn, stripTerminalSequences, type TuiMouseEvent, type TuiMouseEventResult, visibleWidth } from "@earendil-works/pi-tui";
import type { EventBus } from "@earendil-works/pi-coding-agent";
import { Dictation, UNAVAILABLE } from "./dictation.ts";
import { checkFolder, completeFolders } from "./folder-picker.ts";
import { listPlaces, placeName, realPathOf, type Place } from "./places.ts";
import { basename, isAbsolute, resolve } from "node:path";
import type { DraftsStore } from "../drafts/store.ts";
import { attachedFile, withFiles, withoutBlock, type AttachedFile } from "../attach/files.ts";
import { LIMITS, needsStaging, stage, type Staged, type StagedImage, stageImage } from "../attach/stage.ts";
import type { Herdr } from "../herdr/index.ts";
import { closeWords, CUT_WORDS, type Cut, cutsOf, type Destination, destinationOf, draftDestination, draftTarget, type FileOf, folderOf, formatDestination, formatNewBound, hold, IMAGE_LOST, keepDrafts, Launches, localBaseOf, lostPanes, parseNewBound, proven, REMOTE_NEW_PREFIX, remoteMachineOf, sameDestination, sessionAt, STARTED_UNKNOWN, waiting } from "./launches.ts";
import type { ImageRef } from "../protocol/actions.ts";
import type { ActionOutcome, ActionRequest, ActionTarget, ExchangeView, QuestionPart, QuestionView, ReadResult, SessionView } from "../protocol/index.ts";
import { sessionKey } from "../protocol/sessions.ts";
import { Arrivals } from "./motion.ts";
import { randomUUID } from "node:crypto";
import type { MachineView, RemoteFolders, RemoteRepo, RemoteStartResult } from "../remote/machines.ts";
import { agentPanel, awayOf, type Button, canAnswer, helpLines, needsLines, type Panel, sessionPanel, totalsLine, type Opening, standingOf, cutTo, placeOf, taskOf } from "./detail.ts";
import { askedOf, delivered, isParty, found, foundAgent, foundItself, isExchange, needsYou, nameOf, nextWaiting, ordered, outcomeWords, partiesOf, type PutOff, type Places, queueOf, asWritten, feedStamp, subagentNames, titleOf, trafficOf, UNTOLD, waitOf, noteFinished, type Finished } from "./fleet.ts";
import { type End, endOf, GROWS, linkMessages, repliesOf, LINGERS, TRAVEL } from "./links.ts";
import { endKey, keptBy, notedRows, Traffic, type Told } from "./notes.ts";
import { NOTICE_PRESS } from "./notices.ts";
import { agentKey, agoOf, dotRow, FIND, machineNotes, findBox, findRoom, findSlot, foldKey, headLine, minimalSlot, type Light, layoutMap, type MapLayout, neighbour, spotKey, type Spot } from "./map.ts";
import { MessageBox } from "./message-box.ts";
import type { ClipboardResult } from "../attach/clipboard.ts";
import { droppedPaths } from "../attach/files.ts";
import { type Image, type ImageMime, imageToken, openNamedImage, sizeLabel, totalRefusal } from "../attach/images.ts";
import { bgAnsi, fit, letterText, onBg, oneLine, type Paint, SURFACE, typed, wrap, ROLE } from "./text.ts";
import { isWelcomeBare, renderWelcomeIdeas, takeWelcomeIdea, WELCOME_CONNECT_WAIT_MS, WELCOME_PLACEHOLDER, WELCOME_QUESTION, welcomePlaceLabel } from "./welcome.ts";

const MIN_COLS = 40;
const MIN_ROWS = 12;
/** From here the panel stands beside the map; under it they share one column, the panel first. */
const SIDE_FROM = 116;
const ATTACH = "Attach";
const DICTATE = "Voice dictation";
const DICTATING = { starting: "Starting microphone…", recording: "Listening… · Stop and transcribe", transcribing: "Transcribing…" } as const;
const PATH_ASK = "Path of the file to attach: ";
const ANOTHER_FOLDER = "Another folder…";
const FOLDER_ASK = "Folder: ";
const MENU_TASK_MOST = 40;
const LINE_MOST = 400;
/** Fewer rows of map under a chosen session's panel would not show a card. */
const MAP_LEAST = 6;
/** How many sessions started from the box are still announced. */
const LAUNCHED_MOST = 3;
const sideOf = (cols: number) => Math.min(64, Math.max(46, Math.floor(cols * 0.32)));
/** Heights from which the message box is a card with a frame, and the last message has its line. */
const BOXED_FROM = 30;
/** The rows the body keeps at least when the last message takes one: below it the line gives way. */
const LATEST_ROOM = 6;
/** GPUI's `TALK_MAX_WIDTH`, 760 px, in columns. */
const TALK_MOST = 96;
const FRAMED_FROM = 20;
// A light's way is GPUI's. Frames come only this often.
const FRAME = 200;
const PULSE = 600;

export interface CommandCenterOptions {
  theme: Paint;
  keybindings: Pick<KeybindingsManager, "matches" | "getKeys">;
  /** Pi's event bus, where a provider of dictation answers. */
  events?: Pick<EventBus, "emit">;
  rows: () => number;
  requestRender: () => void;
  close: () => void;
  /** Kept by the caller, so that what is written outlives this overlay. */
  drafts?: Drafts;
  /** Label for sessions that name no machine. */
  machine: string;
  /** The session this Pi runs, marked on the map. */
  currentSessionId: string | null;
  /** Where a new session starts. */
  cwd: string;
  /** Null outside Herdr, where no session can be started or brought to the front. */
  herdr: Herdr | null;
  /** Whether the map was left in its minimal view, and where that is kept. */
  minimal?: boolean;
  saveMinimal?: (on: boolean) => void;
  /** The file a session of this machine is saved in; without it nothing is started again. */
  sessionFile?: FileOf;
  /** This machine's sessions, read with no overlay open. */
  peek?: () => SessionView[];
  /** `machines`: every configured machine, this one first. */
  read: () => ReadResult & { machines?: MachineView[] };
  /** Lists known repos and folder completions on a remote machine. */
  remoteFolders?: (machine: string, prefix?: string, options?: { signal?: AbortSignal }) => Promise<RemoteFolders>;
  /** Starts a new session in `cwd` on a remote machine with optional `text`. Never retries. */
  startRemoteSession?: (machine: string, cwd: string, text: string | null, options?: { requestId?: string; signal?: AbortSignal }) => Promise<RemoteStartResult>;
  /** What is wrong with the machines file. */
  warnings?: string[];
  watch: (onChange: () => void) => () => void;
  send: (target: ActionTarget & { machine: string | null }, request: ActionRequest, options: { signal: AbortSignal }) => Promise<ActionOutcome>;
  /** Writes a long message to a private file on a machine. */
  stage?: (machine: string, text: string, options: { signal: AbortSignal }) => Promise<Staged>;
  /** Saves an image on another machine, for a message to a session there. */
  stageImage?: (machine: string, image: { bytes: Buffer; mimeType: ImageMime }, options: { signal: AbortSignal }) => Promise<StagedImage>;
  /** The image on this machine's clipboard, for Ctrl+V. */
  clipboard?: () => Promise<ClipboardResult>;
  /** The system's opener; false when it couldn't run. Without it and `copy`, addresses are only read. */
  open?: (at: string) => Promise<boolean>;
  copy?: (text: string) => Promise<void>;
}

/** Who the text is for; nobody is a new session. */
export interface Recipient { key: string; name: string; agent?: { id: string; name: string; real: string } }

/**
 * A text that is not in the field: on its way, or set aside until the user puts it back. The fields are those
 * earlier versions kept one draft per recipient in, and one of them may still settle a send after a reload.
 */
export interface Composer {
  kind: "message" | "answer" | "new";
  sessionId: string;
  /** The session's machine; absent for this one. */
  machine?: string;
  name: string;
  agent?: { id: string; name: string; real: string };
  input: { getValue(): string };
  files?: readonly AttachedFile[];
  sending: boolean;
  /** What the text was written for, kept across failed sends so it never silently rebinds. */
  bound?: Bound | null;
  /** No answer came: it may have arrived. */
  maybe?: boolean;
  returned?: boolean;
  failed?: string;
  /** Where a new session is, while there is no proof it has the text; `restored` was kept by an earlier run. */
  pane?: string;
  tab?: string;
  /** A new session's message with images, sent once that session is published; given up at `until`. */
  unsent?: { until: number };
  restored?: boolean;
  images?: readonly Image[];
}

/** What the user has written and not yet sent, and whom it is for. */
/** What the text was written as, for whom: an answer is never taken for another question's. */
/** `held`: it has been sent or kept by an older version, so it goes elsewhere only by its button. */
export interface Bound { to: string | null; as: string; held?: boolean }
export interface Drafts { rules?: number; bound: Bound | null; field: MessageBox; to: Recipient | null; destination?: Destination | null; composers: Map<string, Composer>; later: PutOff; finished: Finished; store?: DraftsStore; problem?: string; onProblem?: () => void; launches?: Launches; voice?: Dictation; voiceSaid?: string }
export const newDrafts = (): Drafts => ({ rules: RULES, bound: null, field: new MessageBox(), to: null, composers: new Map(), later: new Map(), finished: new Map() });
/** Raised when what an earlier version kept can no longer be taken at its word. */
const RULES = 1;
/** An answer's destination that nothing matches: it is asked for again. */
const UNTRUSTED = "answer ?";
/** A key of this version; earlier ones kept bare session ids, all of this machine. */
const isKey = (key: string) => key.startsWith('["') && key.endsWith('"]');
const recipientOf = (c: Composer, machine: string): Recipient | null =>
  c.kind === "new" ? null : { key: sessionKey({ machine: c.machine ?? machine, id: c.sessionId }), name: c.name, ...(c.agent ? { agent: c.agent } : {}) };

/** What the instance before a reload kept. It may be of another version, so parts can be missing and its inputs are of its own classes. */
export function carriedOver(kept: Partial<Drafts> | undefined, machine: string): Drafts {
  const drafts: Drafts = { ...newDrafts(), ...kept };
  drafts.field = new MessageBox(kept?.field?.getValue() ?? "", kept?.field?.images, kept?.field?.files);
  for (const map of [drafts.later, drafts.finished] as Map<string, string>[]) {
    const entries = [...map];
    map.clear();
    for (const [key, value] of entries) map.set(isKey(key) ? key : sessionKey({ machine, id: key }), value);
  }
  for (const [id, c] of drafts.composers) if (!c.sending && c.input.getValue() === "" && !c.files?.length) drafts.composers.delete(id);
  // An earlier version could tie an answer to a question it was not written to.
  if (kept && kept.rules !== RULES) {
    const distrust = (bound: Bound): Bound => ({ ...bound, held: true, ...(bound.as.startsWith("answer ") ? { as: UNTRUSTED } : {}) });
    if (!drafts.field.empty()) drafts.bound = distrust(drafts.bound ?? { to: drafts.to?.key ?? null, as: drafts.to ? "message" : "new" });
    for (const c of drafts.composers.values()) {
      c.bound = distrust(boundOf(c, machine) ?? { to: recipientOf(c, machine)?.key ?? null, as: UNTRUSTED });
    }
    drafts.rules = RULES;
  }
  const { folder, machine: oldMachine } = drafts as { folder?: string | null; machine?: string | null };
  if (!drafts.to) {
    const derived = draftDestination(drafts.bound, oldMachine, folder);
    if (derived && !drafts.destination) drafts.destination = derived;
    if (folder && !drafts.field.empty()) {
      const parsed = parseNewBound(drafts.bound?.as);
      const target = derived ?? { machine: oldMachine ?? null, folder };
      if (!parsed) drafts.bound = { ...drafts.bound, to: null, as: formatNewBound(target.folder, target.machine) };
    }
  }
  // One kept draft and nothing written since: it is the text, for whom it was written.
  const [only, ...more] = [...drafts.composers];
  if (drafts.field.empty() && only && !more.length && !only[1].pane && !only[1].sending && !only[1].maybe) {
    drafts.field = new MessageBox(only[1].input.getValue(), only[1].images, only[1].files);
    drafts.to = recipientOf(only[1], machine);
    const derived = boundOf(only[1], machine);
    if (!drafts.to) {
      const target = draftTarget(derived, only[1].machine && only[1].machine !== machine ? only[1].machine : null);
      drafts.bound = target.bound;
      if (target.destination) drafts.destination = target.destination;
    } else {
      drafts.bound = derived;
    }
    drafts.composers.delete(only[0]);
  }
  return drafts;
}

/** An earlier version kept the question an answer was written to. */
const boundOf = (c: Composer, machine: string): Bound | null => {
  // An earlier version let a new session's folder be chosen, and kept it apart from what the text was written for.
  const { folder } = c as { folder?: string };
  if (c.kind === "new" && folder) return { to: null, as: formatNewBound(folder, c.machine) };
  if (c.bound !== undefined) return c.bound;
  const to = recipientOf(c, machine)?.key ?? null;
  const { question } = c as { question?: QuestionView | null };
  if (c.kind === "answer") return question ? { to, as: `answer ${questionSig(question)}#0` } : null;
  return { to, as: c.kind === "new" ? "new" : c.agent ? `agent ${c.agent.id}` : "message" };
};

/** What the screen shows of a fleet: the data, and the waits that grow while it stays the same. */
const signatureOf = (data: ReadResult & { machines?: MachineView[] }) => JSON.stringify([data, data.sessions.map(waitOf), data.machines?.map((m) => m.lastSeen !== undefined && agoOf(m.lastSeen))]);
/** How long after a machine moved things a click that now lands on something else is left alone; and how long after a refused Enter the next one is still the same press. */
const SETTLE = 600;
/** The same for a permission that came by itself where another question was: a second press approves it. */
const REPLACING_SETTLE = 1500;
const REMOVE = "Remove";
const STILL_READING = "Something you attached was still being read, so your message wasn't sent. Send it again.";
const IMAGE_NAME = /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i;
/** More than an image's staged path and type take in an action. */
const IMAGE_REF_BYTES = 256;
/** A way to tell one message from another. */
const messageKey = (m: ExchangeView) => m.id ?? JSON.stringify([m.from.machine, m.from.sessionId, m.to.machine, m.to.sessionId, m.text, m.at, m.subagent?.kind]);

interface Confirmation { ask: string; key: string; name: string; profile?: { name: string; token?: string }; close?: { cuts: Cut[] } }
/** Everything about a question that an answer depends on. */
/** A restarted session numbers its permissions from the start again; the digest tells them apart. */
const questionId = (s: SessionView) => `${sessionKey(s)}\n${s.question!.toolCallId}\n${s.question!.digest ?? ""}`;
const questionSig = (q: QuestionView) => JSON.stringify({ ...q, openedAt: null });
/** A click this many cells beside the last one, or a row off it, may be a slip of the hand. */
const NEAR = 3;
/** Room for a session's name in a sentence. */
const NAME = 24;
/** As long as GPUI says that something went. */
const SENT_FOR = 6000;
/** How long a new session has to show up before what waits for it comes back. */
const PUBLISH_MS = 60_000;
/** Short, so what a line says about a session is never pushed off the screen by its name. */
const shortName = (s: SessionView) => fit(nameOf(s), NAME).trimEnd();

type View = "map" | "help";
/** `pin`: the rows of the question once scrolled past; `pinned`: those of them held now. */
interface PanelPage { lines: string[]; scroll: number; pinned: number; pin: number }
type Tone = (typeof ROLE)["secondary" | "done" | "attention" | "failure"];
type Is = (binding: Keybinding) => boolean;
type Hint = [key: string, does: string];
/** Something drawn that a click acts on. `commit` sends or stops, so it asks for more than the click before it. */
interface Hit { x: number; y: number; width: number; id: string; commit?: boolean; of?: unknown; tab?: boolean; run: (x: number) => void }
/** A line under the box; `action` is a button at its end. */
interface Status { text: string; tone: Tone; action?: { label: string; id: string; run: () => void }; until?: number; unread?: "question" | "review" }
/** A question being answered part by part. `unsure`: it was sent and may have arrived. */
interface Walk { of: string; given: PartAnswer[]; marks: number[]; reviewing: boolean; unsure?: boolean }
/** What the last frame showed of what a press would send. `options`: seen whole by now; `shown`: in this frame. */
interface Drawn { who: string | null; text: string; images?: readonly Image[]; files?: readonly AttachedFile[]; question: string | null; option: number | null; options: Set<number>; shown: Set<number>; asked: boolean; review: boolean; whole: string | null; sends: string | null; stop: Confirmation | null; picked: string | null }
type Seen = Pick<Drawn, "options" | "shown" | "asked" | "review" | "whole" | "sends" | "stop">;
const NOTHING_DRAWN: Drawn = { who: null, text: "", question: null, option: null, options: new Set(), shown: new Set(), asked: false, review: false, whole: null, sends: null, stop: null, picked: null };

/** One part's answer, as the whole question is to be sent. */
export interface PartAnswer { options?: number[]; text?: string }

/** What gentle-pi says came of an accepted `apply_profile`: the answer's status, not its delivery. One line; `full` has its notes. */
function profileOutcome(data: Record<string, unknown>, name: string, model: string | null): { words: string; tone: Tone; full: string } {
  const notes = (Array.isArray(data.notes) ? data.notes : []).map((note) => oneLine(String((note as { text?: unknown } | null)?.text ?? ""))).filter(Boolean);
  const full = notes.join("; ");
  const said = (words: string, tone: Tone) => ({ words, tone, full });
  switch (data.status) {
    case "applied": {
      // gentle-pi's words when the profile's model could not be taken.
      const kept = notes.find((note) => note.includes("this session keeps its current model"));
      if (!kept) return said(`Profile ${name} applied`, ROLE.done);
      return said(`Profile ${name} applied, but the model stays ${model ?? "the same"}: ${kept.slice(0, kept.indexOf("this session keeps")).replace(/[;,\s]+$/, "")}`, ROLE.attention);
    }
    case "not_applied": return said(`Profile ${name} not applied${notes[0] ? `: ${notes[0]}` : ""}`, ROLE.failure);
    case "stale": return said(`Profile ${name} not applied, the profiles changed meanwhile`, ROLE.failure);
    case "busy": return said(`Profile ${name} not applied, another profile change is in progress`, ROLE.failure);
    case "unknown_profile": return said(`Profile ${name} not applied, no saved profile has that name`, ROLE.failure);
    case "confirmation_required": return said(`Profile ${name} not applied yet, gentle-pi asks to confirm`, ROLE.attention);
    default: return said(`Profile ${name}: accepted by the session; the result is unknown`, ROLE.secondary);
  }
}

const targetId = (id: string, agentId?: string) => JSON.stringify(agentId === undefined ? [id] : [id, agentId]);

export class CommandCenter implements Component, Focusable {
  private readonly o: CommandCenterOptions;
  private data: ReadResult & { machines?: MachineView[] };
  /** What was drawn when a machine last moved things, and when. */
  private moved: { hits: Hit[]; at: number } | null = null;
  private signature: string;
  private sessions: SessionView[];
  private view: View = "map";
  /** The map's cursor. */
  private selected: string | null = null;
  private selectedIndex = 0;
  private readonly unfolded = new Set<string>();
  /** Sessions whose subagents all show on the map. */
  private readonly expanded = new Set<string>();
  private readonly drafts: Drafts;
  /** Who has the keyboard, as in GPUI: digits are text in the field, and pick options off it. */
  private focus: "field" | "map" | "panel" = "field";
  /** The option of the chosen question that has the keyboard, and the question it was taken from. */
  private option: { index: number; of: string } | null = null;
  /** The panel keeps the map's cursor in sight while it is being moved. */
  private following = false;
  /** The rows of the panel's question, options and review drawn so far, while it says the same. */
  /** `cut`: not all of it was on screen yet; `at`: when its last lines then appeared. */
  private read: { of: string; rows: Set<string>; cut: Set<string>; at: Map<string, number> } = { of: "", rows: new Set(), cut: new Set(), at: new Map() };
  /** How the last frame drew the previews of the answers. */
  private previews: Panel["previews"] = new Map();
  /** What a confirmation would take, and since when the screen has had it. */
  private ready: { of: unknown; at: number } = { of: null, at: 0 };
  /** A page of the panel: what stays in sight under a held question, less the line that carries over. */
  private panelStep = 1;
  /** When an Enter was refused: one this soon after is the same press. */
  private refusedAt: number | null = null;
  /** When a question last came up by itself, under whatever was about to be pressed. */
  private askedAt = 0;
  /** The session whose question was drawn last. */
  private askedOf: string | null = null;
  /** A permission that came by itself where another question was, and when it was first drawn. */
  private replacing: { of: string; at: number | null } | null = null;
  private markedAt = 0;
  /** The parts already answered of each question being walked, so leaving keeps progress. */
  private readonly walks = new Map<string, Walk>();
  /** Questions answered from here that may still be published. */
  private readonly answered = new Set<string>();
  /** What the panel was asked to show whole. */
  private readonly all = new Set<string>();
  private confirmation: Confirmation | null = null;
  private readonly stopping = new Set<string>();
  private keyed = false;
  private attaching: Input | null = null;
  private pickingFolder: { input: Input; error: string | null; matches: string[]; matchIndex: number; truncated: boolean; machine?: string; loading?: boolean; repos?: RemoteRepo[]; seq?: number } | null = null;
  private readonly later: PutOff;
  private readonly finished: Finished;
  private allFinished = false;
  private allFailed = false;
  /** The open list of recipients: the highlighted entry. */
  private placesCache: { key: string; list: Place[] } | null = null;
  private herdrFolders: string[] = [];
  private pendingHerdrFolders: string[] | null = null;
  private herdrFoldersLoading = false;
  private target: { id: string; placesOnly?: boolean } | null = null;
  private shownTargets: Set<string> | null = null;
  /** The session last put off, while it can be taken back. */
  private putOff: string | null = null;
  private query = "";
  private finder: Input | null = null;
  private status: Status | null = null;
  /** A pane is being brought to the front. */
  private opening = false;
  private sentCount = 0;
  private scroll = 0;
  private mapScroll = 0;
  /** The wheel has moved the map away from the cursor. */
  private roam = false;
  /** What the last frame drew for the mouse; empty once anything changes, so a late click finds nothing. */
  private hits: Hit[] = [];
  private mapArea: { x: number; y: number; width: number; height: number } | null = null;
  private lastClick: { x: number; y: number; id: string | undefined; of: unknown; at: number } | null = null;
  private cols = 80;
  private bodyHeight = 1;
  private boxHeight = 0;
  private reading = 0;
  private uploads: Promise<void> = Promise.resolve();
  private cache: { cols: number; rows: number; lines: string[] } | null = null;
  private drawn: Drawn = NOTHING_DRAWN;
  private shownOption: number | null = null;
  private layoutCache: { width: number; boxed: boolean; layout: MapLayout } | null = null;
  private picker: { key: string; row: number } | null = null;
  private readonly opened = Date.now();
  private readonly arrivals = new Arrivals();
  private arrivalEnd?: number;
  /** Messages already there or already told. */
  private readonly seen: Set<string>;
  private readonly traffic: Traffic;
  private lights: ReturnType<Traffic["lights"]> = [];
  /** What the frame being drawn has that changes with time. */
  private moving: { pulse: boolean; notes: boolean; lights: ReturnType<Traffic["lights"]> } = { pulse: false, notes: false, lights: [] };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private hasFocus = false;
  private disposed = false;
  private readonly closing = new AbortController();
  private readonly launches: Launches;
  private matching = false;
  /** What is published, with the sessions being closed still in it. */
  private published: SessionView[] = [];
  private poll: ReturnType<typeof setInterval> | undefined;
  private checking = false;
  /** A pane is being looked at before its session is closed. */
  private inspecting = false;
  private readonly files = new Map<string, string | null>();
  private readonly unwatch: () => void;
  /** The question being read, `null` when there was none: another one never takes its place by itself. */
  private kept: QuestionView | null | undefined;
  /** An answer went from here: the next question of the same run takes the read one's place, as in GPUI. */
  private follow: { of: string; ran: boolean } | null = null;
  /** The chosen session as last seen, for when it is gone. */
  private last: SessionView | null = null;
  /** The panel control Tab is on; `of` is what a press of it would act on. */
  private tab: { id: string; of?: unknown; moved: boolean } | null = null;
  /** The panel's controls, in its order. */
  private stops: string[] = [];
  private readonly places: Places = new Map();
  /** Cards whose subagents are put away. */
  private readonly hidden = new Set<string>();
  /** Sessions just written to, by their feed at that time. */
  private readonly written = new Map<string, string>();
  private hovered: string | null = null;
  /** The map's lines in sight. */
  private window: { top: number; bottom: number } | undefined;

  /** The map's minimal view, and whether the keyboard is on its button. */
  private minimal = false;
  private onButton = false;
  /** Since when each curve of the chosen session is there, for the one they are of. */
  private readonly arrows = new Map<string, number>();
  private arrowsOf: string | null = null;

  constructor(options: CommandCenterOptions) {
    this.o = options;
    this.minimal = options.minimal ?? false;
    this.drafts = options.drafts ?? newDrafts();
    this.traffic = new Traffic(keptBy(this.drafts));
    ({ later: this.later, finished: this.finished } = this.drafts);
    // It opens with nobody chosen, unless something written still says whom it is for.
    if (this.drafts.field.empty()) this.drafts.to = null;
    this.launches = this.drafts.launches ??= new Launches();
    this.data = options.read();
    this.signature = signatureOf(this.data);
    this.sessions = this.arrange(this.data);
    this.arrivals.observe(this.sessions, this.opened);
    noteFinished(this.finished, this.sessions, this.current, (name) => this.listed(name));
    this.seen = new Set(this.exchanges().map((m) => messageKey(m)));
    this.refreshHerdrFolders();
    if (options.warnings?.length) this.say(options.warnings.join("\n"), ROLE.attention);
    const chosen = this.drafts.to && this.layout().spots.find((spot) => spot.key === spotKey(this.drafts.to!.key));
    const first = chosen || this.layout().spots.find((spot) => spot.session) || this.layout().spots[0];
    if (first) this.select(first);
    this.takeQuestion(this.chosen());
    this.unwatch = options.watch(() => this.refresh());
    this.launches.listener = (said) => {
      if (said) this.say(said, ROLE.attention);
      this.rearrange();
    };
    this.drafts.onProblem = () => { this.showProblem(); this.invalidate(); if (!this.disposed) this.o.requestRender(); };
    this.showProblem();
    if (this.drafts.voice) this.drafts.voice.listener = () => this.heard();
    this.sayVoice();
    // Left by an instance that was never disposed: its press does not count for this one.
    for (const c of this.drafts.composers.values()) if (c.unsent) hold(c);
    proven(this.drafts, this.published, options.machine, options.sessionFile);
    this.watchPanes();
  }

  private showProblem(): void {
    if (!this.drafts.problem) return;
    // A lost image stays said until something else is.
    this.say(this.drafts.problem, ROLE.attention, undefined, this.drafts.problem !== IMAGE_LOST);
    delete this.drafts.problem;
  }

  private rearrange(): void {
    this.signature = "";
    this.refresh();
  }

  /** The key of the session this Pi runs. */
  private get current(): string | null {
    const id = this.o.currentSessionId;
    return id === null ? null : sessionKey({ machine: this.o.machine, id });
  }

  /** Every session on its machine, each message told once, in the map's order. */
  private arrange(data: ReadResult & { machines?: MachineView[] }): SessionView[] {
    const sessions = data.sessions.map((s) => (s.machine === null ? { ...s, machine: this.o.machine } : s));
    this.published = ordered(linkMessages(sessions, data.machines?.map((m) => m.name) ?? [], this.o.machine), this.current);
    const said = this.launches.sync(this.published);
    if (said) this.say(said, ROLE.attention);
    return this.published.filter((s) => !this.launches.hides(sessionKey(s)));
  }

  /** Whether a machine's sessions are all there: one still away has not said them. */
  private listed(machine: string): boolean { return !this.data.machines?.some((m) => m.name === machine && !m.local && m.status !== "online"); }

  get focused(): boolean { return this.hasFocus; }
  set focused(value: boolean) { this.hasFocus = value; this.changed(); }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.timer);
    this.unwatch();
    clearInterval(this.poll);
    this.launches.listener = null;
    delete this.drafts.onProblem;
    this.drafts.voice?.leave();
    for (const c of this.drafts.composers.values()) if (c.unsent) hold(c);
    keepDrafts(this.drafts, this.o.machine, true);
    // Stops the waiting, not the action: the user sent it before closing.
    this.closing.abort();
  }

  invalidate(): void { this.cache = null; this.layoutCache = null; this.hits = []; }

  private changed(): void {
    this.drafts.voice?.check();
    keepDrafts(this.drafts, this.o.machine);
    this.watchPanes();
    void this.sendUnsent();
    this.invalidate();
    if (!this.disposed) this.o.requestRender();
  }

  private say(text: string, tone: Tone, action?: Status["action"], brief = false): void { this.status = { text, tone, ...(action ? { action } : {}), ...(brief ? { until: Date.now() + SENT_FOR } : {}) }; }

  // ---- Dictation ----

  /** The button and its key: starts a recording, or stops the one running. */
  private dictate(): void {
    this.view = "map";
    this.focus = "field";
    this.option = null;
    this.finder = null;
    const running = this.drafts.voice;
    if (running) { running.stop(); return; }
    this.status = null;
    const voice = new Dictation(this.drafts, this.o.machine, this.drafts.bound ?? this.binding());
    voice.listener = () => this.heard();
    if (!voice.start(this.o.events)) this.say(UNAVAILABLE, ROLE.attention);
  }

  /** What arrives counts as unseen: it is drawn, and waited on, before it can be sent. */
  private heard(): void {
    this.refusedAt = Date.now();
    if (!this.drafts.field.empty()) this.changedMeaning(this.meaning());
    this.sayVoice();
    this.changed();
  }

  private sayVoice(): void {
    const said = this.drafts.voiceSaid;
    if (!said) return;
    delete this.drafts.voiceSaid;
    this.say(said, ROLE.attention);
  }

  // ---- What Herdr was asked to start ----

  /** Looks again while a new session has shown nothing, or one is loading. */
  private watchPanes(): void {
    const needed = !this.disposed && ([...this.drafts.composers.values()].some(waiting) || [...this.launches.all.values()].some((l) => l.state === "loading"));
    if (!needed) { clearInterval(this.poll); this.poll = undefined; return; }
    if (this.poll) return;
    this.poll = setInterval(() => void this.checkPanes(), 2000);
    this.poll.unref?.();
  }

  private async checkPanes(): Promise<void> {
    if (this.checking || this.disposed) return;
    this.checking = true;
    this.refresh();
    let changed = proven(this.drafts, this.published, this.o.machine, this.o.sessionFile);
    for (const { entry, why } of await lostPanes(this.drafts, () => this.published, this.o.machine, this.o.herdr)) {
      if (!entry[1].maybe) this.bringBack(entry);
      this.say(why, ROLE.attention);
      changed = true;
    }
    if (await this.launches.lostTabs(this.o.herdr)) changed = true;
    await this.sendUnsent();
    this.checking = false;
    if (changed) this.changed();
  }

  // ---- The question being read ----

  /** What is read from now on is what this session asks now. */
  private takeQuestion(session: SessionView | undefined): void {
    this.kept = session ? session.question : undefined;
    if (session) this.last = session;
  }

  /** How the question being read stands against what the chosen session asks now. */
  private standing(session: SessionView): "current" | "new" | "gone" {
    const standing = this.drafts.to?.agent ? "current" : standingOf(session, this.kept);
    // One out of reach is refused as that, wherever a press would go.
    return standing === "away" ? "current" : standing;
  }

  /** The user goes to what it asks now: from its top, with nothing of it answered. */
  private readQuestion(): void {
    const session = this.chosen();
    if (!session) return;
    this.takeQuestion(session);
    if (session.question) this.walks.delete(this.walkId(session));
    this.follow = null;
    this.option = null;
    this.scroll = 0;
    this.status = null;
    this.refusedAt = Date.now();
    // Asked for by name, with the text in sight: it may answer what is now read.
    const { bound } = this.drafts;
    if (!this.drafts.field.empty()) this.drafts.bound = { ...this.binding(), held: bound?.held || bound?.as.startsWith("answer ") };
    if (this.drafts.bound) this.drafts.voice?.take(this.drafts.bound);
  }

  /** What is written goes as a message, because the question it may have answered is not there any more. */
  private sendInstead(): void {
    if (this.drafts.voice) { this.drafts.voice.stop(); return; }
    this.refresh();
    const session = this.chosen();
    const text = this.drafts.field.getValue();
    if (!session || session.unreachable || this.standing(session) !== "gone" || text.trim() === "") return;
    if (this.reading > 0) { this.say(STILL_READING, ROLE.attention); return; }
    if (this.drawn.who !== this.who() || this.drawn.text !== text || this.drawn.images !== this.drafts.field.images) return;
    if (!this.drafts.field.isWholeSeen()) { this.say("Scroll to read the whole text before sending.", ROLE.attention); return; }
    const unsendable = this.unsendable(text);
    if (unsendable) { this.say(unsendable, ROLE.attention); return; }
    this.takeQuestion(session);
    this.drafts.bound = this.binding();
    this.sendMessage(session, text);
  }

  /** Why this text can't go as a message, in GPUI's words where it has them. */
  private unsendable(text: string): string | null {
    const { images } = this.drafts.field;
    if (/^!!?$/.test(text.trim())) return "There is nothing to run after the !";
    if ((images.length || this.drafts.field.files.length) && text.trimStart().startsWith("!")) return "Shell commands cannot carry attachments. Remove them or drop the leading !.";
    if (images.length + this.drafts.field.files.length > this.imageRoom()) return `Make the terminal taller to see every ${this.drafts.field.files.length ? "attachment" : "image"} before sending. Nothing was sent.`;
    return null;
  }

  // ---- Messages on their way, and the frames they need ----

  private exchanges(): ExchangeView[] {
    return this.sessions.flatMap((s) => s.messages.filter(isExchange));
  }

  /** Lights what arrived since this was opened and was not told yet. */
  private light(): void {
    const names = this.data.machines?.map((m) => m.name) ?? [];
    const exchanges = trafficOf(this.sessions).map((turn) => turn.message).filter(isExchange);
    const replies = repliesOf(exchanges);
    for (const message of exchanges) {
      const key = messageKey(message);
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      if ((message.at ?? 0) < this.opened) continue;
      const { subagent } = message;
      let from = endOf(message.from, message.to, this.sessions, names);
      let to = endOf(message.to, message.from, this.sessions, names);
      // A subagent has no card of its own: the light runs along its line, and is told on its session's card.
      if (subagent) {
        // The minimal view has no way to a subagent for a light to wait for.
        if (this.minimal) continue;
        const own = subagent.direction === "to" ? from : to;
        if (!own || "box" in own) continue;
        const hung: End = { ...own, ...(subagent.taskId ? { agent: subagent.taskId } : {}) };
        [from, to] = subagent.direction === "to" ? [own, hung] : [hung, own];
      }
      if (!to) continue;
      const [sender, recipient] = partiesOf(message, this.sessions);
      const kind = subagent?.kind ?? (replies.has(message) ? "reply" : "message");
      this.tell({ from, to, kind, who: subagent?.direction === "to" ? `${subagent.kind} to ${recipient}` : `From ${sender}`, names: [sender, recipient], text: message.text });
    }
  }

  private tell(told: Omit<Told, "names"> & { names?: Told["names"] }): void {
    const to = "session" in told.to ? this.find(told.to.session) : undefined;
    this.traffic.tell({ ...told, names: told.names ?? ["You", to ? nameOf(to) : ""] }, Date.now());
  }

  /** The lights now on their way or leaving their trail, as the map draws them. */
  private lit(): Light[] { return (this.lights = this.traffic.lights(Date.now())); }

  /** Notes what moves or will leave within the map's lines from `from` up to `to`. */
  private watching(from: number, to: number): void {
    for (const spot of this.layout().spots) {
      const end = this.arrivals.until(spot);
      if (end !== undefined && spot.y < to && spot.y + spot.height > from) this.arrivalEnd = Math.min(this.arrivalEnd ?? end, end);
      const { session } = spot;
      if (!session || spot.agent !== undefined || spot.more || spot.folded) continue;
      if (session.state === "working" && spot.y + 1 >= from && spot.y + 1 < to) this.moving.pulse = true;
      const own = sessionKey(session);
      const told = this.lights.filter((light) => endKey(light.to) === own || (light.from !== null && light.from !== "field" && endKey(light.from) === own));
      const edge = spot.y + spot.height - 1;
      if (edge >= from && edge < to) this.moving.lights.push(...told);
    }
    // One told on a box has no card to be seen on.
    this.moving.lights.push(...this.lights.filter((light) => "box" in light.to));
    if (this.layout().notes.some((note) => note.y >= from && note.y < to)) this.moving.notes = true;
  }

  /** One timer for the next moment the drawn frame goes stale; none when it holds still. */
  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.disposed) return;
    const now = Date.now();
    const tick = FRAME - ((now - this.opened) % FRAME);
    const waits: number[] = [];
    const animating =
      this.moving.lights.some(({ start, trail }) => now - start < TRAVEL || (trail !== undefined && trail < 1 && now >= start + TRAVEL + LINGERS))
      || this.arrivalEnd !== undefined
      || (this.view === "map" && [...this.arrows.values()].some((since) => now - since < GROWS));
    if (animating) waits.push(tick);
    // When one leaves or goes out, only while there is one in sight.
    const next = this.moving.lights.length || this.moving.notes ? this.traffic.next(now) : null;
    if (next !== null) waits.push(Math.max(next - now, animating ? tick : 0));
    if (this.moving.pulse) waits.push(PULSE - ((now - this.opened) % PULSE));
    if (this.status?.until) waits.push(this.status.until - now);
    if (waits.length === 0) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      // Not `invalidate`: nothing the user can act on changed, so what the last frame offers still holds.
      this.cache = null;
      this.layoutCache = null;
      if (this.status?.until && Date.now() >= this.status.until) { this.status = null; this.hits = []; }
      this.o.requestRender();
    }, Math.max(1, Math.min(...waits)));
    this.timer.unref?.();
  }

  // ---- Fleet and selection ----

  private refresh(): void {
    const data = this.o.read();
    const signature = signatureOf(data);
    if (signature === this.signature) return;
    // With other machines, what moves on its own must not take the place the user looks or points at.
    const drawn = data.machines ? this.hits : null;
    const anchor = data.machines ? this.anchor() : undefined;
    const spot = this.spot();
    // Sessions that appeared or left since it was chosen have moved its place.
    if (spot) this.selectedIndex = this.layout().spots.indexOf(spot);
    const before = spot?.session;
    const asked = this.chosen();
    const askedId = asked && this.walkId(asked);
    // Who takes its place if it goes: the next one on the map, else the nearest before it.
    const all = this.layout().spots;
    const heirs = spot ? [...all.slice(this.selectedIndex + 1), ...all.slice(0, this.selectedIndex).reverse()].map((other) => other.key) : [];
    const had = this.drafts.to !== null && this.find(this.drafts.to.key) !== undefined;
    this.data = data;
    this.signature = signature;
    this.sessions = this.arrange(data);
    this.traffic.withoutSessions(new Set(this.sessions.map(sessionKey)));
    this.arrivals.observe(this.sessions, Date.now());
    proven(this.drafts, this.published, this.o.machine, this.o.sessionFile);
    noteFinished(this.finished, this.sessions, this.current, (name) => this.listed(name));
    for (const s of this.sessions) if (!needsYou(s) && this.later.get(sessionKey(s)) === UNTOLD) this.later.delete(sessionKey(s));
    this.light();
    this.keepReading();
    const chosen = this.drafts.to;
    // A chosen session that the search no longer finds stays chosen: the search goes.
    if (chosen && this.find(chosen.key) && !this.shown().some((s) => sessionKey(s) === chosen.key)) this.query = "";
    // One that is back takes what was said of its going with it.
    if (chosen && !had && this.find(chosen.key) && this.status?.text === `“${chosen.name}” — This session closed.`) this.status = null;
    // If a question arrives after a question_open screen refusal, replace the screen message with today's rule.
    if (this.status?.action?.id?.startsWith("open-screen:")) {
      const target = this.find(this.status.action.id.slice("open-screen:".length));
      if (target && needsYou(target)) this.say("It has a question for you now.", ROLE.attention);
    }
    // It stays the recipient: what was written for it goes to nobody else unless the user chooses.
    if (chosen && !this.find(chosen.key) && had) this.say(`“${chosen.name}” — This session closed.`, ROLE.attention);
    if (this.option && this.option.of !== this.question()) {
      this.option = null;
      this.say("This question is no longer waiting: it asks something else now. Nothing was sent.", ROLE.attention);
    }
    // A press already on its way was not aimed at a question that has only just come.
    const asks = this.chosen();
    if (asks?.question && this.standing(asks) === "current" && this.walkId(asks) !== askedId) {
      this.askedAt = Date.now();
      if (this.askedOf === sessionKey(asks)) this.replaces(asks);
    }
    // Said as it happens: the text was written for something that has changed.
    if (!this.drafts.field.empty()) this.changedMeaning(this.meaning());
    this.layoutCache = null;
    // A box that got its first sessions: its own first, not the next machine's.
    const filled = spot?.empty && !this.spot() ? this.layout().spots.find((other) => other.machine === spot.machine) : undefined;
    if (filled) this.select(filled);
    else this.keepSelection(before, heirs);
    if (anchor) this.hold(anchor);
    // Clicks on what was drawn stay good until something else is drawn in its place.
    if (drawn?.length) this.moved = { hits: drawn, at: Date.now() };
    this.changed();
  }

  /** The chosen one as it is now; after an answer from here, its next question too. */
  private keepReading(): void {
    const session = this.chosen();
    if (!session) return;
    this.last = session;
    const follow = this.follow;
    if (!follow || follow.of !== this.drafts.to!.key) return;
    const running = session.state !== "idle" && session.state !== "unknown";
    if (session.question === null) this.kept = null;
    else if (this.standing(session) !== "current" && this.drafts.field.empty()) {
      this.takeQuestion(session);
      this.follow = null;
      this.option = null;
      this.scroll = 0;
    }
    if (follow.ran && !running) this.follow = null;
    follow.ran ||= running;
  }

  /** The spot that must stay on its row: the chosen one, or the first in sight once the wheel has moved away. */
  private anchor(): { key: string; y: number } | undefined {
    const spot = this.roam ? this.layout().spots.find((other) => other.y >= this.mapScroll) : this.spot();
    return spot && { key: spot.key, y: spot.y };
  }

  private hold({ key, y }: { key: string; y: number }): void {
    const spot = this.layout().spots.find((other) => other.key === key);
    if (!spot) return;
    this.mapScroll = Math.max(0, this.mapScroll + spot.y - y);
    // Under a question, one column scrolls panel and map together.
    if (this.chosen()?.question && this.cols < SIDE_FROM && this.scroll > 0) this.scroll = Math.max(0, this.scroll + spot.y - y);
  }

  /** The same spot when it is still there, else its session (a subagent finished), else whatever took its place. */
  private keepSelection(before: SessionView | undefined, heirs: string[] = []): void {
    const spots = this.layout().spots;
    if (this.spot()) return;
    if (before && this.shown().some((s) => sessionKey(s) === sessionKey(before))) {
      this.selected = spotKey(sessionKey(before));
      this.layoutCache = null;
      return;
    }
    const heir = heirs.find((key) => spots.some((spot) => spot.key === key));
    const next = spots.find((spot) => spot.key === heir) ?? spots[Math.min(this.selectedIndex, spots.length - 1)];
    if (next) this.select(next);
    else this.selected = null;
  }

  private find(key: string): SessionView | undefined { return this.sessions.find((s) => sessionKey(s) === key); }

  /** The sessions the map shows: all of them, or those the search finds. */
  private shown(): SessionView[] { return this.query.trim() === "" ? this.sessions : this.sessions.filter((s) => found(s, this.query)); }

  private queue(): SessionView[] { return queueOf(this.sessions, this.later); }

  private layout(): MapLayout {
    const width = Math.max(MIN_COLS, this.cols >= SIDE_FROM && !this.noPanel() ? this.cols - sideOf(this.cols) - 1 : this.cols);
    const boxed = this.o.rows() >= BOXED_FROM;
    if (this.layoutCache?.width !== width || this.layoutCache.boxed !== boxed) {
      const { theme, machine } = this.o;
      const chosen = this.drafts.to?.key ?? null;
      const ringed = this.focus === "map" ? this.selected : this.ring();
      // Reading its conversation in the panel is seeing its notice.
      const reading = this.view === "map" && !this.drafts.to?.agent ? this.paneled() : undefined;
      if (this.view === "map") this.traffic.read(reading);
      const lights = this.lit();
      if (chosen !== this.arrowsOf) { this.arrows.clear(); this.arrowsOf = chosen; }
      const curves = new Set<string>();
      const grown = (key: string) => {
        curves.add(key);
        const since = this.arrows.get(key) ?? Date.now();
        this.arrows.set(key, since);
        return 1 - (1 - Math.min(1, (Date.now() - since) / GROWS)) ** 5;
      };
      const layout = layoutMap(this.shown(), { notes: this.traffic.over(Date.now()), notice: (s) => this.traffic.mark(s), machines: this.data.machines, queue: this.queue().map(sessionKey), width, boxed, paint: theme, selected: ringed, unfolded: this.unfolded,
        expanded: this.expanded, all: this.sessions, chosen, query: this.query, current: this.current, machine,
        faded: Math.floor((Date.now() - this.opened) / PULSE) % 2 === 1,
        finished: (s) => this.finished.get(sessionKey(s)) === "unseen", lights,
        places: this.places, hidden: this.hidden, written: this.written, window: this.window, marked: this.ring(), hovered: this.hovered, minimal: this.minimal, onButton: this.onButton, grown });
      for (const key of this.arrows.keys()) if (!curves.has(key)) this.arrows.delete(key);
      this.arrivals.paint(layout, theme, Date.now());
      this.layoutCache = { width, boxed, layout };
    }
    return this.layoutCache.layout;
  }

  /** The map's lines as drawn: its head is made now, with the search box as the keyboard has it. */
  private mapLines(): string[] {
    const { lines, summary } = this.layout();
    const { width } = this.layoutCache!;
    const { theme } = this.o;
    const room = findRoom(width);
    let content: string;
    if (this.finder) {
      this.finder.focused = this.hasFocus;
      const typed = this.finder.render(room)[0] ?? "";
      content = typed + " ".repeat(Math.max(0, room - visibleWidth(typed)));
    } else {
      const shown = fit(oneLine(this.query) || FIND, room).trimEnd();
      content = theme.fg(ROLE.hint, shown) + " ".repeat(Math.max(0, room - visibleWidth(shown)));
    }
    return [headLine(width, summary, findBox(content, theme), true, theme, { on: this.minimal, focused: this.onButton }), ...lines.slice(1)];
  }

  /** What the map says when the search finds nothing, and the button that shows every session again. */
  private nothing(width: number): { lines: string[]; button: { row: number; x: number; width: number } } {
    const { theme } = this.o;
    const said = wrap(`Nothing matches “${oneLine(this.query.trim())}”`, Math.max(1, width - 2));
    const button = "[Show all sessions]";
    const lines = [this.mapLines()[0]!, "", ...said.map((line) => ` ${theme.fg(ROLE.secondary, line)}`), ` ${theme.bold(button)}`];
    return { lines, button: { row: lines.length - 1, x: 1, width: visibleWidth(button) } };
  }

  /** The map, or what it says instead, as the one column pages it. */
  private mapSection(width: number): string[] {
    if (this.sessions.length === 0) return [];
    return this.query.trim() !== "" && this.shown().length === 0 ? this.nothing(width).lines : this.mapLines();
  }

  private spot(): Spot | undefined { return this.layout().spots.find((spot) => spot.key === this.selected); }

  private select(spot: Spot): void {
    this.selected = spot.key;
    this.selectedIndex = this.layout().spots.indexOf(spot);
    this.roam = false;
    this.layoutCache = null;
  }

  private moveToEnd(first: boolean): void {
    const { spots } = this.layout();
    const to = first ? spots[0] : spots.reduce<Spot | undefined>((last, spot) => (!last || spot.y >= last.y ? spot : last), undefined);
    if (to) this.select(to);
  }

  private move(way: "up" | "down" | "left" | "right"): void {
    const from = this.spot();
    const to = from && neighbour(this.layout().spots, from, way);
    if (to) this.select(to);
  }

  private movePage(way: "up" | "down"): void {
    const start = this.spot()?.y ?? 0;
    const sign = way === "down" ? 1 : -1;
    for (;;) {
      const before = this.spot()?.y ?? start;
      this.move(way);
      const y = this.spot()?.y ?? start;
      if ((y - before) * sign <= 0 || Math.abs(y - start) >= this.bodyHeight - 2) return;
    }
  }

  private toggleFold(machine: string): void {
    const folded = this.spot()?.folded;
    if (this.unfolded.delete(machine)) {
      // A folded session's own row goes away with the fold; the line that holds it takes the selection.
      if (folded) this.selected = foldKey(machine);
    } else this.unfolded.add(machine);
    this.layoutCache = null;
    this.keepSelection(undefined);
  }

  private toggleHidden(key: string): void {
    if (!this.hidden.delete(key)) this.hidden.add(key);
    this.layoutCache = null;
    this.keepSelection(this.find(key));
  }

  /** `-` on a card hides its subagents, or shows them again. */
  private toggleMinimal(): void {
    this.minimal = !this.minimal;
    this.o.saveMinimal?.(this.minimal);
    // The arrows were on a subagent: they go to its card, which stands for it.
    const spot = this.minimal ? this.spot() : undefined;
    if (spot?.session && (spot.agent !== undefined || spot.more)) this.selected = spotKey(sessionKey(spot.session));
    if (this.minimal) this.traffic.withoutSubagents();
    this.layoutCache = null;
  }

  private hideAtCursor(): boolean {
    const spot = this.spot();
    // The minimal view shows no subagent, so there is nothing to fold.
    if (this.minimal) return Boolean(spot?.session);
    if (!spot?.session || spot.agent !== undefined || spot.more || !spot.session.subagents.length || this.query.trim() !== "") return false;
    this.toggleHidden(sessionKey(spot.session));
    return true;
  }

  private toggleAgents(key: string): void {
    if (this.hidden.has(key)) { this.toggleHidden(key); return; }
    if (!this.expanded.delete(key)) this.expanded.add(key);
    this.layoutCache = null;
    this.keepSelection(this.find(key));
  }

  // ---- Keys ----

  handleInput(data: string): void {
    this.roam = false;
    this.keyed = true;
    const asked = this.confirmation;
    this.act(data, decodePrintableKey(data) ?? data, (binding) => this.o.keybindings.matches(data, binding));
    // The user asked for this one with a key, so a click on its yes is not the last click repeated.
    if (this.confirmation && this.confirmation !== asked) this.lastClick = null;
  }

  /** A key press, or a click on the hint that names one. */
  private act(data: string, key: string, is: Is): void {
    const voice = this.drafts.voice;
    // Before any other step: Escape drops the recording, and Enter only stops it.
    if (voice && voice.phase !== "transcribing" && is("tui.select.cancel")) { voice.discard(); this.changed(); return; }
    if (voice && (is("tui.input.submit") || is("tui.select.confirm"))) { voice.stop(); this.changed(); return; }
    if (this.tooSmall()) { if (is("tui.select.cancel")) this.o.close(); return; }
    if (matchesKey(data, "alt+c")) { this.o.close(); return; }
    if (is("tui.select.cancel")) this.tab = null;
    if (this.confirmation) this.confirmKey(this.confirmation, key, is);
    else if (this.finder) this.findKey(this.finder, data, is);
    else if (this.attaching) this.pathKeys(this.attaching, data, is);
    else if (this.pickingFolder) this.folderKeys(data, is);
    else if (this.picker) this.pickKey(this.picker, key, is);
    else if (this.target) this.targetKeys(is);
    else if (is("tui.select.cancel")) { if (this.back()) { this.o.close(); return; } }
    else this.mainKey(data, key, is);
    this.changed();
  }

  /** One step back; true when there is none left, and Escape closes. */
  private back(): boolean {
    if (this.view !== "map") this.view = "map";
    else if (this.query) this.search("");
    else if (this.drafts.to) this.choose(null, true);
    else return true;
    return false;
  }

  /** The combinations shown on screen: none is Pi's, gentle-pi's or the editor's. */
  private shortcut(data: string): boolean {
    const run = ([
      ["alt+n", () => this.newSession()],
      ["alt+t", () => this.dictate()],
      ["alt+w", () => this.openTargets()],
      ["alt+o", () => this.openSession()],
      ["alt+r", () => this.putLater()],
      ["alt+j", () => this.undoLater()],
      ["alt+m", () => this.openProfiles(this.chosen())],
      ["alt+h", () => { this.view = this.view === "help" ? "map" : "help"; this.scroll = 0; }],
      ["alt+e", () => this.nextThatNeeds()],
      ["alt+i", () => this.putBack(this.setAside()[0])],
      ["alt+=", () => this.showMore()],
      ["alt+-", () => { if (!this.all.delete("folded")) this.all.add("folded"); }],
    ] as const).find(([name]) => matchesKey(data, name))?.[1];
    run?.();
    return run !== undefined;
  }

  private mainKey(data: string, key: string, is: Is): void {
    if (this.shortcut(data)) return;
    const { field } = this.drafts;
    const empty = field.getValue() === "";
    if (this.onButton) {
      this.layoutCache = null;
      if (key === " " || is("tui.select.confirm") || is("tui.input.submit")) { this.toggleMinimal(); return; }
      this.onButton = false;
      if (is("tui.input.tab")) { this.toMap(); return; }
    }
    if (is("tui.input.tab")) { this.tabOn(); return; }
    if (this.tab && this.focus === "panel" && (key === " " || is("tui.select.confirm") || is("tui.input.submit"))) { this.pressTab(); return; }
    this.tab = null;
    if (matchesKey(data, "ctrl+v") && this.o.clipboard) { this.pasteClipboard(this.o.clipboard); return; }
    if (data.startsWith("\x1b[200~")) { if (!this.dropped(data)) this.write(data); return; }
    if (!key.startsWith("\x1b") && key.charCodeAt(0) >= 32 && key !== "\x7f") {
      // Space chooses the card the keyboard is on.
      if (empty && this.focus === "map" && key === " " && !this.option && this.selected) { this.chooseSpot(this.selected); return; }
      // The keyboard on the map has its own keys; in the field both are text.
      if (empty && this.focus === "map" && key === "/" && this.sessions.length > 0) { this.openFinder(); return; }
      if (empty && this.focus === "map" && key === "-" && this.hideAtCursor()) return;
      // With nothing written, a number opens that session of the list, or goes to that option.
      if (empty && /^[1-9]$/.test(key) && this.pressNumber(Number(key))) return;
      this.write(data);
      return;
    }
    const newLine = is("tui.input.newLine");
    if (newLine && this.focus === "field" && !empty) { this.edit(data); return; }
    if (is("tui.select.confirm") || is("tui.input.submit") || newLine) {
      if (this.focus === "map" && !this.option) { if (this.selected) this.chooseSpot(this.selected); }
      else this.submit();
      return;
    }
    const way = is("tui.select.up") ? "up" : is("tui.select.down") ? "down" : is("tui.editor.cursorLeft") ? "left" : is("tui.editor.cursorRight") ? "right" : null;
    const current = this.chosen();
    const optionCount = this.option && current && this.part(current)?.options.length;
    if (this.option && optionCount && (way === "up" || way === "down")) {
      const allowed = current?.question?.remoteKind === "tool_permission" ? (current.question.allowedOptions ?? []) : null;
      if (allowed && allowed.length) {
        const at = Math.max(0, allowed.indexOf(this.option.index));
        const next = Math.max(0, Math.min(allowed.length - 1, at + (way === "up" ? -1 : 1)));
        this.option = { ...this.option, index: allowed[next]! };
      } else {
        this.option = { ...this.option, index: Math.max(0, Math.min(optionCount - 1, this.option.index + (way === "up" ? -1 : 1))) };
      }
      return;
    }
    const mapped = this.focus === "map" || empty;
    const paging = is("tui.select.pageUp") ? "up" : is("tui.select.pageDown") ? "down" : null;
    const end = matchesKey(data, "home") ? true : matchesKey(data, "end") ? false : null;
    // A chosen session's panel takes the page keys wherever the keyboard is, once a long draft is at its end.
    const panelled = this.view === "map" && this.paneled() !== undefined;
    if (paging && this.focus === "field" && this.drafts.field.isCut() && (this.drafts.field.scrollBy(paging === "up" ? -3 : 3) || !panelled)) return;
    // A written answer takes no page key it can't use: they are how the question over it is read.
    if (!mapped && !(paging && panelled)) this.edit(data);
    else if (this.view !== "map" && (way === "up" || way === "down" || paging)) this.scroll += (way === "up" || paging === "up" ? -1 : 1) * (paging ? this.bodyHeight - 1 : 1);
    else if (paging && panelled) { this.following = false; this.scroll += (paging === "up" ? -1 : 1) * this.panelStep; }
    else if (paging) { this.focus = "map"; this.following = true; this.movePage(paging); }
    else if (end !== null) { this.focus = "map"; this.following = true; this.moveToEnd(end); }
    else if (way) {
      // The first arrow takes the keyboard to the map, on the card it is at.
      const first = way === "down" && this.focus === "field" && !this.drafts.to;
      this.focus = "map";
      this.following = true;
      this.option = null;
      // Down from the field lands on the first card.
      if (first) { this.toMap(); return; }
      const spot = this.spot();
      // On the folded line left and right close and open it.
      if ((way === "left" || way === "right") && spot && spot.key === foldKey(spot.machine)) {
        if (this.unfolded.has(spot.machine) !== (way === "right")) this.toggleFold(spot.machine);
      } else this.move(way);
    } else this.edit(data);
  }

  /** A key of the field's own editor: cursor, deletion, a new line. */
  private edit(data: string): void {
    this.focus = "field";
    this.option = null;
    this.refusedAt = null;
    this.drafts.field.handleInput(data);
    if (this.drafts.field.empty()) this.drafts.bound = null;
  }

  /** Typing anywhere writes. */
  private write(data: string): void {
    this.view = "map";
    this.status = null;
    this.drafts.bound ??= this.binding();
    this.edit(typed(data));
  }

  // ---- Images ----

  /** A paste made of paths, one of them an image's, adds the images; false leaves it to be pasted as text. */
  private dropped(data: string): boolean {
    const content = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(typed(data))?.[1];
    const paths = content === undefined ? null : droppedPaths(content);
    // Files that are there attach; a path to nothing is text like any other.
    if (!paths || !(paths.some(({ path }) => IMAGE_NAME.test(path)) || paths.every(({ path }) => existsSync(path)))) return false;
    this.whileReading(Promise.all(paths.map(async ({ path, raw }) => IMAGE_NAME.test(path) ? { raw, image: await openNamedImage(path) } : { raw, file: existsSync(path) ? attachedFile(path) : null })), (read) => {
      for (const { raw, image, file } of read) {
        if (file) { if (file.ok) this.drafts.field.attachFile(file.file); else this.say(file.words, ROLE.attention); }
        else if (image?.ok) this.attach(image.image);
        else if (image && image.reason === "too-large") this.say(image.words, ROLE.attention);
        else this.drafts.field.insert(raw);
      }
    });
    return true;
  }

  private pasteClipboard(read: () => Promise<ClipboardResult>): void {
    this.whileReading(read(), (result) => {
      if (result.ok) this.attach(result.image);
      else this.say(result.words, ROLE.attention);
    });
  }

  /** Nothing is sent while something is being read, and what is read goes only into the text it was asked for. */
  private whileReading<T>(reading: Promise<T>, done: (read: T) => void): void {
    this.view = "map";
    this.status = null;
    this.focus = "field";
    this.option = null;
    this.drafts.bound ??= this.binding();
    this.reading++;
    const field = this.drafts.field;
    const to = this.drafts.to?.key ?? null;
    const dest = this.drafts.to ? null : this.destination();
    void reading.then((read) => {
      this.reading--;
      if (this.disposed) return;
      if (this.drafts.field !== field || (this.drafts.to?.key ?? null) !== to || (dest !== null && !sameDestination(this.destination(), dest))) this.say("The image was not added: you went on to another message.", ROLE.attention);
      else done(read);
      if (field.empty()) this.drafts.bound = null;
      else this.drafts.bound ??= this.binding();
      this.changed();
    }, () => { this.reading--; });
  }

  private attach(image: Image): void {
    const refusal = totalRefusal([...this.drafts.field.images, image]);
    if (refusal) this.say(refusal.words, ROLE.attention);
    else this.drafts.field.attach(image);
  }

  /** How many attachments can be drawn with the text and its recipient still on screen. */
  private imageRoom(): number { return Math.max(1, this.o.rows() - 14); }

  /** One row above the text for each attachment: what it is, its size and a button that takes it away. */
  private imageRows(width: number, left: number, top: number): string[] {
    const { field } = this.drafts;
    const room = this.imageRoom();
    const all = [
      ...field.images.map((image, i) => ({ head: `${imageToken(i + 1)} `, name: image.name, size: image.size, id: `image:${i + 1}`, remove: () => field.removeImage(i + 1) })),
      ...field.files.map((file, i) => ({ head: "", name: file.name, size: file.bytes, id: `file:${i + 1}`, remove: () => field.removeFile(i + 1) })),
    ];
    const shown = all.length > room ? all.slice(0, room - 1) : all;
    const rows = shown.map(({ head, name: whole, size, id, remove }, i) => {
      const tail = ` · ${sizeLabel(size)}  `;
      const name = fit(whole, Math.max(1, Math.min(visibleWidth(whole), width - visibleWidth(head + tail) - REMOVE.length)));
      const row = `${head}${name}${tail}`;
      this.hits.push({ x: left + visibleWidth(row), y: top + i, width: REMOVE.length, id, commit: true, of: `${id} ${whole} ${size}`, run: () => {
        this.focus = "field";
        remove();
        if (field.empty()) this.drafts.bound = null;
      } });
      return `${row}${this.o.theme.fg(ROLE.chosen, REMOVE)}`;
    });
    const hidden = all.length - shown.length;
    return hidden ? [...rows, `… ${hidden} more ${field.files.length ? "attachments" : "images"}`] : rows;
  }

  // ---- A file by its path: a terminal has no window to pick one in ----

  private askPath(): void {
    this.attaching = this.attaching ? null : new Input({ prompt: "" });
    this.focus = "field";
    this.finder = null;
  }

  private pathKeys(input: Input, data: string, is: Is): void {
    if (is("tui.select.cancel")) { this.attaching = null; return; }
    if (!is("tui.select.confirm") && !is("tui.input.submit")) { input.handleInput(data); return; }
    this.attaching = null;
    const typed = input.getValue().trim();
    if (!typed) return;
    const found = droppedPaths(typed)?.map((p) => p.path);
    this.attachPaths(found ?? [resolve(this.localBase(), typed.replace(/^(['"])(.*)\1$/, "$2"))]);
  }

  /** Images go as images and any other file by its path, as GPUI's `load_path`. */
  private attachPaths(paths: string[]): void {
    this.whileReading(Promise.all(paths.map(async (path) => IMAGE_NAME.test(path) ? { image: await openNamedImage(path) } : { file: attachedFile(path) })), (read) => {
      for (const { image, file } of read) {
        if (file) { if (file.ok) this.drafts.field.attachFile(file.file); else this.say(file.words, ROLE.attention); }
        else if (image?.ok) this.attach(image.image);
        else if (image) this.say(image.words, ROLE.attention);
      }
    });
  }

  // ---- Mouse ----

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult {
    if (event.type === "click") this.keyed = false;
    const taken = { handled: true, render: false };
    if (this.tooSmall()) return taken;
    if (event.type === "wheel") {
      const area = this.mapArea;
      const delta = event.wheelDelta ?? 0;
      if (event.y < this.boxHeight && this.drafts.field.isCut()) this.drafts.field.scrollBy(delta);
      else if (area && event.x >= area.x && event.x < area.x + area.width && event.y >= area.y && event.y < area.y + area.height) {
        this.roam = true;
        this.mapScroll += delta;
      } else {
        this.scroll += delta;
        // In one column the map's cursor would pull the screen back to itself.
        if (this.cols < SIDE_FROM) this.following = false;
      }
      this.changed();
      return { handled: true };
    }
    const { x, y } = event;
    const under = (hits: Hit[]) => hits.find((h) => h.y === y && x >= h.x && x < h.x + h.width);
    // Nothing is drawn for it: the card under the mouse only keeps its place when the fleet moves.
    if (event.type === "move") {
      this.hovered = under(this.hits)?.id ?? null;
      // A note stays while the mouse is on it.
      if (this.traffic.hold(this.hovered?.startsWith("note:") ? Number(this.hovered.slice(5)) : null, Date.now())) {
        this.cache = null;
        this.layoutCache = null;
        this.o.requestRender();
      }
      return taken;
    }
    if (event.type !== "click" || event.button !== "left") return taken;
    const hit = under(this.hits);
    // A machine has just put something else where this was aimed.
    if (this.moved && Date.now() - this.moved.at < SETTLE && under(this.moved.hits)?.id !== hit?.id) return taken;
    const before = this.lastClick;
    // A double click repeats nothing; and what sends or stops waits at or near where another thing was just clicked.
    const now = Date.now();
    const near = before !== null && now - before.at < SETTLE && Math.abs(before.x - x) <= NEAR && Math.abs(before.y - y) <= 1;
    if ((event.clickCount ?? 1) > 1) return taken;
    if (hit?.commit && near && (before.id !== hit.id || before.of !== hit.of)) { before.at = now; return taken; }
    this.lastClick = { x, y, id: hit?.id, of: hit?.of, at: now };
    if (!hit) return taken;
    this.tab = null;
    this.onButton = false;
    hit.run(x);
    this.changed();
    return { handled: true };
  }

  private clickSpot(wanted: string): void {
    // A click keeps the keyboard in the field.
    this.focus = "field";
    this.chooseSpot(wanted);
  }

  // ---- The recipient ----

  private chosen(): SessionView | undefined { return this.drafts.to ? this.find(this.drafts.to.key) : undefined; }

  private binding(): Bound { return { to: this.drafts.to?.key ?? null, as: this.meaning() }; }

  /**
   * The one rule of where a text goes. A free one, never sent and no question's answer, goes with the recipient the
   * user `picked`, where that takes it as a message or a new session. Anything else keeps what it was written for
   * until the user takes another destination by its button.
   */
  private rebind(picked: boolean): void {
    if (this.drafts.field.empty()) { this.drafts.bound = null; return; }
    const bound = (this.drafts.bound ??= this.binding());
    const now = this.meaning();
    const dest = this.destination();
    const free = !bound.held && !this.drafts.voice?.wrote() && (bound.as.startsWith("message") || bound.as.startsWith("agent ") || bound.as === formatNewBound(dest.folder, dest.machine));
    if (picked) {
      // The press that chose is not also the one that sends.
      this.refusedAt = Date.now();
      if (free && now !== "gone" && now !== "held" && !now.startsWith("answer ")) this.drafts.bound = this.binding();
    }
    this.changedMeaning(now);
  }

  private nameIn(key: string): string {
    const session = this.find(key);
    if (session) return `“${shortName(session)}”`;
    let label = key;
    try {
      const parts: unknown = JSON.parse(key);
      if (Array.isArray(parts) && typeof parts[1] === "string") label = parts[1];
    } catch { /* malformed key */ }
    return `“${fit(oneLine(label), NAME).trimEnd()}”`;
  }

  /** Says so when the text was written for something other than what Enter would do with it now. */
  private changedMeaning(now: string): boolean {
    const { bound, to } = this.drafts;
    const here = to?.key ?? null;
    if (!bound || now === "gone" || (bound.to === here && (bound.as === now || (bound.as === "new" && !to)))) return false;
    // A session and each of its subagents are recipients of their own.
    const elsewhere = bound.to !== here || bound.as.startsWith("agent ") || now.startsWith("agent ");
    const was = !bound.to ? "a new session" : `${bound.as.startsWith("agent ") ? "a subagent of " : ""}${this.nameIn(bound.to)}`;
    const there = !to ? "a new session" : to.agent ? `“${to.agent.name}”` : this.nameIn(to.key);
    const wasNew = parseNewBound(bound.as);
    const unknownRemote = !wasNew && bound.as.startsWith(REMOTE_NEW_PREFIX) ? bound.as.slice(REMOTE_NEW_PREFIX.length) : null;
    const nowNew = parseNewBound(now);
    const text = unknownRemote
      ? `This was written for a new session on ${oneLine(unknownRemote)}, and no folder is known for it. Choose a place before sending.`
      : elsewhere
      ? `This was written for ${was}, not for ${there}.`
      : wasNew && nowNew
      ? `This was written for a new session ${formatDestination(wasNew)}; here it would start ${formatDestination(nowNew)}.`
      : wasNew
      ? `This was written for a new session ${formatDestination(wasNew)}; here it would start in ${this.folderName()}.`
      : bound.as === UNTRUSTED
      ? "An older version kept this as an answer, maybe to another question."
      : !bound.as.startsWith("answer ")
      ? "It has a question for you now."
      : now.startsWith("answer ") || now === "held"
        ? "This question is no longer waiting: it asks something else now."
        : "This question is no longer waiting for an answer.";
    const label = now === "held" ? "See what it asks now" : elsewhere
      ? !to ? "Start a new session with it" : now.startsWith("answer ") ? `Answer ${there} with it` : `Send it to ${there}`
      : now.startsWith("message") ? "Send it as a message" : now.startsWith("answer ") ? "See what it asks now" : "Continue";
    if (unknownRemote) {
      this.say(`${text} Nothing was sent; your text is still here.`, ROLE.attention);
      return true;
    }
    this.say(`${text} Nothing was sent; your text is still here.`, ROLE.attention, {
      label,
      id: "rebind-target",
      run: () => {
        // Going to the question, or writing after it is gone, is reading what there is now.
        if (now === "held" || (now === "message" && this.chosen()?.question === null)) this.takeQuestion(this.chosen());
        this.drafts.bound = { ...this.binding(), held: bound.held || bound.as.startsWith("answer ") };
        this.drafts.voice?.take(this.drafts.bound);
        this.status = null;
        this.refusedAt = Date.now();
        this.changed();
      },
    });
    return true;
  }

  /** The card the chosen one is ringed on. */
  private ring(): string | null {
    const { to } = this.drafts;
    return to ? (to.agent ? agentKey(to.key, to.agent.id, 0) : spotKey(to.key)) : null;
  }

  /** What Enter would do with the text now. */
  private meaning(): string {
    const { to } = this.drafts;
    // The folder (and remote machine, if any) is part of what a new session's text was written for.
    if (!to) { const d = this.destination(); return formatNewBound(d.folder, d.machine); }
    const session = this.chosen();
    if (!session) return "gone";
    if (to.agent) return `agent ${to.agent.id}`;
    const standing = this.standing(session);
    // Never an answer to a question that was not read.
    if (standing === "new") return canAnswer(session) && session.question!.custom ? "message asked" : "message";
    if (standing === "gone") return session.question ? "held" : "message";
    const step = session.question ? this.walked(session).given.length : 0;
    const isPerm = session.question?.remoteKind === "tool_permission";
    return !isPerm && canAnswer(session, step) && this.part(session)!.custom ? `answer ${questionSig(session.question!)}#${step}` : "message";
  }

  private walkId(session: SessionView): string { return `${sessionKey(session)}\n${session.question ? questionSig(session.question) : ""}`; }

  private walked(session: SessionView): Walk {
    const of = session.question ? questionSig(session.question) : "";
    const id = this.walkId(session);
    let state = this.walks.get(id);
    if (!state) {
      state = { of, given: [], marks: [], reviewing: false };
      if (of) this.walks.set(id, state);
    }
    return state;
  }

  /** The part of the question that is being answered. */
  private part(session: SessionView): QuestionPart | undefined {
    const { question } = session;
    return question ? question.parts[this.walked(session).given.length] ?? question : undefined;
  }

  /** The question of the chosen session, as far as an option of it can be taken. */
  private question(): string | null {
    const session = this.chosen();
    return session && !this.drafts.to!.agent && this.standing(session) === "current" && canAnswer(session, this.walked(session).given.length) ? questionSig(session.question!) : null;
  }

  private recipient(session: SessionView, agentId?: string): Recipient {
    const at = session.subagents.findIndex((a) => a.id === agentId);
    return { key: sessionKey(session), name: shortName(session), ...(at < 0 ? {} : { agent: { id: agentId!, ...subagentNames(session)[at]! } }) };
  }

  /** One text and one recipient: what is written stays. `picked`: the user chose this recipient. */
  private choose(to: Recipient | null, picked = false): void {
    // Opening its panel is reading the result: the line under the box has done its work.
    const was = this.drafts.to;
    const ended = was && !this.find(was.key) ? was.name : null;
    this.drafts.to = to;
    this.option = null;
    this.refusedAt = null;
    this.status = null;
    // Back from a subagent, its list stays open.
    const listed = was?.key === to?.key && this.all.has("agents");
    this.all.clear();
    if (listed) this.all.add("agents");
    this.follow = null;
    this.tab = null;
    this.last = null;
    this.takeQuestion(to ? this.find(to.key) : undefined);
    if (to?.agent && !this.minimal) this.hidden.delete(to.key);
    this.scroll = 0;
    this.view = "map";
    this.following = false;
    this.rebind(picked);
    if (ended && !to && !this.drafts.field.empty()) this.say(`“${ended}” closed. What is written would now start a new session.`, ROLE.attention, (this.status as Status | null)?.action);
    this.layoutCache = null;
    if (!to) return;
    // Opening a finished session marks it seen right away so its card and totals update on this frame.
    if (!to.agent && this.finished.get(to.key) === "unseen") { this.finished.delete(to.key); this.all.add("finished"); }
    // Chosen before the layout is read, so a folded one has its card.
    this.selected = spotKey(to.key);
    if (to.agent) this.expanded.add(to.key);
    const spot = this.layout().spots.find((other) => other.key === this.ring()) ?? this.spot();
    if (spot) this.select(spot);
  }

  /** The chosen one again leaves nobody chosen. */
  private toggle(session: SessionView, agentId?: string): void {
    const { to } = this.drafts;
    const next = this.recipient(session, agentId);
    if (to && to.key === next.key && to.agent?.id === next.agent?.id) this.choose(null, true);
    else this.choose(next, true);
  }

  private chooseKey(id: string, picked = true): void {
    const session = this.find(id);
    if (!session) return;
    if (!this.shown().some((s) => sessionKey(s) === id)) this.query = "";
    this.choose(this.recipient(session), picked);
  }

  /** Enter or a click on a spot of the map. */
  private chooseSpot(wanted: string): void {
    const spot = this.layout().spots.find((other) => other.key === wanted);
    if (!spot) return;
    this.finder = null;
    this.select(spot);
    const { session } = spot;
    if (spot.more && session) this.toggleAgents(sessionKey(session));
    else if (session) this.toggle(session, spot.agent);
    else this.toggleFold(spot.machine);
  }

  /** True when the number had something to open or to go to. */
  private pressNumber(number: number): boolean {
    if (!this.drafts.to) {
      const waiting = this.queue()[number - 1];
      // Opened from the list, its options take numbers too.
      if (waiting) { this.chooseKey(sessionKey(waiting)); this.focus = "panel"; }
      return waiting !== undefined;
    }
    const session = this.chosen();
    // Off the box, a number meant for an option is not text either when the question read is not the current one.
    if (this.focus !== "field" && session && this.standing(session) !== "current") return true;
    const of = this.question();
    const q = this.chosen()?.question;
    const allowed = q?.remoteKind === "tool_permission" ? (q.allowedOptions ?? []) : null;
    const targetIndex = allowed ? allowed[number - 1] : number - 1;
    if (this.focus === "field" || of === null || targetIndex === undefined || targetIndex >= this.part(this.chosen()!)!.options.length) return false;
    this.view = "map";
    this.focus = "panel";
    this.following = false;
    this.option = { index: targetIndex, of };
    return true;
  }

  private nextThatNeeds(): void {
    const shown = new Set(this.shown().map(sessionKey));
    const queue = this.queue().filter((s) => !s.unreachable && shown.has(sessionKey(s)));
    const here = queue.findIndex((s) => sessionKey(s) === this.drafts.to?.key);
    const next = queue[(here + 1) % queue.length];
    if (next) { this.chooseKey(sessionKey(next)); this.focus = "panel"; }
    else this.say(this.query ? "No session the search finds needs you" : "No session needs you", ROLE.secondary);
  }

  private showMore(): void {
    if (!this.drafts.to) { this.allFinished = true; this.allFailed = true; return; }
    const every = ["about", "asked", "said", "tasks", "agents", "resources"];
    const full = every.every((part) => this.all.has(part));
    for (const part of every) if (full) this.all.delete(part); else this.all.add(part);
  }

  private putLater(): void {
    const session = this.chosen();
    if (!session || !needsYou(session)) { this.say("Only a session that needs you can be left for later", ROLE.secondary); return; }
    const id = sessionKey(session);
    this.later.delete(id);
    this.later.set(id, askedOf(session));
    this.putOff = id;
    const said = `“${this.title(session)}” waits for later.`;
    this.choose(null);
    this.refusedAt = Date.now();
    this.say(said, ROLE.secondary, { label: "Undo", id: "undo", run: () => this.undoLater() });
  }

  private undoLater(): void {
    const id = this.putOff;
    this.putOff = null;
    const session = id === null ? undefined : this.find(id);
    if (!session || !this.later.delete(sessionKey(session))) { if (!this.undoClose()) this.say("Nothing to undo", ROLE.secondary); return; }
    this.chooseKey(sessionKey(session));
  }

  // ---- Find, and the list of recipients ----

  /** The search is the box on the map's head: the keyboard goes there, and the map shows its first row. */
  private openFinder(): void {
    if (this.sessions.length === 0) return;
    this.view = "map";
    this.focus = "field";
    this.mapScroll = 0;
    this.roam = false;
    this.finder = new Input({ prompt: "" });
    this.finder.handleInput(this.query);
    this.layoutCache = null;
  }

  private findKey(finder: Input, data: string, is: Is): void {
    if (is("tui.select.cancel")) { this.finder = null; this.search(""); return; }
    if (is("tui.select.down")) { this.finder = null; this.toMap(); return; }
    if (is("tui.input.tab")) { this.finder = null; this.focus = "map"; this.onButton = true; this.layoutCache = null; return; }
    if (is("tui.select.confirm") || is("tui.input.submit")) { this.chooseFound(); return; }
    finder.handleInput(data);
    if (finder.getValue() !== this.query) this.search(finder.getValue());
  }

  /** Down: the keyboard goes on to the first row of the map. */
  private toMap(): void {
    const { spots } = this.layout();
    const first = spots.find((spot) => spot.session && !spot.agent && !spot.more) ?? spots[0];
    this.focus = "map";
    this.following = true;
    if (first) this.select(first);
  }

  /** Enter: the first card the search finds is chosen, or the subagent it is found by. Nothing is sent. */
  private chooseFound(): void {
    if (this.query.trim() === "") return;
    const first = this.layout().spots.find((spot) => spot.session && !spot.folded && !spot.agent && !spot.more) ?? this.layout().spots.find((spot) => spot.session);
    const session = first?.session;
    if (!session) return;
    const agent = foundItself(session, this.query) ? undefined : session.subagents.find((a) => foundAgent(a, this.query));
    this.finder = null;
    this.choose(this.recipient(session, agent?.id), true);
    this.focus = "field";
    // As after picking from a list: the same Enter again must not send to who was just chosen.
    this.refusedAt = Date.now();
  }

  /** Searches, and puts the cursor on the first one found: a session, or the subagent it is found by. */
  private search(query: string): void {
    this.query = query;
    this.layoutCache = null;
    if (query.trim() !== "") {
      const { spots } = this.layout();
      const first = spots.find((spot) => spot.session);
      const session = first?.session;
      const agent = session && !foundItself(session, query) ? spots.find((spot) => spot.session === session && session.subagents.some((a) => a.id === spot.agent && foundAgent(a, query))) : undefined;
      if (first) this.select(agent ?? first);
    } else this.keepSelection(undefined);
  }

  /** Known local places where a new session can start, cached until sessions, Herdr folders, or chosen folder change. */
  private knownPlaces(): Place[] {
    const dest = this.destination();
    const chosen = dest.machine ? null : (this.drafts.destination ? dest.folder : null);
    const localCwds = this.sessions.filter((s) => !s.machine || s.machine === this.o.machine).map((s) => s.project.cwd);
    const key = [this.o.cwd, chosen ?? "", this.o.machine, ...localCwds, "\x01", ...this.herdrFolders].join("\0");
    if (this.placesCache?.key === key) return this.placesCache.list;
    const list = listPlaces(this.o.cwd, this.sessions, this.o.machine, realPathOf, chosen, this.herdrFolders);
    this.placesCache = { key, list };
    return list;
  }

  /** Fetches this machine's Herdr workspace folders asynchronously. Deferred if the menu is open so rows never move under the pointer. */
  private refreshHerdrFolders(): void {
    const fetch = this.o.herdr?.workspaceFolders;
    if (!fetch || this.herdrFoldersLoading) return;
    this.herdrFoldersLoading = true;
    void fetch().then((folders) => {
      this.herdrFoldersLoading = false;
      if (this.disposed) return;
      if (this.target) {
        this.pendingHerdrFolders = folders;
        return;
      }
      this.applyHerdrFolders(folders);
    }, () => {
      this.herdrFoldersLoading = false;
    });
  }

  private applyHerdrFolders(folders: string[]): void {
    const same = folders.length === this.herdrFolders.length && folders.every((f, i) => f === this.herdrFolders[i]);
    if (same) return;
    this.herdrFolders = folders;
    this.placesCache = null;
    this.changed();
  }

  private closeTargets(): void {
    this.target = null;
    if (this.pendingHerdrFolders !== null) {
      const next = this.pendingHerdrFolders;
      this.pendingHerdrFolders = null;
      this.applyHerdrFolders(next);
    }
  }

  /** The single destination value (machine + folder) for a new session. */
  private destination(): Destination { return this.drafts.destination ?? { machine: null, folder: this.o.cwd }; }

  /** The local folder relative paths start from (this machine's cwd when targeting another machine). */
  private localBase(): string { return localBaseOf(this.destination(), this.o.cwd); }

  /** One place that sets the destination on drafts. */
  private setDestination(d: Destination): void { this.drafts.destination = d; }

  /** The folder a new session starts in right now. */
  private targetFolder(): string { return this.destination().folder; }

  /** Remote machines that are online and support starting sessions. */
  private remoteMachines(): MachineView[] {
    return (this.data.machines ?? []).filter((m) => !m.local && m.status === "online" && m.startSession === true);
  }

  /** Remote machines that are online but whose helper is too old to start sessions. */
  private oldRemoteMachines(): MachineView[] {
    return (this.data.machines ?? []).filter((m) => !m.local && m.status === "online" && m.startSession !== true);
  }

  private freeUnknownRemote(folder: string, machine: string | null): void {
    const bound = this.drafts.bound;
    if (!bound || parseNewBound(bound.as) || !bound.as.startsWith(REMOTE_NEW_PREFIX)) return;
    this.drafts.bound = { to: null, as: formatNewBound(folder, machine) };
  }

  /** Choose a local folder for a new session and bind the draft to it. */
  private chooseFolder(path: string, picked: boolean): void {
    this.setDestination({ machine: null, folder: path });
    if (picked) this.freeUnknownRemote(path, null);
    this.choose(null, picked);
    keepDrafts(this.drafts, this.o.machine);
  }

  /** Choose a remote machine and folder for a new session and bind the draft to both. */
  private chooseRemoteFolder(machine: string, path: string): void {
    this.setDestination({ machine, folder: path });
    this.freeUnknownRemote(path, machine);
    this.choose(null, true);
    keepDrafts(this.drafts, this.o.machine);
  }

  private openFolderPicker(): void {
    this.pickingFolder = { input: new Input({ prompt: "" }), error: null, matches: [], matchIndex: 0, truncated: false };
    this.attaching = null;
    this.finder = null;
    this.focus = "field";
    this.updateFolderMatches();
  }

  private openRemoteFolderPicker(machine: string): void {
    this.pickingFolder = { input: new Input({ prompt: "" }), error: null, matches: [], matchIndex: 0, truncated: false, machine, loading: true, repos: [], seq: 0 };
    this.attaching = null;
    this.finder = null;
    this.focus = "field";
    this.fetchRemoteFolders(machine, "");
  }

  private fetchRemoteFolders(machine: string, prefix: string): void {
    const picker = this.pickingFolder;
    if (!picker || picker.machine !== machine) return;
    const seq = (picker.seq ?? 0) + 1;
    picker.seq = seq;
    picker.loading = true;
    const fetch = this.o.remoteFolders;
    if (!fetch) {
      picker.loading = false;
      picker.error = "That machine cannot list folders right now.";
      return;
    }
    let call: ReturnType<typeof fetch>;
    try {
      call = fetch(machine, prefix, { signal: this.closing.signal });
    } catch {
      picker.loading = false;
      picker.error = `Could not read folders on ${machine}.`;
      this.changed();
      return;
    }
    void Promise.resolve(call).then((res) => {
      if (this.disposed) return;
      const now = this.pickingFolder;
      if (!now || now.machine !== machine || now.seq !== seq) return;
      now.loading = false;
      if (res && typeof res === "object" && res.ok) {
        const repos = Array.isArray(res.repos)
          ? res.repos.filter((r) => r && typeof r === "object" && typeof r.path === "string" && typeof r.name === "string" && typeof r.label === "string")
          : [];
        const completions = Array.isArray(res.completions)
          ? res.completions.filter((c): c is string => typeof c === "string")
          : [];
        now.repos = repos;
        const repoPaths = prefix.trim() === "" ? repos.map((r) => r.path) : [];
        const combined = [...repoPaths, ...completions.filter((c) => !repoPaths.includes(c))];
        now.matches = combined;
        now.truncated = Boolean(res.truncated);
        now.matchIndex = Math.min(now.matchIndex, Math.max(0, combined.length - 1));
        now.error = null;
      } else if (res && typeof res === "object") {
        now.error = oneLine(typeof res.message === "string" ? res.message : "") || `Could not read folders on ${machine}.`;
      } else {
        now.error = `Could not read folders on ${machine}.`;
      }
      this.changed();
    }).catch(() => {
      if (this.disposed) return;
      const now = this.pickingFolder;
      if (!now || now.machine !== machine || now.seq !== seq) return;
      now.loading = false;
      now.error = `Could not read folders on ${machine}.`;
      this.changed();
    });
  }

  private updateFolderMatches(): void {
    if (!this.pickingFolder) return;
    if (this.pickingFolder.machine) {
      this.fetchRemoteFolders(this.pickingFolder.machine, this.pickingFolder.input.getValue());
      return;
    }
    const { matches, truncated } = completeFolders(this.pickingFolder.input.getValue(), this.localBase());
    this.pickingFolder.matches = matches;
    this.pickingFolder.truncated = truncated;
    this.pickingFolder.matchIndex = Math.min(this.pickingFolder.matchIndex, Math.max(0, matches.length - 1));
  }

  private submitFolder(raw: string): void {
    if (!this.pickingFolder) return;
    if (this.pickingFolder.machine) {
      const machine = this.pickingFolder.machine;
      const picked = raw.trim() || this.pickingFolder.matches[this.pickingFolder.matchIndex] || "";
      if (!picked) {
        this.pickingFolder.error = "Type a folder path.";
        return;
      }
      if (!isAbsolute(picked)) {
        this.pickingFolder.error = "Type a full folder path (starting with /).";
        return;
      }
      this.pickingFolder = null;
      this.chooseRemoteFolder(machine, picked);
      this.refusedAt = Date.now();
      return;
    }
    const checked = checkFolder(raw, this.localBase());
    if (!checked.ok) {
      this.pickingFolder.error = checked.reason;
      return;
    }
    this.pickingFolder = null;
    this.chooseFolder(checked.path, true);
    this.refusedAt = Date.now();
  }

  private folderKeys(data: string, is: Is): void {
    const picker = this.pickingFolder!;
    if (is("tui.select.cancel")) { this.pickingFolder = null; return; }
    if (is("tui.select.confirm") || is("tui.input.submit")) {
      this.submitFolder(picker.input.getValue());
      return;
    }
    if (data === "\t" || matchesKey(data, "tab")) {
      if (picker.machine) {
        const next = picker.matches[picker.matchIndex];
        if (next) {
          picker.input.setValue(next);
          picker.error = null;
          this.updateFolderMatches();
        }
        return;
      }
      const completion = completeFolders(picker.input.getValue(), this.localBase());
      const next = completion.common ?? completion.matches[picker.matchIndex];
      if (next) {
        picker.input.setValue(next);
        picker.error = null;
        this.updateFolderMatches();
      }
      return;
    }
    if (is("tui.select.up") && picker.matches.length > 0) {
      picker.matchIndex = Math.max(0, picker.matchIndex - 1);
      return;
    }
    if (is("tui.select.down") && picker.matches.length > 0) {
      picker.matchIndex = Math.min(picker.matches.length - 1, picker.matchIndex + 1);
      return;
    }
    picker.input.handleInput(data);
    picker.error = null;
    this.updateFolderMatches();
  }

  /** Known places for a new session, and (unless `placesOnly`) everyone who can be written to. */
  private targets(placesOnly = false): Array<{ id: string; on: string; label: string; run: () => void; disabled?: boolean }> {
    const starts = this.knownPlaces().map((place, i) => ({
      id: i === 0 ? "new-session" : `new-session:${place.path}`,
      on: `place:${place.path}`,
      label: `New session in ${place.name}`,
      run: () => this.chooseFolder(place.path, true),
    }));
    const dest = this.destination();
    const remoteChosen = dest.machine
      ? [{
          id: `new-session-remote-chosen:${dest.machine}:${dest.folder}`,
          on: `remote-place:${dest.machine}\0${dest.folder}`,
          label: `New session ${formatDestination(dest)}`,
          run: () => this.chooseRemoteFolder(dest.machine!, dest.folder),
        }]
      : [];
    const remotes = this.remoteMachines().map((m) => ({
      id: `new-session-remote:${m.name}`,
      on: `remote:${m.name}`,
      label: `New session on ${m.name}, in a folder you choose`,
      run: () => this.openRemoteFolderPicker(m.name),
    }));
    const oldRemotes = this.oldRemoteMachines().map((m) => ({
      id: `old-remote:${m.name}`,
      on: `old-remote:${m.name}`,
      label: `${m.name} needs the package updated to start sessions there`,
      disabled: true,
      run: () => {},
    }));
    const another = { id: "another-folder", on: "another", label: ANOTHER_FOLDER, run: () => this.openFolderPicker() };
    if (placesOnly) return [...starts, ...remoteChosen, ...remotes, ...oldRemotes, another];
    return [...starts, ...remoteChosen, ...remotes, ...oldRemotes, another, ...this.sessions.flatMap((s) => {
      const names = subagentNames(s);
      const id = sessionKey(s);
      return [{ id: targetId(id), on: spotKey(id), label: `${this.title(s)} · ${placeOf(s, this.o.machine)}`, run: () => { this.choose(this.recipient(s), true); } },
        ...s.subagents.map((a, i) => {
          const task = taskOf(s, a);
          const label = `    ↳ ${names[i]!.name}${task ? ` · ${cutTo(task, MENU_TASK_MOST)}` : ""}`;
          return { id: targetId(id, a.id), on: agentKey(id, a.id, 0), label, run: () => { this.choose(this.recipient(s, a.id), true); } };
        })];
    })];
  }

  private openTargets(placesOnly = false): void {
    this.refreshHerdrFolders();
    const all = this.targets(placesOnly).filter((t) => !t.disabled);
    const dest = this.destination();
    const now = this.drafts.to
      ? this.ring()
      : dest.machine
        ? `remote-place:${dest.machine}\0${dest.folder}`
        : `place:${realPathOf(dest.folder)}`;
    const match = all.find((t) => t.on === now || (t.on.startsWith("place:") && `place:${realPathOf(t.on.slice(6))}` === now));
    this.target = { id: (match ?? all[0])?.id ?? "", ...(placesOnly ? { placesOnly: true } : {}) };
  }

  /** Nobody is chosen and the box has the keyboard: what is written starts a session. */
  private newSession(): void {
    this.finder = null;
    this.focus = "field";
    this.openTargets(true);
  }

  private pickTarget(id: string): void {
    const picked = this.targets(this.target?.placesOnly).find((t) => t.id === id);
    if (!picked || picked.disabled) return;
    this.closeTargets();
    this.focus = "field";
    picked.run();
  }

  private targetKeys(is: Is): void {
    const list = this.target!;
    const all = this.targets(list.placesOnly).filter((t) => !t.disabled);
    if (is("tui.select.cancel") || !all.length) { this.closeTargets(); return; }
    const row = all.findIndex((t) => t.id === list.id);
    // Gone since it was drawn: Enter must not choose someone else unseen.
    if (row < 0) list.id = all[0]!.id;
    else if (is("tui.select.up")) list.id = all[Math.max(0, row - 1)]!.id;
    else if (is("tui.select.down")) list.id = all[Math.min(all.length - 1, row + 1)]!.id;
    else if (is("tui.select.confirm")) {
      if (this.shownTargets && !this.shownTargets.has(list.id)) return;
      this.pickTarget(list.id);
      // The press that chose from the list is not also the one that sends.
      this.refusedAt = Date.now();
    }
  }

  /** The list's rows, the highlighted one always among them. */
  private targetLines(cols: number, hits: Hit[], top: number, maxLines?: number): string[] {
    const { theme } = this.o;
    const list = this.target!;
    this.shownTargets = new Set();
    const all = this.targets(list.placesOnly);
    const selectable = all.filter((t) => !t.disabled);
    if (!selectable.some((t) => t.id === list.id)) list.id = selectable[0]?.id ?? "";
    const dest = this.destination();
    const chosen = this.drafts.to
      ? this.ring()
      : dest.machine
        ? `remote-place:${dest.machine}\0${dest.folder}`
        : `place:${realPathOf(dest.folder)}`;
    const isChosen = (on: string) => on === chosen || (on.startsWith("place:") && `place:${realPathOf(on.slice(6))}` === chosen);
    const cap = Math.floor(this.o.rows() / 3);
    const available = maxLines !== undefined ? Math.max(0, Math.min(cap, maxLines - 1)) : Math.max(1, cap);
    const size = Math.min(all.length, available);
    const row = all.findIndex((t) => t.id === list.id);
    const first = size > 0 ? Math.max(0, Math.min((row < 0 ? 0 : row) - Math.floor(size / 2), all.length - size)) : 0;
    const lines = [theme.fg(ROLE.hint, list.placesOnly ? "Where to start the new session" : "Who you are talking to")];
    for (const t of all.slice(first, first + size)) {
      if (maxLines !== undefined && lines.length >= maxLines) break;
      if (t.id === "another-folder" && lines.length > 1 && (maxLines === undefined || lines.length + 2 <= maxLines)) {
        lines.push(theme.fg(ROLE.hint, "─".repeat(Math.min(cols, 24))));
      }
      if (t.disabled) {
        for (const wrapped of wrap(t.label, Math.max(10, cols - 2))) {
          if (maxLines !== undefined && lines.length >= maxLines) break;
          lines.push(theme.fg(ROLE.hint, `  ${wrapped}`));
        }
        continue;
      }
      const y = top + lines.length;
      this.shownTargets.add(t.id);
      hits.push({ x: 0, y, width: cols, id: `to:${t.id}`, run: () => this.pickTarget(t.id) });
      const label = fit(t.label, cols - 2).trimEnd();
      const on = isChosen(t.on);
      const mark = on ? "✓ " : "  ";
      lines.push(t.id === list.id ? `${theme.fg(ROLE.chosen, on ? "✓ " : "› ")}${theme.bold(label)}` : `${on ? theme.fg(ROLE.chosen, mark) : mark}${label}`);
    }
    return lines;
  }

  private title(s: SessionView, width = NAME): string { return titleOf(s, this.sessions, width, this.o.machine); }

  /** A session by name, with its machine when that is another one. */
  private label(s: SessionView): string {
    const title = this.title(s);
    const machine = s.machine && s.machine !== this.o.machine ? oneLine(s.machine) : null;
    return machine && !title.endsWith(`(${machine})`) ? `${title} · ${machine}` : title;
  }

  // ---- Sending ----

  /** Texts that are not in the field and are not on their way. */
  private setAside(): Array<[string, Composer]> {
    return [...this.drafts.composers].filter(([, c]) => !c.sending && !waiting(c) && (c.input.getValue() !== "" || Boolean(c.files?.length)));
  }

  /** Back into the field, for whom it was written; what is there takes its place in the list. */
  private putBack(entry: [string, Composer] | undefined): void {
    if (!entry) return;
    if (this.drafts.voice) { this.say("Stop the dictation first.", ROLE.attention); return; }
    const [id, c] = entry;
    const written = this.drafts.field.getValue();
    this.drafts.composers.delete(id);
    if (!this.drafts.field.empty()) this.keep(written, this.drafts.to, { sending: false, bound: this.drafts.bound, images: this.drafts.field.images, files: this.drafts.field.files });
    this.drafts.field.setText("");
    if (c.kind === "new") {
      const dest = destinationOf(c);
      if (dest) this.setDestination(dest);
    }
    this.choose(recipientOf(c, this.o.machine));
    this.refusedAt = Date.now();
    this.drafts.field.setText(c.input.getValue(), c.images, c.files);
    const bound = boundOf(c, this.o.machine);
    const needsHeld = Boolean(c.maybe || c.returned || c.kind === "answer");
    if (c.kind === "new") {
      const target = draftTarget(bound, c.machine && c.machine !== this.o.machine ? c.machine : null);
      this.drafts.bound = target.bound && needsHeld ? { ...target.bound, held: true } : target.bound;
    } else {
      this.drafts.bound = bound
        ? needsHeld ? { ...bound, held: true } : bound
        : needsHeld ? { to: recipientOf(c, this.o.machine)?.key ?? null, as: c.kind === "answer" ? UNTRUSTED : "message", held: true }
        : null;
    }
    this.rebind(false);
    this.focus = "field";
  }

  private keep(text: string, to: Recipient | null, state: Partial<Composer>): [string, Composer] {
    const dest = this.destination();
    const [machine, sessionId] = to ? (JSON.parse(to.key) as [string, string]) : [dest.machine ?? this.o.machine, ""];
    const entry: Composer = {
      kind: to ? "message" : "new", sessionId, ...(machine === this.o.machine ? {} : { machine }), name: to?.name ?? `a new session ${formatDestination(dest)}`,
      ...(to?.agent ? { agent: to.agent } : {}), input: { getValue: () => text }, sending: true, ...state,
    };
    const id = `text:${Date.now()}:${this.sentCount++}`;
    this.drafts.composers.set(id, entry);
    return [id, entry];
  }

  /** Takes the text out of the field: a second Enter finds nothing to send. */
  private take(text: string, state: Partial<Composer> = {}): [string, Composer] {
    const bound = this.drafts.bound ?? this.binding();
    const kept = this.keep(text, this.drafts.to, { bound, images: this.drafts.field.images, files: this.drafts.field.files, ...state });
    this.drafts.field.setText("");
    this.drafts.bound = null;
    // On disk before it leaves this process.
    keepDrafts(this.drafts, this.o.machine, true);
    return kept;
  }

  /** It did not go: back to the field keeping what it was written for, else to a line of its own. Returns true if the target/question changed. */
  private bringBack([id, entry]: [string, Composer]): boolean {
    entry.sending = false;
    const bound = entry.bound ?? boundOf(entry, this.o.machine);
    if (bound) entry.bound = { ...bound, held: true };
    const entryDest = entry.kind === "new" ? destinationOf(entry) : null;
    const same = (this.drafts.to?.key ?? null) === (recipientOf(entry, this.o.machine)?.key ?? null)
      && this.drafts.to?.agent?.id === entry.agent?.id
      && (entry.kind !== "new" || !entryDest || sameDestination(this.destination(), entryDest));
    if (this.disposed || entry.maybe || !same || this.drafts.voice || !this.drafts.field.empty()) { entry.returned = true; return false; }
    this.drafts.composers.delete(id);
    this.drafts.field.setText(entry.input.getValue(), entry.images, entry.files);
    this.drafts.bound = entry.bound ?? null;
    return this.changedMeaning(this.meaning());
  }

  private submit(): void {
    if (this.drafts.voice) { this.drafts.voice.stop(); return; }
    const text = this.drafts.field.getValue();
    const { files } = this.drafts.field;
    // Files alone are a message; with an option or a review under the keys, Enter is still theirs.
    const written = text.trim() !== "" || (files.length > 0 && !this.option && !this.reviewing());
    if (!written) {
      const current = this.chosen();
      if (current && this.standing(current) !== "current") return;
      const reviewWalk = current?.question ? this.walked(current) : null;
      if (reviewWalk?.reviewing) { this.sendReview(); return; }
      if (this.option) this.sendOption(this.option.index, true);
      // Enter again ends a part that takes several, once the marks have been there to see.
      else if (this.question() !== null && this.drawn.question === this.question()) {
        if (Date.now() - this.markedAt >= SETTLE) this.endPart();
        else this.markedAt = Date.now();
      }
      return;
    }
    if (this.reading > 0) { this.say(STILL_READING, ROLE.attention); return; }
    // The screen can be a moment behind the files: decide on what is published now.
    this.refresh();
    const now = this.meaning();
    const { to } = this.drafts;
    const session = this.chosen();
    if (to && !session) { this.say(`Nothing was sent. “${to.name}” — ${this.gone()} Choose who to write to.`, ROLE.attention); return; }
    if (session?.unreachable) { this.say(`${awayOf(session)}. Nothing was sent; your text is still here.`, ROLE.attention); return; }
    if (session && this.standing(session) === "gone") {
      if (!this.changedMeaning(now)) this.say("This question is no longer waiting. Nothing was sent; your text is still here.", ROLE.attention);
      return;
    }
    // Only what the last frame showed, to whom it showed it. The redraw is already asked for.
    const { images } = this.drafts.field;
    if (this.drawn.who !== this.who() || this.drawn.text !== text || this.drawn.images !== images || this.drawn.files !== this.drafts.field.files) return;
    if (!this.drafts.field.isWholeSeen()) {
      this.say("Scroll to read the whole text before sending.", ROLE.attention);
      return;
    }
    if (this.refusedAt !== null && Date.now() - this.refusedAt < SETTLE) { this.refusedAt = Date.now(); return; }
    if (this.changedMeaning(now)) {
      this.refusedAt = Date.now();
      return;
    }
    const answering = Boolean(to && session) && now.startsWith("answer ");
    if (answering && (images.length || files.length)) { this.say("An answer is only text. Remove the images and files, or send them as a message.", ROLE.attention); return; }
    const unsendable = answering ? null : this.unsendable(text);
    if (unsendable) { this.say(unsendable, ROLE.attention); return; }
    if (!to || !session) { this.startSession(text); return; }
    if (now.startsWith("answer ") && this.walked(session).reviewing) {
      this.say("Choose Change to answer a part again, or clear the text to send these. Nothing was sent.", ROLE.attention);
      return;
    }
    if (now.startsWith("answer ")) {
      if (!this.drawn.asked) { this.readOn("question"); return; }
      if (this.justRead("question")) return;
      const part = this.part(session);
      const walk = this.walked(session);
      const oneLineText = text.replace(/\r\n|\r|\n/g, " ");
      const answer: PartAnswer = part?.multi && walk.marks.length && session.question!.full && session.capabilities.answerFull
        ? { options: [...walk.marks], text: oneLineText }
        : { text: oneLineText };
      if (answer.options && (!this.toldMarks(answer.options) || this.justRead("sends"))) return;
      this.answerPart(session, answer, this.take(text));
      return;
    }
    this.sendMessage(session, text);
  }

  /** An attached file can have gone or changed since: nothing goes naming it. `files`: what its rows are to show from now on. */
  private outdated(files: readonly AttachedFile[]): { words: string; files: readonly AttachedFile[] } | null {
    let changed: string | undefined;
    const current: AttachedFile[] = [];
    for (const file of files) {
      const now = attachedFile(file.path);
      if (!now.ok) return { words: now.words, files };
      const { bytes, modified, canonical } = now.file;
      if (bytes !== file.bytes || modified !== file.modified || canonical !== file.canonical) changed ??= file.name;
      current.push(now.file);
    }
    return changed ? { words: `${changed} changed since you attached it. Nothing was sent; send again to send it as it is now.`, files: current } : null;
  }

  /** Whether a file of the box stops the send. A held key is not the next, deliberate one. */
  private boxOutdated(): boolean {
    const stale = this.outdated(this.drafts.field.files);
    if (!stale) return false;
    this.drafts.field.files = stale.files;
    this.refusedAt = Date.now();
    this.say(stale.words, ROLE.attention);
    return true;
  }

  private sendMessage(session: SessionView, text: string): void {
    const to = this.drafts.to!;
    if (!session.capabilities.sendMessage) { this.say(`${shortName(session)} cannot receive messages from here`, ROLE.failure); return; }
    const local = (session.machine ?? this.o.machine) === this.o.machine;
    const { files } = this.drafts.field;
    if (files.length && !local) { this.say("Files can't go to another machine yet. Remove them to send your message, which is still here.", ROLE.attention); return; }
    if (this.boxOutdated()) return;
    const { images } = this.drafts.field;
    if (images.length) {
      if (!session.capabilities.sendImages) { this.say("This session can't take images", ROLE.attention); return; }
      const total = totalRefusal(images);
      if (total) { this.say(total.words, ROLE.attention); return; }
    }
    // Its subagents listen to nobody else, finished or not: the session is told which one it is about.
    const agent = to.agent && session.subagents.find((a) => a.id === to.agent!.id);
    const task = agent ? cutTo(taskOf(session, agent), LINE_MOST) : "";
    const body = withFiles(to.agent ? `About your subagent ${to.agent.real}${task ? ` (${task})` : ""}: ${text}` : text, files, session.project.cwd);
    if (local) {
      const why = this.sendHere(session, body, images, () => this.take(text));
      if (why) this.say(why, ROLE.attention);
      return;
    }
    const limit = session.source === "tower" ? LIMITS.tower : LIMITS.feed;
    // Each image adds its path and type to the action.
    const staging = needsStaging(body, { ...limit, bytes: limit.bytes - images.length * IMAGE_REF_BYTES });
    const message = (said: string, refs: ImageRef[]): ActionRequest => ({ kind: "send_prompt", text: said, ...(refs.length ? { images: refs } : {}) });
    const refs: ImageRef[] = [];
    if (!images.length && !staging) { this.deliver(session, message(body, []), this.take(text)); return; }
    const entry = this.take(text);
    this.say(`Message to ${this.label(session)}: sending…`, ROLE.secondary);
    const failed = (words: string) => {
      entry[1].sending = false;
      entry[1].failed = words;
      const drifted = this.bringBack(entry);
      if (!drifted || !this.status) this.say(words, ROLE.attention);
      this.changed();
    };
    const away = "Its machine is out of reach. Your message is still here.";
    const signal = this.closing.signal;
    const go = (said: string) => { this.deliver(session, message(said, refs), entry); this.changed(); };
    const lost = () => { if (!signal.aborted) failed("The message couldn't be saved to a file. It is still here."); };
    const long = () => (this.o.stage ? this.o.stage(session.machine!, body, { signal }) : Promise.resolve({ ok: false as const, words: away }))
      .then((staged) => { if (signal.aborted) return; if (staged.ok) go(staged.message); else failed(staged.words); });
    if (!images.length) { void long().catch(lost); return; }
    // One upload at a time.
    this.uploads = this.uploads.then(async () => {
      for (const image of images) {
        if (signal.aborted) return;
        const staged = this.o.stageImage ? await this.o.stageImage(session.machine!, { bytes: image.bytes, mimeType: image.mimeType }, { signal }) : { ok: false as const, words: away };
        if (signal.aborted) return;
        if (!staged.ok) { failed(staged.words); return; }
        refs.push({ path: staged.path, mimeType: image.mimeType });
      }
      if (staging) await long();
      else go(body);
    }).catch(lost);
  }

  /** To a session on this machine; why nothing left, else null. `take` hands over the text just before it goes. */
  private sendHere(session: SessionView, body: string, images: readonly Image[], take: () => [string, Composer]): string | null {
    const limit = session.source === "tower" ? LIMITS.tower : LIMITS.feed;
    // Each image adds its path and type to the action.
    const staging = needsStaging(body, { ...limit, bytes: limit.bytes - images.length * IMAGE_REF_BYTES });
    const refs: ImageRef[] = [];
    for (const image of images) {
      const staged = stageImage(image);
      if (!staged.ok) return staged.words;
      refs.push({ path: staged.path, mimeType: image.mimeType });
    }
    const staged = staging ? stage(body) : null;
    if (staged && !staged.ok) return staged.words;
    this.deliver(session, { kind: "send_prompt", text: staged ? staged.message : body, ...(refs.length ? { images: refs } : {}) }, take());
    return null;
  }

  private reviewing(): boolean {
    const session = this.chosen();
    return Boolean(session?.question && this.standing(session) === "current" && this.walked(session).reviewing);
  }

  /** Nothing goes until the whole review has been drawn, to whom the box says. */
  private sendReview(): void {
    this.refresh();
    const session = this.chosen();
    if (!session?.question || this.standing(session) !== "current" || !this.walked(session).reviewing || this.drawn.who !== this.who()) return;
    if (!this.drawn.review) { this.readOn("review"); return; }
    const walk = this.walked(session);
    if (this.justRead("review") || !this.settled() || this.askAgain(walk)) return;
    this.ready = { of: null, at: 0 };
    this.answerQuestion(session, walk.given, null);
  }

  /** Not all of it has been drawn yet: only says so. A press that scrolled would read it for the person. */
  private readOn(what: string): void {
    this.refusedAt = Date.now();
    this.say(`Scroll to read the whole ${what} before sending.`, ROLE.attention);
    this.status!.unread = what as "question" | "review";
  }

  /** Some of what a press sends has only just appeared, so the press was aimed before it. */
  private justRead(...blocks: string[]): boolean {
    const now = Date.now();
    const recent = blocks.filter((block) => now - (this.read.at.get(block) ?? 0) < SETTLE);
    for (const block of recent) this.read.at.set(block, now);
    if (recent.length) this.waited();
    return recent.length > 0;
  }

  /** A press ignored by a wait is not a broken key. What a refusal already says stays. */
  private waited(): void {
    if (this.status?.tone !== ROLE.attention) this.say("Nothing was sent: that had only just appeared. Press again.", ROLE.attention);
  }

  /** No confirmation is taken as soon as it is there: that press was aimed at what came before. */
  private settled(): boolean {
    const now = Date.now();
    if (now - Math.max(this.ready.at, this.refusedAt ?? 0) >= SETTLE) return true;
    this.refusedAt = now;
    this.waited();
    return false;
  }

  /** What may have arrived is sent again only by a second press. */
  private askAgain(walk: Walk): boolean {
    if (!walk.unsure) return false;
    walk.unsure = false;
    this.refusedAt = Date.now();
    this.say("It may already have arrived. Press Enter again to send it once more.", ROLE.attention);
    return true;
  }

  /** `keyed`: by Enter, on the option the frame showed with the keyboard; else by a click on it. */
  private sendOption(index: number, keyed: boolean): void {
    this.refresh();
    const session = this.chosen();
    const of = this.question();
    if (!session || of === null) { this.say("That question is gone or changed. Nothing was sent.", ROLE.attention); return; }
    if (session.question?.remoteKind === "tool_permission" && !session.question.allowedOptions?.includes(index)) {
      this.say("Only its own tab can take this answer.", ROLE.attention);
      return;
    }
    if (this.drawn.who !== this.who() || this.drawn.question !== of || (keyed && this.option?.of !== of)) return;
    // Enter can overtake the frame that shows which option it is on.
    if (keyed && this.drawn.option !== index) { this.waited(); return; }
    if (Date.now() - this.askedAt < SETTLE) { this.waited(); return; }
    if (this.replacing?.of === this.walkId(session) && Date.now() - (this.replacing.at ?? Date.now()) < REPLACING_SETTLE) { this.waited(); return; }
    if (!this.drawn.asked) { this.readOn("question"); return; }
    // The rows it lacked have only just come up.
    if (this.justRead("question", `option ${index}`)) return;
    if (keyed && Date.now() - (this.refusedAt ?? 0) < SETTLE) { this.refusedAt = Date.now(); this.waited(); return; }
    if (!this.drawn.options.has(index)) {
      const preview = this.previews.get(index);
      this.say(preview === "cut" ? "Its preview is too long to show whole here. Answer it in its session." : preview === "folded" ? "Open its whole preview and read it before choosing it."
        : "Scroll to read that whole answer before choosing it.", ROLE.attention);
      return;
    }
    // Seen before, but scrolled away since: brought back into sight first. A permission is not scrolled by a press.
    if (!this.drawn.shown.has(index)) {
      if (session.question?.remoteKind === "tool_permission") this.say("Scroll to that answer before choosing it.", ROLE.attention);
      else this.shownOption = null;
      return;
    }
    this.option = null;
    if (!this.part(session)!.multi) { this.answerPart(session, { options: [index] }, null); return; }
    const walk = this.walked(session);
    this.markedAt = Date.now();
    walk.marks = walk.marks.includes(index) ? walk.marks.filter((mark) => mark !== index) : [...walk.marks, index].sort((a, b) => a - b);
  }

  /** The button that ends a part which takes several. */
  private endPart(): void {
    this.refresh();
    const session = this.chosen();
    const of = this.question();
    if (!session || of === null || this.drawn.question !== of || this.drawn.who !== this.who()) return;
    const walk = this.walked(session);
    const { marks } = walk;
    if (!marks.length) return;
    if (!this.drawn.asked) { this.readOn("question"); return; }
    if (!marks.every((m) => this.drawn.options.has(m))) { this.say("Scroll to read every marked option before sending.", ROLE.attention); return; }
    if (!this.toldMarks(marks)) return;
    if (this.justRead("question", "sends", ...marks.map((m) => `option ${m}`)) || !this.settled() || this.askAgain(walk)) return;
    this.answerPart(session, { options: marks }, null);
  }

  /** The last frame showed, whole, the button with these marks on it. */
  private toldMarks(marks: number[]): boolean {
    if (this.drawn.sends === marks.join()) return true;
    this.refusedAt = Date.now();
    this.say("Nothing was sent. Scroll to “Answer these” to see what it sends.", ROLE.attention);
    return false;
  }

  /** On to the next part, or review all parts before sending a multi-part question. */
  private answerPart(session: SessionView, part: PartAnswer, entry: [string, Composer] | null): void {
    const walk = this.walked(session);
    const id = questionId(session);
    if (this.answered.has(id)) {
      if (entry) this.bringBack(entry);
      this.say("An answer to this question is already on its way. Nothing was sent; your text is still here.", ROLE.attention);
      return;
    }
    const given = [...walk.given, part];
    this.option = null;
    this.scroll = 0;
    if (given.length < session.question!.parts.length) {
      walk.given = given;
      walk.marks = [];
      walk.reviewing = false;
      if (entry) this.drafts.composers.delete(entry[0]);
      if (!this.drafts.field.empty()) this.changedMeaning(this.meaning());
      return;
    }
    if (session.question!.parts.length > 1) {
      walk.given = given;
      walk.marks = [];
      walk.reviewing = true;
      if (entry) this.drafts.composers.delete(entry[0]);
      return;
    }
    this.answerQuestion(session, given, entry);
  }

  /** The one place a whole answer is sent from. */
  private answerQuestion(session: SessionView, answers: PartAnswer[], entry: [string, Composer] | null): void {
    const id = questionId(session);
    if (this.answered.has(id)) {
      if (entry) this.bringBack(entry);
      this.say("An answer to this question is already on its way. Nothing was sent; your text is still here.", ROLE.attention);
      return;
    }
    const { toolCallId, parts, full, options, remoteKind, digest, allowedOptions } = session.question!;
    if (full && session.capabilities.answerFull) {
      const said = answers.map((answer, i) => answer.text ?? answer.options!.map((n) => parts[i]!.options[n]!.label).join(", ")).join("; ");
      this.deliver(session, { kind: "answer_questions", toolCallId: toolCallId!, answers }, entry, id, oneLine(said));
      return;
    }
    const [only, ...more] = answers;
    const option = only!.options?.length === 1 ? only!.options[0]! : undefined;
    if (more.length || (only!.text === undefined && option === undefined)) {
      if (entry) this.bringBack(entry);
      this.say("Only its own tab can take this answer.", ROLE.attention);
      return;
    }
    if (remoteKind === "tool_permission" && (only!.text !== undefined || !digest || option === undefined || !allowedOptions?.includes(option))) {
      if (entry) this.bringBack(entry);
      this.say("Only its own tab can take this answer.", ROLE.attention);
      return;
    }
    const answer = only!.text ?? options[option!]!.label;
    this.deliver(
      session,
      {
        kind: "answer_question",
        toolCallId: session.question!.toolCallId!,
        ...(only!.text === undefined ? { option: option! } : { text: only!.text }),
        ...(digest !== undefined ? { digest } : {}),
      },
      entry,
      id,
      oneLine(answer),
    );
  }

  private deliver(session: SessionView, request: ActionRequest, entry: [string, Composer] | null, answers?: string, answer?: string): void {
    if (answers) this.answered.add(answers);
    const walk = answers ? this.walked(session) : null;
    const to = sessionKey(session);
    const name = this.label(session);
    const what = `${request.kind === "send_prompt" ? "Message" : "Answer"} to ${name}`;
    this.dispatch(session, request, what, (outcome) => {
      if (entry) entry[1].sending = false;
      if (!delivered(outcome)) {
        if (answers) this.answered.delete(answers);
        // It may have run: it is offered only as that, and never put back by itself.
        const maybe = outcome.status === "timeout" && !outcome.retracted;
        if (maybe && walk) walk.unsure = true;
        let drifted = false;
        const changed = outcome.status === "rejected" && outcome.code === "question_changed";
        const current = this.find(to);
        const screenOpen = request.kind === "send_prompt" && outcome.status === "rejected" && outcome.code === "question_open" && (!current || !needsYou(current));
        const screenMsg = screenOpen ? `Not sent: “${name}” has something open in its own chat: a question, a menu or another screen. Close or answer it there and send again.` : null;
        const openScreen = screenOpen && current && this.o.herdr && current.herdr?.paneId
          ? { label: "Open session", id: `open-screen:${to}`, run: () => this.openSession(current) }
          : undefined;
        // GPUI's sentence for an agent that didn't take a command or an image, without the publisher's code.
        const why = screenMsg ?? (request.kind === "send_prompt" && outcome.status === "rejected" && (request.images || outcome.code === "terminal_command" || outcome.code === "not_sent")
          ? `Its agent didn't take your message, which is still here. ${oneLine(outcome.message)}` : null);
        if (entry) { entry[1].maybe = maybe; entry[1].failed = why ?? this.outcome(outcome); drifted = this.bringBack(entry); }
        if (maybe) return { text: `${what}: no answer in time; it may have arrived`, tone: ROLE.attention };
        if (drifted && this.status) return { text: this.status.text, tone: this.status.tone, action: this.status.action };
        if (screenMsg) return { text: screenMsg, tone: ROLE.attention, ...(openScreen ? { action: openScreen } : {}) };
        if (why) return { text: why, tone: ROLE.failure };
        // Without "Answer to …" before it, so that it is not cut short.
        if (changed) return { text: this.outcome(outcome), tone: ROLE.attention };
        return undefined;
      }
      if (entry) this.drafts.composers.delete(entry[0]);
      if (answers && this.drafts.to?.key === to) this.follow = { of: to, ran: false };
      const sent = outcome.status === "accepted" && !outcome.data?.queued ? `Sent to “${name}”${answer ? `: ${answer}` : ""}` : `${what}: ${this.outcome(outcome)}`;
      const still = request.kind === "send_prompt" && needsYou(this.find(to) ?? session) ? " Its question still waits for your answer." : "";
      const answerIt = () => { this.choose(this.recipient(this.find(to) ?? session), true); this.takeQuestion(this.find(to)); this.focus = "field"; this.status = null; };
      return {
        text: `${sent}${still}`,
        ...(still ? { action: { label: "Answer", id: "answer-waiting", run: answerIt } } : {}),
        brief: !still && sent.startsWith("Sent to "),
        // Only while nothing else was done since: whoever has moved on is left where they are.
        after: answers && !this.disposed && this.drafts.to?.key === to && this.drafts.field.empty() ? () => this.goToNext(to) : undefined,
      };
    }, answer);
  }

  private dispatch(session: SessionView, request: ActionRequest, what: string, settled: (outcome: ActionOutcome) => { after?: () => void; text?: string; tone?: Tone; action?: Status["action"]; brief?: boolean } | void, answer?: string): void {
    this.say(`${what}: sending…`, ROLE.secondary);
    const to = sessionKey(session);
    const stamp = feedStamp(session);
    void this.o.send({ id: session.id, machine: session.machine, agentDir: session.agentDir, hubDir: session.hubDir, ...(session.answersDir ? { answersDir: session.answersDir } : {}), ...(request.kind === "send_prompt" && request.images ? { capabilities: session.capabilities } : {}) }, request, { signal: this.closing.signal }).then((outcome) => {
      const then = settled(outcome) ?? {};
      const words = request.kind === "send_prompt" ? withoutBlock(request.text) : request.kind === "answer_question" ? request.text : request.kind === "answer_questions" ? answer : undefined;
      // What the user wrote reached the session: its light leaves the message box.
      if (words && delivered(outcome) && !this.disposed) {
        this.written.set(to, stamp);
        this.tell({ from: "field", to: { session: to }, kind: "message", who: "From you", text: oneLine(words) });
      }
      const profile = request.kind === "apply_profile" && outcome.status === "accepted"
        ? profileOutcome(outcome.data ?? {}, oneLine(request.name), this.find(to)?.model.id ?? null) : null;
      const text = then.text ?? profile?.words ?? `${what}: ${this.outcome(outcome)}`;
      then.after?.();
      // Said last: going on to another session must not take the outcome off the screen.
      const tone = then.tone ?? profile?.tone ?? (outcome.status === "accepted" ? ROLE.done : delivered(outcome) ? ROLE.secondary : outcome.status === "timeout" ? ROLE.attention : ROLE.failure);
      // The rest of what a profile's change said, on demand.
      const action = then.action ?? (profile?.full ? { label: "Show all of it", id: "profile-notes", run: () => this.say(`${text}. ${profile.full}`, tone) } : undefined);
      this.say(text, tone, action, then.brief && !action);
      this.changed();
    });
  }

  /** Closing stops the waiting, so a timeout then says nothing about the session. */
  private outcome(outcome: ActionOutcome): string {
    return this.disposed && outcome.status === "timeout" && !outcome.retracted ? "closed before an answer; it may still run" : outcomeWords(outcome);
  }

  /** The next session waiting, with nothing chosen in it: a late Enter must not answer it. */
  private goToNext(answered: string): void {
    this.refresh();
    const next = nextWaiting(this.sessions, answered, this.later);
    if (!next) return;
    this.chooseKey(sessionKey(next), false);
    if (next.question) { this.askedAt = Date.now(); this.replaces(next); }
  }

  private replaces(session: SessionView): void {
    if (session.question?.remoteKind === "tool_permission") this.replacing = { of: this.walkId(session), at: null };
  }

  // ---- A new session, and opening one ----

  private startRemoteSession(machine: string, text: string): void {
    const online = this.data.machines?.some((m) => m.name === machine && m.status === "online") ?? false;
    if (!online) {
      this.say(`${machine} is not connected right now. Your message is still here.`, ROLE.attention);
      return;
    }
    if (this.drafts.field.files.length > 0) {
      this.say("Attached files cannot be sent to another machine yet. Remove them to start the session. Your message is still here.", ROLE.attention);
      return;
    }
    if (this.drafts.field.images.length > 0) {
      this.say("Images cannot be sent when starting a session on another machine yet. Remove them to start the session. Your message is still here.", ROLE.attention);
      return;
    }
    const start = this.o.startRemoteSession;
    if (!start) {
      this.say(`Starting a session on ${machine} is not available right now. Your message is still here.`, ROLE.attention);
      return;
    }
    const folder = this.targetFolder();
    const name = this.folderName(folder);
    const entry = this.take(text, { machine });
    this.say(`Starting a session on ${machine} in ${name} for your message…`, ROLE.secondary);
    void start(machine, folder, text, { requestId: randomUUID(), signal: this.closing.signal }).then((started) => {
      if (this.disposed) return;
      entry[1].sending = false;
      if (started.ok) {
        if (started.paneId) {
          Object.assign(entry[1], { pane: started.paneId, tab: started.tabId, machine });
          proven(this.drafts, this.published, this.o.machine, this.o.sessionFile);
          this.say(`Sent to a new session on ${machine} in ${name}`, ROLE.done);
        } else {
          Object.assign(entry[1], { maybe: true, failed: STARTED_UNKNOWN });
          this.say(`${machine} didn't say which pane started; it may have started. Your message is kept below; look there before you send it again.`, ROLE.attention);
        }
      } else if (started.unknown) {
        Object.assign(entry[1], { maybe: true, failed: STARTED_UNKNOWN });
        this.say(`${machine} didn't say whether the session started; it may have started. Your message is kept below; look there before you send it again.`, ROLE.attention);
      } else {
        this.giveBack(entry, `A session couldn't start on ${machine} in ${name}. Your message is still here. ${oneLine(started.message)}`);
      }
      this.changed();
    });
  }

  private startSession(text: string): void {
    const dest = this.destination();
    if (dest.machine) {
      this.startRemoteSession(dest.machine, text);
      return;
    }
    const { herdr } = this.o;
    if (!herdr) { this.say("This Pi doesn't run inside Herdr, so it can't start a session from here. Your message is still here.", ROLE.attention); return; }
    // The model is known only once the session is up, so images wait for it and the launch carries no message.
    const { images } = this.drafts.field;
    const total = images.length ? totalRefusal(images) : null;
    if (total) { this.say(total.words, ROLE.attention); return; }
    const { files } = this.drafts.field;
    if (this.boxOutdated()) return;
    const folder = this.targetFolder();
    const name = this.folderName(folder);
    const later = images.length > 0;
    const entry = this.take(text, later ? { unsent: { until: 0 } } : {});
    this.say(later ? `Starting a session in ${name}. Your message and images are not sent yet: they go once it is up, while cc stays open.`
      : `Starting a session in ${name} for your message…`, ROLE.secondary);
    void herdr.start(folder, later ? null : withFiles(text, files, folder)).then((started) => {
      // cc closed meanwhile: the draft is already held.
      if (later && !entry[1].unsent) return;
      entry[1].sending = false;
      if (started.ok) {
        // Kept until there is proof the session has it; without a pane nothing can be told.
        const show = () => { void herdr.show(started.tabId).then((shown) => { if (this.disposed) return; if (shown) this.o.close(); else { this.say("Herdr couldn't bring it to the front.", ROLE.failure); this.changed(); } }); };
        if (started.paneId) {
          Object.assign(entry[1], { pane: started.paneId, tab: started.tabId });
          if (later) entry[1].unsent = { until: Date.now() + PUBLISH_MS };
          else {
            proven(this.drafts, this.published, this.o.machine, this.o.sessionFile);
            this.say(`Sent to a new session in ${name}`, ROLE.done, { label: "Open session", id: "open-new", run: show });
          }
        } else if (later) {
          this.giveBack(entry, "It started, but Herdr didn't say which pane, so your message and images were not sent. They are still here.");
        } else {
          Object.assign(entry[1], { maybe: true, failed: STARTED_UNKNOWN });
          this.say(STARTED_UNKNOWN, ROLE.attention, { label: "Open tab", id: "open-new", run: show });
        }
      } else if (later) {
        this.giveBack(entry, started.unknown ? "Herdr didn't say whether the session started. Your message and images were not sent and are still here."
          : `A session couldn't start in ${name}. Your message is still here. ${oneLine(started.why)}`);
      } else {
        entry[1].maybe = started.unknown;
        this.bringBack(entry);
        this.say(started.unknown ? "Herdr didn't say whether the session started. Look there before you send it again: your message is still here."
          : `A session couldn't start in ${name}. Your message is still here. ${oneLine(started.why)}`, ROLE.attention);
      }
      this.changed();
      keepDrafts(this.drafts, this.o.machine, true);
    });
  }

  private giveBack(entry: [string, Composer], why: string): void {
    delete entry[1].unsent;
    delete entry[1].pane;
    const hadText = !this.drafts.field.empty();
    const shown = hadText ? why.replace("Your message is still here.", "Your message is kept below.") : why;
    entry[1].failed = shown;
    this.bringBack(entry);
    this.say(shown, ROLE.attention);
  }

  /**
   * Sends what waits for a new session, once: to the one published session whose process Herdr sees in the pane
   * the press started. Never one picked by name, folder or age.
   */
  private async sendUnsent(): Promise<void> {
    const { herdr } = this.o;
    if (this.matching || !herdr) return;
    this.matching = true;
    let changed = false;
    for (const entry of [...this.drafts.composers]) {
      const [id, c] = entry;
      const pane = c.pane;
      if (!c.unsent || pane === undefined) continue;
      const mine = () => !this.disposed && this.drafts.composers.get(id) === c && c.unsent !== undefined;
      const inPane = () => this.published.filter((s) => s.machine === this.o.machine && s.herdr?.paneId === pane && (!c.sessionId || s.id === c.sessionId));
      const proved = new Set<string>();
      for (const s of inPane()) if (await herdr.inspect({ paneId: pane, pid: s.pid, machine: null }) === "session") proved.add(s.id);
      if (!mine()) continue;
      const session = proved.size === 1 ? inPane().find((s) => proved.has(s.id)) : undefined;
      if (session) c.sessionId = session.id;
      if (session?.capabilities.sendMessage) { this.sendFirst(entry, session); changed = true; continue; }
      const gone = !session && await herdr.pane(pane) === "gone";
      if (!mine() || (!gone && Date.now() < c.unsent!.until)) continue;
      const dest = destinationOf(c);
      const where = dest ? `The new session ${formatDestination(dest)}` : "The new session in this folder";
      this.giveBack(entry, gone ? `${where} ended before your message was sent. It is still here.`
        : session ? `${where} can't receive messages from here. Your message and images were not sent and are still here.`
        : `${where} didn't show up in ${PUBLISH_MS / 1000} seconds. Your message and images were not sent and are still here.`);
      changed = true;
    }
    this.matching = false;
    if (changed && !this.disposed) { this.changed(); this.o.requestRender(); }
  }

  /** The first message of a session that is up: from here on it is a message to it like any other. */
  private sendFirst(entry: [string, Composer], session: SessionView): void {
    const [, c] = entry;
    delete c.unsent;
    delete c.pane;
    delete c.tab;
    Object.assign(c, { kind: "message", name: shortName(session), sessionId: session.id, bound: { to: sessionKey(session), as: "message" } });
    const text = c.input.getValue();
    const images = c.images ?? [];
    const stale = this.outdated(c.files ?? []);
    if (stale) c.files = stale.files;
    const why = !session.capabilities.sendImages ? `“${shortName(session)}” can't take images, so nothing was sent. Your message is still here.`
      : stale?.words ?? this.sendHere(session, withFiles(text, c.files ?? [], session.project.cwd), images, () => {
        c.sending = true;
        keepDrafts(this.drafts, this.o.machine, true);
        return entry;
      });
    if (why) this.giveBack(entry, why);
  }

  private openSession(session = this.chosen()): void {
    if (!session) { this.status?.action?.run(); return; }
    if (sessionKey(session) === this.current) { this.o.close(); return; }
    if (this.opening) return;
    const local = session.machine === this.o.machine;
    const machine = oneLine(session.machine ?? "");
    const where = `${local ? "" : `on ${machine}, `}in ${oneLine(session.project.cwd)}`;
    const pane = session.herdr?.paneId;
    const { herdr } = this.o;
    if (!herdr) { this.say(`It is open ${where}. This Pi doesn't run inside Herdr, so it can't bring it to the front.`, ROLE.attention); return; }
    if (!pane) { this.say(`It is open ${where}. It doesn't say which Herdr pane.`, ROLE.attention); return; }
    this.opening = true;
    void herdr.focus({ paneId: pane, pid: session.pid, machine: local ? null : session.machine }).then((result) => {
      this.opening = false;
      if (this.disposed) return;
      if (result === "focused" && local) { this.o.close(); return; }
      this.say(result === "focused" ? `It is in front in Herdr on ${machine}. Switch to that machine in Herdr to see it.`
        : result === "no-machine" ? `It is open ${where}, in Herdr pane ${pane}. No saved Herdr machine is called ${machine}: open Herdr on ${machine} and go to that pane.`
          : result === "not-that-session" ? `It is open ${where}. Herdr pane ${pane} here could not be made sure to be this session's, so nothing was focused.`
            : `It is open ${where}, in Herdr pane ${pane}. Herdr couldn't bring it to the front.`, ROLE.attention);
      this.changed();
    });
  }

  private closable(session: SessionView): boolean {
    return Boolean(this.o.herdr && session.herdr?.paneId && session.pid !== null && !session.unreachable && sessionKey(session) !== this.current);
  }

  private askClose(session: SessionView): void {
    if (this.inspecting || !this.closable(session)) return;
    const local = session.machine === this.o.machine;
    const target = { paneId: session.herdr!.paneId, pid: session.pid, machine: local ? null : session.machine };
    const key = sessionKey(session);
    const written = this.drafts.field.getValue();
    this.inspecting = true;
    void this.o.herdr!.inspect(target).then((kind) => {
      this.inspecting = false;
      // Whoever has gone on to something else is not asked, and nothing closes under them.
      if (this.disposed || this.drafts.to?.key !== key || this.drafts.field.getValue() !== written || this.confirmation || this.picker || this.target) return;
      if (kind !== "session" && kind !== "shell") this.say(closeWords(kind, shortName(session), oneLine(session.machine ?? "")), ROLE.attention);
      else {
        this.refresh();
        const now = this.find(key);
        if (!now) this.say(`“${shortName(session)}” had already ended. Nothing was closed.`, ROLE.attention);
        else {
          const cuts = cutsOf(now, this.drafts, this.o.machine);
          if (cuts.length || kind === "shell") this.confirmation = this.closeQuestion(now, cuts, kind === "shell");
          else this.startClose(now, cuts);
        }
      }
      this.changed();
    });
  }

  private closeQuestion(session: SessionView, cuts: Cut[], shell: boolean): Confirmation {
    const says = [...cuts.map((cut) => CUT_WORDS[cut]), ...(shell ? ["Its terminal, and whatever runs there, closes too."] : [])];
    return { ask: `Close “${this.label(session)}”? ${[...says, "The conversation is kept."].join(" ")}`, key: sessionKey(session), name: shortName(session), close: { cuts } };
  }

  private startClose(session: SessionView, cuts: Cut[]): void {
    const key = sessionKey(session);
    const name = shortName(session);
    const machine = session.machine ?? this.o.machine;
    const local = machine === this.o.machine;
    // What is written for it stays written for it, set aside.
    const text = this.drafts.field.getValue();
    if (text !== "" && this.drafts.to?.key === key) {
      this.keep(text, this.drafts.to, { sending: false, returned: true, bound: this.drafts.bound ?? this.binding(), images: this.drafts.field.images });
      this.drafts.field.setText("");
      this.drafts.bound = null;
    }
    if (this.drafts.to?.key === key) this.choose(null);
    this.launches.close({ key, id: session.id, name, away: local ? "" : oneLine(machine), cwd: session.project.cwd, file: local ? this.fileOf(session) : null }, {
      target: { paneId: session.herdr!.paneId, pid: session.pid, machine: local ? null : machine },
      cuts,
      was: session,
      herdr: this.o.herdr!,
      drafts: this.drafts,
      machine: this.o.machine,
      now: () => {
        // With the overlay gone only this machine can still be read.
        if (this.disposed) return local ? this.o.peek?.().find((s) => s.id === session.id) ?? (this.o.peek ? null : undefined) : undefined;
        this.refresh();
        return this.listed(machine) ? this.published.find((s) => sessionKey(s) === key) ?? null : undefined;
      },
    });
    this.rearrange();
  }

  private fileOf(session: SessionView): string | null {
    const key = sessionKey(session);
    let file = this.files.get(key);
    if (file === undefined) this.files.set(key, (file = this.o.sessionFile?.(session.id, session.project.cwd) ?? null));
    return file;
  }

  private undoClose(key?: string): boolean {
    const undone = this.launches.undo(key);
    if (undone === null) return false;
    this.rearrange();
    this.chooseKey(undone);
    return true;
  }

  private load(key: string): void {
    const { herdr } = this.o;
    const session = this.last && sessionKey(this.last) === key ? this.last : undefined;
    const entry = this.launches.all.get(key) ?? (session && { key, id: session.id, name: shortName(session), cwd: session.project.cwd, file: this.fileOf(session) });
    if (!herdr || !entry) return;
    this.refresh();
    if (this.published.some((s) => s.id === entry.id)) { this.say("That session is already running", ROLE.attention); return; }
    this.launches.load(entry, herdr, this.published);
  }

  /** What the panel of a session that is gone offers: to start it again from its file, or why not. */
  private again(session: SessionView): { again?: { id: string; label: string }; note?: string } {
    const none = {};
    const launch = this.launches.all.get(sessionKey(session));
    if (launch?.state === "loading") return { ...none, note: "Loading session…" };
    if (launch?.state === "unknown") return { ...none, ...(launch.why ? { note: launch.why } : {}) };
    if (session.machine !== this.o.machine) return { ...none, note: `It ran on ${oneLine(session.machine ?? "")}: start it again from there.` };
    if (!this.o.herdr || this.published.some((s) => s.id === session.id) || !this.fileOf(session)) return none;
    const label = launch?.state === "failed" ? "Try again" : launch?.state === "closed" ? "Load session" : "Restart";
    return { again: { id: "load", label }, ...(launch?.why ? { note: launch.why } : {}) };
  }

  // ---- Profiles ----

  private openProfiles(session: SessionView | undefined): void {
    if (!session) { this.say("Select a session first", ROLE.secondary); return; }
    const { profiles } = session;
    if (!profiles?.items.length) { this.say(`${shortName(session)} publishes no profiles`, ROLE.secondary); return; }
    if (!session.capabilities.applyProfile) {
      this.say(`The profile of ${shortName(session)}${profiles.active ? ` is ${oneLine(profiles.active)}; it` : ""} cannot be changed from here`, ROLE.failure);
      return;
    }
    this.status = null;
    this.picker = { key: sessionKey(session), row: Math.max(0, profiles.items.findIndex((item) => item.name === profiles.active)) };
  }

  private pickKey(picker: { key: string; row: number }, key: string, is: Is): void {
    const session = this.find(picker.key);
    const items = session?.profiles?.items ?? [];
    if (is("tui.select.cancel") || key === "q" || !session || items.length === 0) { this.picker = null; return; }
    const row = Math.min(picker.row, items.length - 1);
    if (is("tui.select.up")) picker.row = Math.max(0, row - 1);
    else if (is("tui.select.down")) picker.row = Math.min(items.length - 1, row + 1);
    else if (is("tui.select.confirm") && this.drawn.picked === `${picker.key}\n${items[row]!.name}`) {
      const { name } = items[row]!;
      this.useProfile(session, name);
    }
  }

  /** The one chosen is the one used, as in GPUI; gentle-pi may still ask to confirm it. */
  private useProfile(session: SessionView, name: string): void {
    this.picker = null;
    this.applyProfile({ ask: "", key: sessionKey(session), name: shortName(session), profile: { name } }, session);
  }

  /** The picker's rows, the chosen one always among them. */
  private pickerLines(picker: { key: string; row: number }, cols: number, hits: Hit[], top: number): string[] {
    const { theme } = this.o;
    const session = this.find(picker.key);
    const items = session?.profiles?.items ?? [];
    if (!session || items.length === 0) return [theme.fg(ROLE.attention, "Its profiles are gone")];
    const size = Math.min(items.length, Math.max(1, Math.floor(this.o.rows() / 3)));
    const row = Math.min(picker.row, items.length - 1);
    const first = Math.max(0, Math.min(row - Math.floor(size / 2), items.length - size));
    const long = Math.min(Math.max(...items.map((item) => visibleWidth(oneLine(item.name)))), Math.floor(cols / 2));
    const rows = items.slice(first, first + size).map((item, i) => {
      const at = first + i;
      const current = item.name === session.profiles?.active ? "  (current)" : "";
      hits.push({ x: 0, y: top + 1 + i, width: cols, id: `profile:${at}`, commit: true, of: item.name, run: () => this.useProfile(session, item.name) });
      const about = fit(oneLine(item.about), Math.max(1, cols - long - 4 - current.length)).trimEnd();
      const text = `${fit(oneLine(item.name), long)}  ${theme.fg(ROLE.secondary, about)}${theme.fg(ROLE.secondary, current)}`;
      return at === row ? `${theme.fg(ROLE.chosen, "› ")}${theme.bold(text)}` : `  ${text}`;
    });
    const more = session.profiles?.truncated ? ", more are saved" : "";
    return [`${theme.fg(ROLE.hint, "Profile of")} ${theme.bold(shortName(session))}${theme.fg(ROLE.hint, more)}`, ...rows];
  }

  private applyProfile(c: Confirmation, session: SessionView): void {
    const { name, token } = c.profile!;
    if (!session.capabilities.applyProfile || !session.profiles?.items.some((item) => item.name === name)) { this.say("That profile can no longer be applied from here. Nothing was sent", ROLE.failure); return; }
    const id = `${c.key}:profile`;
    if (this.stopping.has(id)) { this.say("A profile change is already on its way", ROLE.secondary); return; }
    this.stopping.add(id);
    this.dispatch(session, { kind: "apply_profile", name, ...(token ? { confirmation: token } : {}) }, `Profile ${oneLine(name)} for ${c.name}`, (outcome) => {
      this.stopping.delete(id);
      const data = (outcome.status === "accepted" && outcome.data) || {};
      const asked = data.status === "confirmation_required" ? (data.confirmation as { title?: unknown; message?: unknown; token?: unknown } | undefined) : undefined;
      const next = typeof asked?.token === "string" ? asked.token : null;
      if (!asked || next === null) return;
      // Never over what the user is doing: a key meant for that must not land on a question.
      return { after: () => {
        if (this.disposed || !this.drafts.field.empty() || this.finder || this.picker || this.target || this.confirmation) return;
        const why = [asked.title, asked.message].map((part) => oneLine(String(part ?? ""))).filter(Boolean).join(": ");
        this.confirmation = { ask: `${why} Use profile ${oneLine(name)} in ${c.name}?`, key: c.key, name: c.name, profile: { name, token: next } };
      } };
    });
  }

  private confirmKey(c: Confirmation, key: string, is: Is): void {
    if (key === "n" || is("tui.select.cancel")) { this.confirmation = null; return; }
    // Only a question that has been on screen is answered with a yes.
    if (key !== "y" || this.drawn.stop !== c || !this.settled()) return;
    this.confirmation = null;
    this.refresh();
    const session = this.find(c.key);
    if (!session) { this.say(`${c.name} has ended. Nothing was sent`, ROLE.failure); return; }
    if (session.unreachable) { this.say(`${awayOf(session)}. Nothing was sent`, ROLE.failure); return; }
    if (c.profile) { this.applyProfile(c, session); return; }
    if (c.close) {
      const cuts = cutsOf(session, this.drafts, this.o.machine);
      // Something new it would cut short is asked about before it is.
      if (cuts.some((cut) => !c.close!.cuts.includes(cut))) this.confirmation = this.closeQuestion(session, cuts, c.ask.includes("Its terminal"));
      else if (this.closable(session)) this.startClose(session, c.close.cuts);
      return;
    }

  }

  // ---- Drawing ----

  private tooSmall(): boolean { return this.cols < MIN_COLS || this.o.rows() < MIN_ROWS; }

  /** Who the box says the text is for, as far as a press depends on it. */
  private who(): string {
    const { to } = this.drafts;
    const session = this.chosen();
    const walk = session?.question ? this.walked(session) : null;
    return JSON.stringify([to?.key ?? null, to?.agent?.id ?? null, this.meaning(), walk?.of ?? null, walk?.given.length ?? 0, walk?.marks ?? []]);
  }

  private pickedNow(): string | null {
    const items = this.picker ? this.find(this.picker.key)?.profiles?.items : undefined;
    const item = items?.[Math.min(this.picker!.row, items.length - 1)];
    return item ? `${this.picker!.key}\n${item.name}` : null;
  }

  render(cols: number): string[] {
    const rows = this.o.rows();
    if (this.cache?.cols === cols && this.cache.rows === rows) return this.cache.lines;
    this.cols = cols;
    this.moving = { pulse: false, notes: false, lights: [] };
    this.arrivalEnd = undefined;
    const small = this.tooSmall();
    const seen: Seen = { options: new Set(), shown: new Set(), asked: false, review: false, whole: null, sends: null, stop: null };
    const lines = small ? wrap(`The Command Center needs at least ${MIN_COLS}x${MIN_ROWS}; this terminal is ${cols}x${rows}`, cols).concat(this.drafts.voice ? wrap(`Microphone of ${oneLine(this.o.machine)} · ${DICTATING[this.drafts.voice.phase]}`, cols) : []) : this.screen(cols, rows, seen);
    if (small) this.hits = [];
    // What asked for more reading is taken back by the frame that completes it.
    const unread = this.status?.unread;
    if (unread && (unread === "question" ? seen.asked : seen.whole !== null)) { this.status = null; return this.render(cols); }
    this.drawn = small ? NOTHING_DRAWN
      : { who: this.who(), text: this.drafts.field.getValue(), images: this.drafts.field.images, files: this.drafts.field.files, question: this.question(), option: this.option?.index ?? null, ...seen, picked: this.pickedNow() };
    const asks = small ? undefined : this.chosen();
    if (asks?.question) {
      this.askedOf = sessionKey(asks);
      if (this.replacing && this.replacing.at === null && this.replacing.of === this.walkId(asks)) this.replacing.at = Date.now();
    }
    const ready = this.drawn.stop ?? this.drawn.whole;
    if (ready !== this.ready.of) this.ready = { of: ready, at: Date.now() };
    this.schedule();
    const filled = Array.from({ length: rows }, (_, i) => fit(lines[i] ?? "", cols));
    this.markTab(filled, cols);
    this.cache = { cols, rows, lines: filled };
    return filled;
  }

  /** The control Tab is on, in reverse video; it is let go when a press would now act on something else. */
  private markTab(lines: string[], cols: number): void {
    const tab = this.tab;
    if (!tab) return;
    for (const { x, y, width, of } of this.hits.filter((hit) => hit.tab && hit.id === tab.id)) {
      tab.of ??= of;
      if (tab.of !== of) { this.tab = null; return; }
      const line = lines[y]!;
      lines[y] = `${sliceByColumn(line, 0, x)}\x1b[7m${stripTerminalSequences(sliceByColumn(line, x, width))}\x1b[27m${sliceByColumn(line, x + width, cols)}`;
    }
  }

  private screen(cols: number, rows: number, seen: Seen): string[] {
    const { theme } = this.o;
    this.hits = [];
    this.mapArea = null;
    // mod.rs `bare` / welcome.rs: no target chosen, and at most the unused session cc runs in.
    const bare = isWelcomeBare(this.sessions, this.drafts.to, this.o.currentSessionId, this.o.machine, this.waitingForMachines());
    const wide = bare ? Math.min(cols, TALK_MOST) : cols;
    const indent = Math.floor((cols - wide) / 2);
    const heading = bare ? [theme.bold(fit(WELCOME_QUESTION, wide).trimEnd())] : [];
    const box = this.box(wide, rows, bare);
    if (heading.length) this.hits = this.hits.map((hit) => ({ ...hit, y: hit.y + heading.length }));
    let head = [...heading, ...box, ...this.line(wide, heading.length + box.length)];
    const menuOpen = Boolean(this.confirmation || this.picker || this.target || this.finder);
    if (bare && !menuOpen) {
      const ideas = renderWelcomeIdeas({
        cols: wide,
        top: head.length,
        framed: rows >= FRAMED_FROM,
        edge: (line) => theme.fg(ROLE.edge, line),
        hint: (line) => theme.fg(ROLE.hint, line),
        onPick: (idea) => {
          const next = takeWelcomeIdea(idea, this.drafts.field.getValue());
          if (next !== this.drafts.field.getValue()) this.drafts.field.setText(next, this.drafts.field.images, this.drafts.field.files);
          if (!this.tab) this.focus = "field";
        },
      });
      if (head.length + ideas.lines.length <= rows) {
        head = [...head, ...ideas.lines];
        this.hits.push(...ideas.hits);
        this.stops = ideas.hits.map((h) => h.id);
      }
    } else if (bare) {
      this.stops = [];
    }
    if (!this.target) this.shownTargets = null;
    this.boxHeight = heading.length + box.length;
    // Gathered apart: their place is known once the body's height is.
    const under: Hit[] = [];
    // Any confirmation takes the foot alone, so it can be shown whole.
    const kept: Hit[] = [];
    const notes = this.confirmation ? [] : this.notes(cols, kept);
    // The last message goes under the map, where it leaves the body room to read; a list or a confirmation has the foot.
    const latest = this.confirmation || this.picker || this.target ? null : this.latest(cols);
    const showing = latest !== null && rows - head.length - notes.length - 3 >= LATEST_ROOM;
    if (showing) under.push({ x: 0, y: 0, width: latest.width, id: "latest", run: latest.run });
    under.push(...kept.map((hit) => ({ ...hit, y: hit.y + (showing ? 1 : 0) })));
    const hasControls = Boolean(this.confirmation || this.picker || this.target || this.finder);
    const rule = hasControls || notes.length ? [theme.fg(ROLE.edge, "─".repeat(cols))] : [];
    const above = [...(showing ? [latest.text] : []), ...notes, ...rule];
    const room = Math.max(0, rows - head.length - above.length);
    const foot = [...above, ...(hasControls ? this.controls(cols, under, above.length, room) : [])];
    this.bodyHeight = Math.max(1, rows - head.length - foot.length);
    let body = bare ? Array<string>(this.bodyHeight).fill("") : this.body(cols, this.bodyHeight, head.length, seen);
    if (bare) {
      const above = Math.floor(body.length / 2);
      this.hits = this.hits.map((hit) => ({ ...hit, x: hit.x + indent, y: hit.y + above, run: (x: number) => hit.run(x - indent) }));
      head = [...Array<string>(above).fill(""), ...head.map((line) => `${" ".repeat(indent)}${line}`)];
      body = body.slice(above);
      this.boxHeight += above;
      this.bodyHeight = body.length;
    }
    // A stop asks first: until it is answered, only its own two buttons take a click.
    if (this.confirmation || this.picker || this.target) this.hits = [];
    const fits = head.length + this.bodyHeight + foot.length <= rows;
    seen.stop = this.confirmation && fits && !this.tooLong(cols) ? this.confirmation : null;
    for (const hit of under) {
      const y = hit.y + head.length + this.bodyHeight;
      if (y < rows) this.hits.push({ ...hit, y });
    }
    return [...head, ...body, ...foot];
  }

  /** Nothing to have a panel of: no session (or only the unused own session), and nobody chosen. */
  private waitingForMachines(): boolean {
    const connecting = this.data.machines?.some((m) => !m.local && m.status === "connecting") ?? false;
    return connecting && Date.now() - this.opened < WELCOME_CONNECT_WAIT_MS;
  }

  private noPanel(): boolean { return isWelcomeBare(this.sessions, this.drafts.to, this.o.currentSessionId, this.o.machine, this.waitingForMachines()) && this.view === "map"; }

  /** Why a machine of another version shows nothing. */
  private versionLines(cols: number): string[] {
    return machineNotes(this.data.machines ?? []).flatMap((note) => wrap(note, cols).slice(0, 2)).map((line) => this.o.theme.fg(ROLE.attention, line));
  }

  /** The sessions started from the box, once they say who they are, with what they ended on. */
  private pendingLines(cols: number, top: number): string[] {
    const { theme } = this.o;
    const rows: Array<{ text: string; action?: string; id?: string; commit?: boolean; run?: () => void }> = [];
    for (const [id, c] of [...this.drafts.composers].filter(([, c]) => (waiting(c) && !c.sending) || (c.kind === "new" && c.sending && !c.unsent)).slice(-LAUNCHED_MOST)) {
      const session = sessionAt(c, this.sessions, this.o.machine);
      const idle = session && session.state === "idle" && session.question === null && !session.inferred && !session.unreachable;
      const said = `“${oneLine(c.input.getValue())}”`;
      const dest = destinationOf(c);
      const remote = dest?.machine ?? null;
      const where = dest ? formatDestination(dest) : "in this folder";
      const text = c.unsent ? `Starting a session ${where}; not sent yet, keep cc open: ${said}`
        : idle ? `Waiting for “${titleOf(session, this.sessions, 32, this.o.machine)}” to show your message: ${said}`
        : `Starting a session ${where}: ${said}`;
      const tab = c.tab;
      // Opening the session closes cc, which would hold what has not gone yet.
      const run = session && !c.unsent ? () => this.openSession(session) : !remote && tab ? () => void this.o.herdr?.show(tab) : undefined;
      rows.push({ text, ...(run ? { action: "Open it", id: `open:${id}`, run } : {}) });
    }
    const launches = [...this.launches.all.values()];
    const shown = new Set(launches.filter((l) => l.state !== "waiting").slice(-LAUNCHED_MOST));
    for (const launch of launches) {
      const { state, key } = launch;
      const name = `“${launch.name}”`;
      if (state === "waiting") rows.push({ text: `Closed ${name}`, action: "Undo", id: `undo:${key}`, run: () => void this.undoClose(key) });
      else if (!shown.has(launch)) continue;
      else if (state === "closing") rows.push({ text: `Closing ${name}…` });
      else if (state === "loading") rows.push({ text: `Loading session… ${name}` });
      else if (state === "unknown") rows.push({ text: `${name}: ${launch.why}` });
      else {
        const can = this.o.herdr && launch.file !== null;
        const away = launch.away ? `. It ran on ${launch.away}: start it again from there.` : "";
        rows.push({
          text: state === "failed" ? `${name}: ${launch.why}` : `${name} is closed${away}`,
          ...(can ? { action: state === "failed" ? "Try again" : "Load session", id: `load:${key}`, commit: true, run: () => this.load(key) } : {}),
        });
      }
    }
    return rows.map(({ text, action, id, commit, run }, i) => {
      const told = fit(text, cols - (action ? visibleWidth(action) + 2 : 0)).trimEnd();
      if (!action || !run) return theme.fg(ROLE.secondary, told);
      this.hits.push({ x: visibleWidth(told) + 2, y: top + i, width: visibleWidth(action), id: id!, ...(commit ? { commit, of: id } : {}), run });
      return `${theme.fg(ROLE.secondary, told)}  ${theme.bold(action)}`;
    });
  }

  /** The folder a new session starts in, by name. */
  private folderName(path = this.targetFolder()): string {
    const target = realPathOf(path);
    return this.knownPlaces().find((p) => realPathOf(p.path) === target)?.name ?? placeName(path);
  }

  private gone(): string {
    const [machine] = JSON.parse(this.drafts.to!.key) as [string];
    return this.listed(machine) ? "This session closed." : "Its machine is out of reach.";
  }

  /** The message box on top: the text, who it is for, and the button that sends it. */
  private box(cols: number, rows: number, bare = false): string[] {
    const { theme } = this.o;
    const { field, to } = this.drafts;
    const framed = rows >= FRAMED_FROM;
    const width = framed ? cols - 4 : cols;
    const [left, top] = framed ? [2, 1] : [0, 0];
    const focused = this.hasFocus && this.focus === "field" && !this.finder;
    field.focused = focused && !this.attaching && !this.pickingFolder;
    if (this.attaching) this.attaching.focused = focused;
    if (this.pickingFolder) this.pickingFolder.input.focused = focused;
    const session = this.chosen();
    const meaning = this.meaning();
    const rows_ = this.imageRows(width, left, top);
    if (this.attaching) rows_.push(`${PATH_ASK}${this.attaching.render(Math.max(4, width - PATH_ASK.length))[0] ?? ""}`, theme.fg(ROLE.hint, fit("Enter attaches it · Esc cancels", width).trimEnd()));
    if (this.pickingFolder) {
      const picker = this.pickingFolder;
      rows_.push(`${FOLDER_ASK}${picker.input.render(Math.max(4, width - FOLDER_ASK.length))[0] ?? ""}`);
      if (picker.error) rows_.push(theme.fg(ROLE.failure, fit(picker.error, width).trimEnd()));
      for (let i = 0; i < Math.min(picker.matches.length, 4); i++) {
        const match = picker.matches[i]!;
        const y = top + rows_.length;
        this.hits.push({ x: left, y, width, id: `folder-match:${i}`, run: () => {
          picker.input.setValue(match);
          picker.error = null;
          this.updateFolderMatches();
        } });
        const label = fit(match, width - 2).trimEnd();
        rows_.push(i === picker.matchIndex ? `${theme.fg(ROLE.chosen, "› ")}${theme.bold(label)}` : `  ${label}`);
      }
      if (picker.truncated) rows_.push(theme.fg(ROLE.hint, "  more…"));
      rows_.push(theme.fg(ROLE.hint, fit("Enter chooses · Tab completes · Esc cancels", width).trimEnd()));
    }
    const under = top + rows_.length;
    let text: string[];
    if (field.getValue() === "") {
      const dest = this.destination();
      const hint = bare && !to ? WELCOME_PLACEHOLDER
        : !to ? (dest.machine ? `New session on ${oneLine(dest.machine)}, in ${this.folderName()}: write its first message` : `New session in ${this.folderName()}: write its first message`)
          : to.agent ? `Tell “${to.name}” something about this subagent`
            : meaning.startsWith("answer ") ? `Answer “${to.name}” in your own words` : `Write to “${to.name}”`;
      const shown = fit(hint, width - 2).trimEnd();
      text = [`❯ ${focused ? `${CURSOR_MARKER}${renderFakeCursor(shown[0]!)}${theme.fg(ROLE.hint, shown.slice(1))}` : theme.fg(ROLE.hint, shown)}`];
    } else {
      // Six lines, fewer where the screen is short.
      const written = field.render(width - 2, Math.max(1, Math.min(6, Math.floor(rows / 4))), meaning.startsWith("answer "));
      text = written.map((line, i) => `${i ? "  " : "❯ "}${line}`);
      written.forEach((_, row) => { this.hits.push({ x: left + 2, y: under + row, width: width - 2, id: "cursor", run: (x) => { this.focus = "field"; this.finder = null; field.click(x - left - 2, row); } }); });
    }
    if (bare && rows >= 20) text = [...text, "", ""];
    // The whole box takes a click; what is in it lies on this.
    const focus = () => { this.focus = "field"; this.finder = null; };
    const dest = this.destination();
    const name = !to ? (bare ? welcomePlaceLabel(this.folderName(), dest.machine ? oneLine(dest.machine) : undefined) : dest.machine ? `New session on ${oneLine(dest.machine)}, in ${this.folderName()}` : `New session in ${this.folderName()}`)
      : session ? `${this.label(session)}${to.agent ? ` · ${to.agent.name}` : ""}` : `${to.name} — ${this.gone()}`;
    // Never cut: the end of it can be what tells two sessions apart.
    const label = wrap(`${name} ⌄`, width);
    const button = `${meaning.startsWith("answer ") ? "Answer" : "Send"}`;
    const written = field.getValue().trim() !== "" || field.files.length > 0;
    const filled = bgAnsi(theme, SURFACE.action) !== "";
    const shownButton = filled ? ` ${button} ` : button;
    const buttonWidth = visibleWidth(shownButton);
    const styledButton = filled
      ? onBg(theme, SURFACE.action, written ? theme.bold(shownButton) : theme.fg(ROLE.hint, shownButton))
      : theme.fg(written ? ROLE.chosen : ROLE.hint, shownButton);
    const voice = this.drafts.voice;
    const dictate = voice ? DICTATING[voice.phase] : DICTATE;
    const dictateWidth = visibleWidth(dictate);
    const sendGroup = ATTACH.length + 2 + buttonWidth;
    // Too narrow for the three in a row, the dictation button takes its own.
    const together = dictateWidth + 2 + sendGroup <= width;
    const groupWidth = together ? dictateWidth + 2 + sendGroup : sendGroup;
    const beside = together && visibleWidth(label.at(-1)!) + 2 + groupWidth <= width;
    // The machine where cc runs, which over SSH is not the one the user sits at.
    const microphone = voice ? wrap(`Microphone of ${oneLine(this.o.machine)}`, width).map((line) => theme.fg(ROLE.attention, line)) : [];
    text = [...rows_, ...text, ...microphone];
    const lines = [...text, ...label.map((line) => theme.bold(line))];
    label.forEach((line, i) => { this.hits.push({ x: left, y: top + text.length + i, width: visibleWidth(line), id: "recipient", run: () => this.openTargets() }); });
    const styledDictate = voice ? theme.fg(ROLE.attention, theme.bold(dictate)) : theme.fg(ROLE.hint, dictate);
    const dictateHit = { width: dictateWidth, id: "voice", run: () => this.dictate() };
    if (!together) {
      this.hits.push({ x: left + width - dictateWidth, y: top + lines.length, ...dictateHit });
      lines.push(`${" ".repeat(Math.max(0, width - dictateWidth))}${styledDictate}`);
    }
    if (!beside) lines.push("");
    const row = lines.length - 1;
    const x = width - buttonWidth;
    const start = width - groupWidth;
    const pad = Math.max(0, start - (beside ? visibleWidth(label.at(-1)!) : 0));
    // GPUI's order: Attach, dictation, Send.
    lines[row] = `${lines[row]}${" ".repeat(pad)}${theme.fg(ROLE.hint, ATTACH)}  ${together ? `${styledDictate}  ` : ""}${styledButton}`;
    if (together) this.hits.push({ x: left + start + ATTACH.length + 2, y: top + row, ...dictateHit });
    this.hits.push({ x: left + start, y: top + row, width: ATTACH.length, id: "attach", run: () => this.askPath() });
    this.hits.push({ x: left + x, y: top + row, width: buttonWidth, id: "send", commit: true, of: this.who(), run: () => { this.focus = "field"; this.submit(); } });
    for (let y = 0; y < lines.length + top * 2; y++) this.hits.push({ x: 0, y, width: cols, id: "talk", run: focus });
    if (!framed) return lines;
    const edge = (line: string) => theme.fg(focused ? ROLE.chosen : ROLE.edge, line);
    return [edge(`╭${"─".repeat(cols - 2)}╮`), ...lines.map((line) => `${edge("│")} ${fit(line, width)} ${edge("│")}`), edge(`╰${"─".repeat(cols - 2)}╯`)];
  }

  /** The line under the box: a new session, then how many are in each state, or what there is to say. */
  private line(cols: number, top: number): string[] {
    const { theme } = this.o;
    const add = "+ New session";
    // Narrow, the line has two rows whatever it says, so nothing under it moves.
    const alone = cols < 80;
    const indent = alone ? 0 : add.length + 2;
    const lines = [theme.bold(add)];
    this.hits.push({ x: 0, y: top, width: add.length, id: "new", run: () => this.newSession() });
    const put = (content: string[]) => content.forEach((text, i) => {
      // Beside the button wherever it fits: a short screen has no line to spare.
      if (i === 0 && (!alone || (content.length === 1 && visibleWidth(text) <= cols - add.length - 2))) lines[0] += `  ${text}`;
      else lines.push(`${" ".repeat(indent)}${text}`);
    });
    const { status, drafts: { to } } = this;
    if (status) {
      // That something went is one line. Anything else is wrapped: its end is what tells whether it ran.
      const said = status.until ? [fit(status.text, cols - indent).trimEnd()] : wrap(status.text, cols - indent).slice(0, 4);
      put(said.map((line) => theme.fg(status.tone, line)));
      const { action } = status;
      if (action) {
        const beside = visibleWidth(lines.at(-1)!) + 2 + visibleWidth(action.label) <= cols;
        const x = beside ? visibleWidth(lines.at(-1)!) + 2 : indent;
        this.hits.push({ x, y: top + lines.length - (beside ? 1 : 0), width: visibleWidth(action.label), id: action.id, run: action.run });
        if (beside) lines[lines.length - 1] += `  ${theme.bold(action.label)}`;
        else lines.push(`${" ".repeat(indent)}${theme.bold(action.label)}`);
      }
    } else {
      // Chosen with the keys, which stay where they are: GPUI says it in place of the totals.
      if (this.keyed && this.focus === "map" && to && this.chosen()) {
        const hint = fit(`Start typing to write to “${to.name}”. Esc goes back.`, cols - indent).trimEnd();
        put([theme.fg(ROLE.secondary, hint)]);
        const esc = hint.indexOf("Esc");
        const row = lines.length - 1;
        const plain = stripTerminalSequences(lines[row]!);
        const before = visibleWidth(plain.slice(0, plain.indexOf("Start typing")));
        if (esc >= 0) this.hits.push({ x: before + visibleWidth(hint.slice(0, esc)), y: top + row, width: visibleWidth(hint.slice(esc)), id: "esc", run: () => this.choose(null, true) });
      } else {
        const totals = totalsLine(asWritten(this.sessions, this.written), (s) => this.finished.get(sessionKey(s)) === "unseen", theme);
        if (totals) put([totals]);
      }
    }
    if (alone && lines.length < 2) lines.push("");
    lines.push(...this.pendingLines(cols, top + lines.length));
    return lines;
  }

  /** GPUI's last message, in one line: who wrote to whom and what, and the click that chooses who got it. */
  private latest(cols: number): { text: string; width: number; run: () => void } | null {
    const message = trafficOf(this.sessions).map((turn) => turn.message).filter(isExchange).filter((m) => !m.ssh).at(-1);
    // What was written here is the last one until a newer message is recorded.
    const own = this.traffic.own;
    const written = own && own.at >= (message?.at ?? 0) ? this.find(own.to) : undefined;
    if (written) return this.latestLine(cols, `You → ${nameOf(written)}`, own!.text, () => { this.choose(this.recipient(written)); this.focus = "field"; });
    if (!message) return null;
    const [from, to] = partiesOf(message, this.sessions);
    return this.latestLine(cols, `${from} → ${to}`, message.text, () => this.chooseLatest(message));
  }

  private latestLine(cols: number, parties: string, said: string, run: () => void): { text: string; width: number; run: () => void } {
    const { theme } = this.o;
    const who = fit(parties, Math.floor((cols - 2) * 0.6)).trimEnd();
    const text = fit(letterText(said), Math.max(1, cols - visibleWidth(who) - 4)).trimEnd();
    return { text: ` ${theme.bold(who)}  ${theme.fg(ROLE.secondary, text)}`, width: visibleWidth(who) + visibleWidth(text) + 3, run };
  }

  /** The one that got the last message, else the one that wrote it: a session, or its subagent. */
  private chooseLatest(message: ExchangeView): void {
    for (const party of [message.to, message.from]) {
      const session = this.sessions.find((s) => isParty(party, s));
      if (!session) continue;
      const other = party === message.to ? message.from : message.to;
      const label = oneLine(other.label ?? "");
      const agent = message.subagent && other.sessionId === null ? subagentNames(session).findIndex((a) => a.real === label || a.name === label || a.real.startsWith(label)) : -1;
      this.choose(this.recipient(session, agent < 0 ? undefined : session.subagents[agent]!.id), true);
      this.focus = "field";
      return;
    }
  }

  /** Above the rule: the texts that did not go, each with the button that puts it back. */
  private notes(cols: number, hits: Hit[]): string[] {
    const { theme } = this.o;
    const lines: string[] = [];
    this.setAside().slice(-3).forEach((entry) => {
      const [id, c] = entry;
      const action = c.maybe ? "Write it again" : "Put it back";
      const remote = c.machine && c.machine !== this.o.machine ? oneLine(c.machine) : "";
      const rawName = c.agent ? `${c.name} ↳ ${c.agent.name}` : c.name;
      const boundNew = parseNewBound(c.bound?.as);
      const placed = remote
        ? rawName.startsWith(`a new session on ${remote} in `) || (boundNew?.machine === remote && rawName.startsWith(`on ${remote} `))
          ? rawName
          : rawName.startsWith("a new session in ")
            ? `a new session on ${remote} in ${rawName.slice("a new session in ".length)}`
            : `${rawName} on ${remote}`
        : rawName;
      const name = fit(placed, 40).trimEnd();
      const carried = [...(c.images ?? []), ...(c.files ?? [])].map((a) => a.name).join(", ");
      const said = oneLine(c.input.getValue());
      const wrote = [said && `“${said}”`, carried].filter(Boolean).join(" · ");
      const color = c.maybe ? ROLE.attention : ROLE.failure;
      const button = { id: `back:${id}`, run: () => this.putBack(entry) };
      const whose = recipientOf(c, this.o.machine);
      const session = whose && this.sessions.find((other) => sessionKey(other) === whose["key"]);
      const open = session && this.o.herdr && session.herdr?.paneId ? [{ label: "Open session", id: `back-open:${id}`, run: () => this.openSession(session) }] : [];
      const actions = [...open, { label: action, ...button }];
      const wide = actions.reduce((sum, a) => sum + 2 + visibleWidth(a.label), 0);
      // Why it came back first, then what was written, as GPUI's two lines.
      const why = !c.maybe && c.failed ? wrap(`${name}: ${oneLine(c.failed)}`, cols).slice(0, 3) : [];
      const told = why.length ? wrote : `${c.maybe ? `May have arrived at ${name}` : `Not sent to ${name}`}: ${wrote}`;
      const beside = visibleWidth(told) + wide <= cols;
      const rows = [...why, ...(beside ? [told] : why.length ? [fit(told, cols).trimEnd()] : wrap(told, cols).slice(0, 2))];
      for (const [n, line] of rows.entries()) {
        const shown = fit(line, cols).trimEnd();
        if (!this.confirmation) hits.push({ x: 0, y: lines.length + n, width: visibleWidth(shown), ...button });
      }
      lines.push(...rows.map((line) => theme.fg(color, fit(line, cols).trimEnd())));
      if (!beside) lines.push("");
      let x = beside ? visibleWidth(told) + 2 : 0;
      for (const each of actions) {
        if (!this.confirmation) hits.push({ x, y: lines.length - 1, width: visibleWidth(each.label), id: each.id, run: each.run });
        x += visibleWidth(each.label) + 2;
      }
      lines[lines.length - 1] += `${beside ? "  " : ""}${actions.map((each) => theme.bold(each.label)).join("  ")}`;
    });
    return lines;
  }

  /** Wide: the map and the panel side by side. Else one column, the panel first. `top` is the row it starts on. */
  private body(cols: number, height: number, top: number, seen: Seen): string[] {
    const { theme } = this.o;
    const inset = (lines: string[]) => this.page(lines.map((line) => ` ${line}`), height);
    if (this.view === "help") return inset([...this.versionLines(cols - 2), ...helpLines(this.keyMap(), this.data.skipped, cols - 2, theme)]);
    const session = this.paneled();
    const beside = cols >= SIDE_FROM && !session && !this.noPanel() && this.view === "map";
    if (this.traffic.place(beside, Date.now())) this.layoutCache = null;
    if (this.noPanel()) {
      const lines = this.mapPage(cols, height);
      this.mapArea = { x: 0, y: top, width: cols, height };
      this.mapHits(height, top, 0, this.mapScroll);
      return Array.from({ length: height }, (_, i) => lines[i] ?? "");
    }
    if (cols >= SIDE_FROM) {
      const side = sideOf(cols);
      const width = cols - side - 1;
      const main = this.mapPage(width, height);
      this.mapArea = { x: 0, y: top, width, height };
      this.mapHits(height, top, 0, this.mapScroll);
      // In a box, as GPUI's panel: one blank column beside the map, then the rim.
      const inner = side - 4, room = height - 2, at = { x: width + 3, y: top + 1 };
      let panel: string[];
      if (session) {
        const chosen = this.panel(session, inner, room);
        const view = this.panelPage(chosen, chosen.lines, room);
        panel = view.lines;
        this.panelHits(chosen, view, { ...at, height: room }, seen);
      } else {
        const list = this.needs(inner, room);
        this.needsHits(list.marks, inner, at, room);
        panel = beside ? this.noted(list.lines, inner, at, room) : list.lines;
      }
      panel = this.boxed(panel, inner);
      return main.map((line, i) => `${fit(line, width)} ${panel[i] ?? ""}`);
    }
    const rule = theme.fg(ROLE.edge, "┄".repeat(cols));
    if (session) {
      const chosen = this.panel(session, cols - 2, height);
      // With no question to read, the panel pages on its own and the map keeps its rows under it.
      if (session.question === null && this.sessions.length && height > 2 * MAP_LEAST) {
        const room = Math.max(MAP_LEAST, Math.floor(height / 3), height - 1 - chosen.lines.length);
        const over = height - 1 - room;
        const view = this.panelPage(chosen, chosen.lines.map((line) => ` ${line}`), over, " ");
        this.panelHits(chosen, view, { x: 1, y: top, height: over }, seen);
        const map = this.mapPage(cols, room);
        this.mapArea = { x: 0, y: top + over + 1, width: cols, height: room };
        this.mapHits(room, top + over + 1, 0, this.mapScroll);
        return [...view.lines, rule, ...map];
      }
      const over = chosen.lines.length + 1;
      const map = this.columnMap(cols, over, height);
      const view = this.panelPage(chosen, [...chosen.lines.map((line) => ` ${line}`), rule, ...map], height, " ");
      this.panelHits(chosen, view, { x: 1, y: top, height }, seen);
      this.columnHits(map, over, height, top);
      return view.lines;
    }
    // Half the room, less where that leaves the map none.
    const list = this.needs(cols - 2, Math.max(2, Math.min(Math.floor(height / 2), height - 5)));
    const over = list.lines.length + 1;
    const map = this.columnMap(cols, over, height);
    // The map's ground reaches the bottom of the screen.
    while (map.length && over + map.length < height) map.push(dotRow(cols, map.length, theme));
    const lines = this.page([...list.lines.map((line) => ` ${line}`), rule, ...map], height);
    this.needsHits(list.marks, cols - 2, { x: 1, y: top }, height, this.scroll);
    this.columnHits(map, over, height, top);
    return lines;
  }

  /** The map under `over` lines of one column, which scrolls so the keyboard stays in sight. */
  private columnMap(cols: number, over: number, height: number): string[] {
    this.see(this.scroll - over, height);
    const map = this.mapSection(cols);
    // With the keyboard on the map, its cursor stays in sight.
    const spot = this.following ? this.spot() : undefined;
    if (spot && !this.roam) {
      const at = over + spot.y;
      this.scroll = Math.min(at, Math.max(this.scroll, at + spot.height - height));
    }
    // The search is written on the map's head: that stays where it can be seen.
    if (this.finder && map.length) this.scroll = over;
    return map;
  }

  private columnHits(map: string[], over: number, height: number, top: number): void {
    if (!map.length) return;
    this.watching(this.scroll - over, this.scroll - over + height);
    this.mapHits(height, top, over, this.scroll);
  }

  /** Which lines of the map are in sight: lights of who is off them go to the edge. */
  private see(top: number, height: number): boolean {
    if (this.window?.top === top && this.window.bottom === top + height) return false;
    this.window = { top, bottom: top + height };
    this.layoutCache = null;
    return true;
  }

  private noteHit(note: number, x: number, y: number, width: number): Hit {
    return { x, y, width, id: `note:${note}`, run: () => this.chooseNote(note) };
  }

  private chooseNote(note: number): void {
    for (const end of this.traffic.leads(note, this.sessions)) {
      const session = "session" in end ? this.sessions.find((s) => sessionKey(s) === end.session) : undefined;
      if (!session) continue;
      this.choose(this.recipient(session, "session" in end && session.subagents.some((a) => a.id === end.agent) ? end.agent : undefined));
      this.focus = "field";
      return;
    }
  }

  /** The panel's list and, under all of it, what is said, with nobody chosen. */
  private boxed(lines: string[], inner: number): string[] {
    const shown = lines.slice(0, lines.findLastIndex((line) => stripTerminalSequences(line).trim() !== "") + 1);
    if (!shown.length) return [];
    const edge = (text: string) => this.o.theme.fg(ROLE.edge, text);
    return [edge(`╭${"─".repeat(inner + 2)}╮`), ...shown.map((line) => `${edge("│")} ${fit(line, inner)} ${edge("│")}`), edge(`╰${"─".repeat(inner + 2)}╯`)];
  }

  private noted(list: string[], width: number, at: { x: number; y: number }, height: number): string[] {
    // Also the ones still to arrive: their card may be out of sight.
    this.moving.notes = true;
    const used = list.findLastIndex((line) => stripTerminalSequences(line).trim() !== "") + 1;
    const { lines, marks } = notedRows(this.traffic.listed(Date.now()), width, height - used, this.o.theme);
    if (!lines.length) return list;
    for (const [line, note] of marks) if (used + line < height) this.hits.push(this.noteHit(note, at.x, at.y + used + line, width));
    return [...list.slice(0, used), ...lines];
  }

  /** The map's spots in the `height` rows from `top`, where it starts `offset` lines into what `scroll` pages. */
  private mapHits(height: number, top: number, offset: number, scroll: number): void {
    if (this.sessions.length === 0) return;
    const nothing = this.query.trim() !== "" && this.shown().length === 0;
    const width = (this.layout(), this.layoutCache!.width);
    const slot = findSlot(width);
    const head = offset - scroll;
    if (head >= 0 && head < height) {
      this.hits.push({ x: slot.x, y: top + head, width: slot.width, id: "find", run: () => this.openFinder() });
      const button = minimalSlot(width);
      this.hits.push({ x: button.x, y: top + head, width: button.width, id: "minimal", run: () => this.toggleMinimal() });
    }
    if (nothing) {
      const { button } = this.nothing(width);
      const row = offset + button.row - scroll;
      if (row >= 0 && row < height) this.hits.push({ x: button.x, y: top + row, width: button.width, id: "find-clear", run: () => { this.query = ""; this.layoutCache = null; this.openFinder(); } });
      return;
    }
    // Before the cards: a note lies on them, the last one on top.
    for (const note of [...this.layout().notes].reverse()) {
      for (let line = note.y; line < note.y + note.height; line++) {
        const row = offset + line - scroll;
        if (row >= 0 && row < height) this.hits.push(this.noteHit(note.id, note.x, top + row, note.width));
      }
    }
    // Before the cards: the arrow on one lies on it.
    for (const hider of this.layout().hiders) {
      const row = offset + hider.y - scroll;
      if (row >= 0 && row < height) this.hits.push({ x: hider.x, y: top + row, width: hider.width, id: `hide:${hider.key}`, run: () => this.toggleHidden(hider.key) });
    }
    for (const spot of this.layout().spots) {
      const id = spot.key;
      for (let line = spot.y; line < spot.y + spot.height; line++) {
        const row = offset + line - scroll;
        if (row < 0 || row >= height) continue;
        this.hits.push({ x: spot.x, y: top + row, width: spot.width, id, run: () => this.clickSpot(id) });
      }
    }
  }

  /** The panel of what is chosen: a session or one of its subagents, with its buttons. */
  private panel(session: SessionView, width: number, room: number): Panel {
    const { theme, machine } = this.o;
    const agent = this.drafts.to!.agent?.id;
    const id = sessionKey(session);
    // Reading it marks it as seen.
    if (this.finished.get(id) === "unseen") { this.finished.delete(id); this.all.add("finished"); this.layoutCache = null; }
    const { profiles } = session;
    const buttons: Button[] = [
      { id: "open", label: "Open session" },
      ...(agent === undefined && profiles && (profiles.active || (profiles.items.length && session.capabilities.applyProfile))
        ? [{ id: "profile", label: `${fit(oneLine(profiles.active ?? "") || "Profile", Math.max(1, width - 2)).trimEnd()} ⌄` }] : []),
      ...(agent === undefined && needsYou(session) && !session.unreachable ? [{ id: "later", label: "Later" }] : []),
      ...(agent === undefined && this.closable(session) ? [{ id: "close", label: "Close session" }] : []),
    ];
    const gone = this.chosen() ? undefined : this.goneHow(session);
    const again = gone && gone !== "away" ? this.again(session) : undefined;
    // Progress through the parts is of what it asks now; a question only being read has none.
    const walk = !gone && this.standing(session) === "current" ? this.walked(session) : null;
    const state = {
      paint: theme, width, room, machine, queue: this.queue(), buttons: gone ? [] : buttons, ...again, option: this.option?.index ?? null,
      step: walk?.given.length ?? 0, marks: walk?.marks ?? [], review: walk?.reviewing ? walk.given : undefined,
      finished: this.all.has("finished"), all: this.all,
      kept: this.kept, written: this.drafts.field.getValue().trim() !== "" || this.drafts.field.files.length > 0, gone,
      loading: this.data.machines?.some((m) => m.name === session.machine && m.status === "connecting") ?? false,
      opens: Boolean(this.o.open && this.o.copy), see: true,
    };
    const [shown] = asWritten([session], this.written) as [SessionView];
    return agent === undefined ? sessionPanel(shown, this.sessions, state) : agentPanel(shown, agent, this.sessions, state);
  }

  /** What became of a chosen session that is no longer listed. */
  private goneHow({ machine, herdr }: SessionView): "closed" | "moved" | "away" {
    if (herdr && this.sessions.some((s) => s.machine === machine && s.herdr?.paneId === herdr.paneId)) return "moved";
    return this.listed(machine ?? this.o.machine) ? "closed" : "away";
  }

  /** The session the panel is of: the chosen one, or what was last seen of it. */
  private paneled(): SessionView | undefined {
    const last = this.last;
    return this.chosen() ?? (last && this.drafts.to?.key === sessionKey(last) ? last : undefined);
  }

  /** Tab goes from the field to the map, through the panel's controls, and back. */
  private tabOn(): void {
    const at = this.tab ? this.stops.indexOf(this.tab.id) : -1;
    const onMap = this.focus === "field" && this.spot() !== undefined;
    const next = onMap ? undefined : this.stops[this.tab ? at + 1 : 0];
    this.option = null;
    this.tab = next === undefined ? null : { id: next, moved: true };
    this.focus = next !== undefined ? "panel" : onMap ? "map" : "field";
    if (this.focus === "map") this.following = true;
  }

  /** Space or Enter on the control Tab is on: only what the frame drew there. */
  private pressTab(): void {
    const tab = this.tab!;
    const hit = this.hits.find((h) => h.tab && h.id === tab.id);
    if (!hit || tab.of !== hit.of) return;
    hit.run(hit.x);
    // What it now acts on is told by the next frame.
    if (this.tab) this.tab.of = undefined;
  }

  private openOrCopy(opening: Opening): void {
    const at = oneLine(opening.at);
    const told = (words: string, tone: Tone) => {
      if (this.disposed) return;
      this.say(words, tone, undefined, tone === ROLE.done);
      this.changed();
    };
    const failed = () => told(`It couldn't be opened here: ${at}`, ROLE.attention);
    if (opening.how === "open") void this.o.open!(opening.at).then((ok) => { if (ok) told(`Opened ${at}`, ROLE.done); else failed(); }, failed);
    else void this.o.copy!(opening.at).then(() => told(`Copied ${at}`, ROLE.done), () => told(`It couldn't be copied: ${at}`, ROLE.attention));
  }

  /** The panel's page of `all`. A question scrolled past stays over it: what is answered is never off the screen. */
  private panelPage(panel: Panel, all: string[], height: number, indent = ""): PanelPage {
    const [from, to] = panel.head;
    const asks = this.paneled()!.question !== null && !this.drafts.to!.agent;
    const pin = asks && to - from < height ? to - from : 0;
    const chosen = this.option && panel.options[this.option.index];
    // The option with the keyboard is brought in sight, under the question.
    if (chosen && this.option!.index !== this.shownOption) {
      const top = chosen[0] - (chosen[0] > from ? pin : 0);
      this.scroll = chosen[1] - chosen[0] > height ? top : Math.max(chosen[1] - height, Math.min(this.scroll, top));
    }
    this.shownOption = this.option?.index ?? null;
    // So is the control Tab has just reached.
    const rows = this.tab?.moved ? panel.marks.filter((mark) => mark.id === this.tab!.id) : [];
    const [reached] = rows;
    if (reached) {
      this.tab!.moved = false;
      this.scroll = Math.min(Math.max(this.scroll, rows.at(-1)!.y - height + 1), reached.y - (reached.y >= from ? pin : 0));
    }
    this.scroll = Math.max(0, Math.min(this.scroll, all.length - height));
    const pinned = this.scroll > from ? pin : 0;
    const lines = [...panel.lines.slice(from, from + pinned).map((line) => `${indent}${line}`), ...all.slice(this.scroll + pinned, this.scroll + height)];
    return { lines: Array.from({ length: height }, (_, i) => lines[i] ?? ""), scroll: this.scroll, pinned, pin };
  }

  /** Clicks on the panel as drawn, and what of the question has been seen. */
  private panelHits(panel: Panel, page: PanelPage, at: { x: number; y: number; height: number }, seen: Seen): void {
    const { scroll, pinned, pin } = page;
    this.readPanel(panel, page, at.height, seen);
    this.panelStep = Math.max(1, at.height - pin - 1);
    const who = this.who();
    this.stops = [...new Set([...panel.marks].sort((a, b) => a.y - b.y || a.x - b.x).map((mark) => mark.id))];
    for (const mark of panel.marks) {
      const row = mark.y - scroll;
      const opening = panel.opens?.[mark.id];
      if (row >= pinned && row < at.height) this.hits.push({ x: at.x + mark.x, y: at.y + row, width: mark.width, id: mark.id, tab: true, ...(mark.commit || mark.id === "close" || mark.id === "load" ? { commit: true, of: who } : {}), run: () => this.panelClick(mark.id, opening) });
    }
  }

  /** What does not fit is read by scrolling: its rows add up, as long as it says the same to the same. */
  private readPanel({ head, options, previews, review, sends, lines }: Panel, { scroll, pinned }: PanelPage, height: number, seen: Seen): void {
    const session = this.chosen();
    const walk = session?.question ? this.walked(session) : null;
    const of = JSON.stringify([this.drafts.to?.key, this.drafts.to?.agent?.id, walk?.of, walk?.given, walk?.reviewing, this.cols, review && lines.slice(...review)]);
    if (this.read.of !== of) this.read = { of, rows: new Set(), cut: new Set(), at: new Map() };
    const { rows } = this.read;
    const top = scroll + pinned;
    const end = scroll + height;
    /** Takes in what of a block is on screen; its first row never drawn, if any. `held`: it is pinned over the rest. */
    const take = (name: string, [from, to]: [number, number], held = false, as = name): number | null => {
      for (let row = from; row < to; row++) if (held || (row >= top && row < end)) rows.add(`${as}:${row - from}`);
      for (let row = from; row < to; row++) if (!rows.has(`${as}:${row - from}`)) return row;
      return null;
    };
    /** When a block the first frame left out has been read, the wait for a press on it starts. */
    const reads = (name: string, unread: number | null): void => {
      if (unread !== null) this.read.cut.add(name);
      else if (this.read.cut.delete(name)) this.read.at.set(name, Date.now());
    };
    this.previews = previews;
    const asked = take("question", head, pinned > 0);
    seen.asked = asked === null;
    reads("question", asked);
    options.forEach((option, i) => {
      if (!option) return;
      // Opened, its preview has rows the closed one only stood for.
      const preview = previews.get(i);
      const whole = preview === undefined ? undefined : preview === "whole";
      const unread = take(`option ${i}`, option, false, whole ? `open ${i}` : `option ${i}`);
      reads(`option ${i}`, unread);
      if (unread === null && whole) rows.add(`whole ${i}`);
      if (unread === null && (whole === undefined || rows.has(`whole ${i}`))) seen.options.add(i);
      if (option[0] < end && option[1] > top) seen.shown.add(i);
    });
    const unread = review ? take("review", review) : null;
    if (review) reads("review", unread);
    seen.review = review !== undefined && unread === null && top < review[1] && end > review[0];
    seen.whole = asked === null && unread === null ? of : null;
    if (sends) {
      reads("sends", take("sends", sends));
      if (sends[0] >= top && sends[1] <= end) seen.sends = (walk?.marks ?? []).join();
    }
  }

  private panelClick(id: string, opening?: Opening): void {
    const session = this.chosen();
    if (opening) this.openOrCopy(opening);
    else if (id === "see-question") this.readQuestion();
    else if (id === "send-instead") this.sendInstead();
    else if (id === "see-session") { if (session) this.choose(this.recipient(session), true); }
    else if (id === "back") this.choose(null, true);
    else if (id === "open") this.openSession();
    else if (id === "later") this.putLater();
    else if (id === "close") { if (session) this.askClose(session); }
    else if (id === "load") { if (this.drafts.to) this.load(this.drafts.to.key); }
    else if (id === "profile") this.openProfiles(session);
    else if (id === "answer-part") this.endPart();
    else if (id === "send-review") this.sendReview();
    else if (id.startsWith("edit-part:")) {
      if (session?.question) {
        const walk = this.walked(session);
        const n = Math.max(0, Math.min(walk.given.length, Number(id.slice(10)) || 0));
        walk.given = walk.given.slice(0, n);
        walk.marks = [];
        walk.reviewing = false;
        this.scroll = 0;
      }
    }
    else if (id.startsWith("option:")) this.sendOption(Number(id.slice(7)), false);
    else if (id.startsWith("agent:")) { if (session) this.toggle(session, id.slice(6)); }
    else if (id.startsWith(NOTICE_PRESS)) {
      const to = this.find(id.slice(NOTICE_PRESS.length));
      if (to) this.choose(this.recipient(to));
    } else if (!this.all.delete(id)) this.all.add(id);
  }

  private needs(width: number, room: number): { lines: string[]; marks: Map<number, string> } {
    const finished = this.sessions.filter((s) => this.finished.get(sessionKey(s)) === "unseen");
    const marks = new Map<number, string>();
    const lines = needsLines(this.queue(), this.sessions, width, room, this.o.theme, this.o.machine, { finished, all: this.allFinished, allFailed: this.allFailed, marks });
    return { lines, marks };
  }

  /** The rows of the list of who needs you that a click or Tab acts on. */
  private needsHits(marks: Map<number, string>, width: number, at: { x: number; y: number }, height: number, scroll = 0): void {
    this.stops = [...marks].map(([, id]) => `news:${id}`);
    for (const [line, id] of marks) {
      const row = line - scroll;
      if (row >= 0 && row < height) this.hits.push({ x: at.x, y: at.y + row, width, id: `news:${id}`, tab: true, run: () => { if (id === "") this.allFinished = true; else if (id === "all-failed") this.allFailed = true; else this.chooseKey(id); } });
    }
  }

  private page(lines: string[], height: number): string[] {
    this.scroll = Math.max(0, Math.min(this.scroll, lines.length - height));
    return Array.from({ length: height }, (_, i) => lines[this.scroll + i] ?? "");
  }

  private mapPage(width: number, height: number): string[] {
    const { theme } = this.o;
    // No session at all: GPUI shows the message box alone, under its question.
    if (this.sessions.length === 0) return Array.from({ length: height }, () => "");
    if (this.query.trim() !== "" && this.shown().length === 0) {
      const { lines } = this.nothing(width);
      return Array.from({ length: height }, (_, i) => lines[i] ?? "");
    }
    const spot = this.spot();
    let lines = this.mapLines();
    // The bottom first: a card taller than the room shows its top. The first row brings the map's head along.
    // While the search has the keyboard the head stays in sight, where the search is written.
    if (spot && !this.roam && !this.finder) {
      this.mapScroll = Math.max(this.mapScroll, spot.y + spot.height - height);
      this.mapScroll = Math.min(this.mapScroll, spot.y <= 3 && spot.y + 2 <= height ? 0 : spot.y);
    }
    this.mapScroll = Math.max(0, Math.min(this.mapScroll, lines.length - height));
    if (this.see(this.mapScroll, height)) lines = this.mapLines();
    this.watching(this.mapScroll, this.mapScroll + height);
    return Array.from({ length: height }, (_, i) => lines[this.mapScroll + i] ?? dotRow(width, this.mapScroll + i, theme));
  }

  /** A question of gentle-pi's that would not fit is not asked here: a yes counts only for what was read whole. */
  private tooLong(cols: number): boolean {
    return this.confirmation?.profile !== undefined && wrap(this.confirmation.ask, cols).length > Math.floor(this.o.rows() / 2);
  }

  /** What stands under the rule: the confirmation, a list, the search, or the few keys that matter now. */
  private controls(cols: number, hits: Hit[], top: number, room?: number): string[] {
    const { theme } = this.o;
    const bar = (hints: Hint[], row: number) => { this.hintHits(hints, hits, top + row, cols); return this.hints(hints); };
    if (this.confirmation) {
      const { ask, profile, close } = this.confirmation;
      const long = this.tooLong(cols);
      const text = long ? "gentle-pi's question is too long for this screen. Enlarge it, or use /gentle:profiles in that session" : profile || close ? ask : `${ask}?`;
      const asked = wrap(text, cols).map((line) => theme.fg(ROLE.attention, line));
      return [...asked, bar(long ? [["n", "leave it"]] : close ? [["y", "Close session"], ["n", "Cancel"]] : [["y", "use it"], ["n", "leave it"]], asked.length)];
    }
    const enter = this.keyName("tui.select.confirm");
    const esc = this.keyName("tui.select.cancel");
    if (this.picker) {
      const list = this.pickerLines(this.picker, cols, hits, top);
      return [...list, bar([["up/down", "choose"], [enter, "use"], [esc, "close"]], list.length)];
    }
    if (this.target) {
      const list = this.targetLines(cols, hits, top, room !== undefined ? Math.max(0, room - 1) : undefined);
      return [...list, bar([["up/down", "choose"], [enter, "choose"], [esc, "close"]], list.length)];
    }
    if (this.finder) return [bar([[enter, "choose"], [this.keyName("tui.select.down"), "map"], [esc, "clear"]], 0)];
    return [];
  }

  private keyMap(): Hint[] {
    const keys = (...bindings: Keybinding[]) => bindings.map((b) => this.keyName(b)).join(" ");
    return [
      ["letters", "write in the message box, from anywhere"],
      [keys("tui.select.confirm"), "send what is written; on the map, choose the card, and again to leave nobody chosen"],
      [this.keyName("tui.input.newLine"), "new line"],
      [keys("tui.input.tab"), "give the keyboard to the map, then to the panel's buttons, and back; space presses one"],
      [keys("tui.select.up", "tui.select.down", "tui.editor.cursorLeft", "tui.editor.cursorRight"), "with nothing written, or on the map: move on the map"],
      [`${keys("tui.select.pageUp", "tui.select.pageDown")} home end`, "a page of the map or the panel; its first and last"],
      ["1-9", "with nothing written: open that session that needs you; in its question, off the box, go to that option; enter sends it"],
      [keys("tui.select.cancel"), "back one step: view, search, chosen session; then close"],
      ["/", "with the keyboard on the map: find a session"],
      ["-", "on a card of the map: hide or show its subagents"],
      ["alt+c", "close"],
      ["alt+n", "new session"],
      ["alt+t", "dictate, or stop and transcribe"],
      ["alt+w", "choose who you are talking to"],
      ["alt+o", "open the chosen session"],
      ["alt+m", "its profile"],
      ["alt+r", "later"],
      ["alt+j", "undo the last “later”"],
      ["alt+e", "the next session that needs you"],
      ["alt+i", "put back a text that did not go"],
      ["alt+=", "show all of the panel, or all that finished"],
      ["alt+-", "hide or show its subagents"],
      ["alt+h", "this help"],
      ["click", "everything with a name on screen; in the text, places the cursor"],
    ];
  }

  private keyName(binding: Keybinding): string { return this.o.keybindings.getKeys(binding)[0] ?? "unbound"; }

  private hints(hints: Hint[]): string {
    const { theme } = this.o;
    return hints.map(([key, does]) => `${theme.bold(key)} ${theme.fg(ROLE.secondary, does)}`).join("  ");
  }

  private press(name: string): void {
    if (name.startsWith("alt+")) this.shortcut(`\x1b${name.slice(4)}`);
    else this.act("", name, (binding) => this.keyName(binding) === name);
  }

  /** Each hint is a button for its key; those that only name keys are not. */
  private hintHits(hints: Hint[], hits: Hit[], y: number, cols: number): void {
    let x = 0;
    for (const [name, does] of hints) {
      const width = visibleWidth(`${name} ${does}`);
      const commit = (this.confirmation !== null && name === "y") || does === "send" || does === "answer";
      // A yes to another question is another thing, wherever it is drawn.
      if (name !== "up/down" && !/^1(-\d)?$/.test(name) && does !== "new line" && x < cols) hits.push({ x, y, width, id: does, commit, of: commit ? this.confirmation ?? this.who() : undefined, run: () => this.press(name) });
      x += width + 2;
    }
  }
}
