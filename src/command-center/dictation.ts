// Dictation of the box, as GPUI's Command Center, through the provider that answers `gentle:voice:dictate`.
// It lives with the drafts, so what was said reaches the box also after the screen is left.
import type { EventBus } from "@earendil-works/pi-coding-agent";
import { sanitizeText } from "../shared/sanitize.ts";
import { keepDrafts } from "./launches.ts";
import type { Bound, Drafts } from "./view.ts";

export type Phase = "starting" | "recording" | "transcribing";

export interface DictationRequest {
  version: 1;
  accept(handle: { stop(): void; cancel(): void }): void;
  onState(state: Phase): void;
  onText(told: { text: string; final: boolean }): void;
  onEnd(end: { reason: "done" | "cancelled" | "error"; code?: string; truncated?: boolean }): void;
}

export const UNAVAILABLE = "Voice dictation is not available on this computer.";
const INVALID = "The voice request was not valid.";
const NO_SPEECH = "No speech was heard in the recording.";
const TRUNCATED = "The recording hit its limit, so the transcript may be cut.";
const WORDS = new Map([
  ["invalid_request", INVALID],
  ["voice_unavailable", UNAVAILABLE],
  ["not_installed", "The voice model is not installed yet. Install it with /gentle:voice in a chat."],
  ["already_installed", "The voice model is already installed."],
  ["already_installing", "The voice model is already being installed."],
  ["already_recording", "A recording is already in progress."],
  ["not_recording", "There is no recording to stop."],
  ["capture_failed", "The microphone could not be opened. Check the audio permissions."],
  ["no_speech", NO_SPEECH],
  ["decode_failed", "The audio could not be transcribed."],
  ["install_failed", "The voice model could not be installed."],
]);

/** The part of the text that voice still owns (GPUI's `Provisional`), in offsets of the editor's text. */
interface Region {
  start: number;
  /** Exactly what it holds, with the spaces voice put around it. */
  text: string;
  /** The whole text as last seen, to tell where the user edited it. */
  seen: string;
  words: number;
  /** Words the user edited: theirs now, so voice only adds what was said after them. */
  taken: number;
}

/** `text` as it goes in the region: without the words the user took, and spaced from the words around it. */
function spaced({ seen, start, text: held, taken }: Region, text: string): string {
  let written = text;
  for (let i = 0; i < taken; i++) written = written.trimStart().replace(/^\S+/, "").trimStart();
  if (!written) return "";
  if (!/^[\s,.;:!?…)]/.test(written) && /\S$/.test(seen.slice(0, start))) written = ` ${written}`;
  return /^[\p{L}\p{N}]/u.test(seen.slice(start + held.length)) ? `${written} ` : written;
}

export class Dictation {
  phase: Phase = "starting";
  /** The screen that draws it; none once it was left. */
  listener: (() => void) | undefined;
  private readonly drafts: Drafts;
  private readonly machine: string;
  /** What the text was for when the recording started. */
  private bound: Bound;
  /** The binding last set here, and the one the typed text had before it. */
  private put: Bound | null = null;
  private own: Bound | null = null;
  private handle: { stop(): void; cancel(): void } | undefined;
  private region: Region | null = null;
  private heard = "";
  private final = false;
  private stopping = false;
  private over = false;

  constructor(drafts: Drafts, machine: string, bound: Bound) {
    this.drafts = drafts;
    this.machine = machine;
    this.bound = bound;
  }

  /** Asks the provider; false when there is none. */
  start(events: Pick<EventBus, "emit"> | undefined): boolean {
    this.drafts.voice = this;
    const request: DictationRequest = {
      version: 1,
      // Too late for a request nobody took: the microphone does not stay open.
      accept: (handle) => { if (this.over) handle.cancel(); else this.handle = handle; },
      onState: (state) => { if (this.over) return; this.phase = state; this.tell(); },
      onText: ({ text, final }) => {
        if (this.over || this.final) return;
        this.final = final;
        this.write(sanitizeText(text, 100_000));
        this.tell();
      },
      onEnd: (end) => this.ended(end),
    };
    events?.emit("gentle:voice:dictate", request);
    if (this.handle) return true;
    this.drop();
    return false;
  }

  /** Whether dictated words are in the box. */
  wrote(): boolean { return Boolean(this.region?.text.trim()); }

  /** The user took another destination by its button: the text is for that one now. */
  take(bound: Bound): void { this.bound = bound; this.put = bound; this.own = null; }

  /** It is not cut before it listens, and it is asked once. */
  stop(): void {
    if (this.phase !== "recording" || this.stopping) return;
    this.stopping = true;
    this.handle?.stop();
  }

  /** What it heard goes; what was typed stays. */
  discard(): void {
    this.remove();
    if (!this.drafts.field.empty() && this.own) this.drafts.bound = this.own;
    this.drop();
    this.handle?.cancel();
    this.tell();
  }

  /** Shutdown or reload: what the box shows stays in it. */
  cancel(): void {
    this.drop();
    this.handle?.cancel();
    keepDrafts(this.drafts, this.machine, true);
  }

  /** The screen is left: the microphone closes, and what was heard still comes to the box. */
  leave(): void {
    this.listener = undefined;
    if (this.phase === "starting") this.discard();
    else this.stop();
  }

  /** The text changed: keep the region where the user's edit left it. */
  check(): void {
    const region = this.region;
    if (!region) return;
    const value = this.drafts.field.raw();
    if (value === region.seen) return;
    const end = region.start + region.text.length;
    const from = region.seen.slice(region.start);
    const after = region.seen.slice(end);
    const before = value.endsWith(from);
    const behind = value.startsWith(region.seen.slice(0, end));
    // Typing a copy of the region next to it looks like both: the caret tells which side it went to.
    const moved = Math.max(0, value.length - from.length);
    const cursor = this.drafts.field.cursorAt();
    if (before && (!behind || region.text === "" || cursor <= moved)) region.start = moved;
    else if (!behind) {
      region.start = value.endsWith(after) ? value.length - after.length : cursor;
      region.text = "";
      region.taken = Math.max(region.taken, region.words);
    }
    region.seen = value;
  }

  private drop(): void {
    this.over = true;
    this.region = null;
    if (this.drafts.voice === this) delete this.drafts.voice;
  }

  private write(text: string): void {
    const { field } = this.drafts;
    this.heard = text;
    this.region ??= { start: field.cursorAt(), text: "", seen: field.raw(), words: 0, taken: 0 };
    this.check();
    this.region.words = text.split(/\s+/).filter(Boolean).length;
    this.replace(this.region, spaced(this.region, text));
    if (this.wrote()) this.bind();
  }

  /** A caret at the region's end follows it; one elsewhere stays on its text. */
  private replace(region: Region, text: string): void {
    if (text === region.text) return;
    const { field } = this.drafts;
    const end = region.start + region.text.length;
    const to = region.start + text.length;
    const cursor = field.cursorAt();
    field.splice(region.start, end, text, cursor >= end ? cursor - end + to : Math.min(cursor, to));
    region.text = text;
    region.seen = field.raw();
  }

  private remove(): void {
    if (!this.region) return;
    this.check();
    this.replace(this.region, "");
    this.region = null;
    if (this.drafts.field.empty()) this.drafts.bound = null;
  }

  /** Dictated words are for whom the recording started, whatever was chosen since. */
  private bind(): void {
    const now = this.drafts.bound;
    if (now && now !== this.put) this.own = now;
    this.put = this.drafts.bound = { ...this.bound, ...(this.own?.held ? { held: true } : {}) };
  }

  private ended({ reason, code, truncated }: Parameters<DictationRequest["onEnd"]>[0]): void {
    if (this.over) return;
    let said: string | undefined;
    if (reason === "error") said = WORDS.get(code ?? "") ?? INVALID;
    else if (reason === "done" && !this.heard.trim()) said = NO_SPEECH;
    else if (reason === "done" && truncated) said = TRUNCATED;
    // The user's own cancel already took its words out (`discard`); one from outside, as when Pi closes, loses none.
    if (said === NO_SPEECH) this.remove();
    else if (this.wrote()) this.bind();
    this.drop();
    if (said) this.drafts.voiceSaid = said;
    this.tell();
  }

  private tell(): void {
    if (this.listener) this.listener();
    else keepDrafts(this.drafts, this.machine, true);
  }
}
