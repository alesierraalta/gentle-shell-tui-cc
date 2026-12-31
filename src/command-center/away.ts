// Notices while the Command Center is closed: pure session diffing, Herdr focus check, and per-machine atomic claim.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sessionKey } from "../protocol/sessions.ts";
import type { SessionView } from "../protocol/types.ts";
import { askedOf, nameOf, needsYou } from "./fleet.ts";
import { failedOf } from "./outcomes.ts";

export type AwayKind = "needs-you" | "failed" | "finished";
export interface AwayEvent {
  key: string;
  id: string;
  kind: AwayKind;
  name: string;
  at?: number;
}

export interface AwayState {
  primed: boolean;
  working: Set<string>;
  seenAsked: Map<string, Set<string>>;
  seenFailed: Map<string, Set<string>>;
  pending: AwayEvent[];
}

export const PENDING_TTL_MS = 10 * 60_000;
const CLAIM_MAX_AGE_MS = 24 * 60 * 60_000;
const PRUNE_LIMIT = 100;

export const createAwayState = (): AwayState => ({
  primed: false,
  working: new Set(),
  seenAsked: new Map(),
  seenFailed: new Map(),
  pending: [],
});

/** Private state directory matching `src/drafts/store.ts`. */
export const awayStateDir = (agentDir: string) => join(agentDir, "desktop", "pi-command-center-away");

const remember = (map: Map<string, Set<string>>, key: string, value: string): boolean => {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  if (set.has(value)) return false;
  set.add(value);
  return true;
};

const forget = (map: Map<string, Set<string>>, key: string, value: string): void => {
  const set = map.get(key);
  if (!set) return;
  set.delete(value);
  if (set.size === 0) map.delete(key);
};

const isBusy = (s: SessionView) =>
  s.state !== "idle" || s.question !== null || s.activeSubagents > 0 || s.jobs.running.length > 0;

const askId = (s: SessionView) => (s.question ? askedOf(s) : `blocked:${s.turns ?? "u"}`);
const failId = (s: SessionView, why: string) => `${s.turns ?? "u"}:${why}`;

/** Records everything currently visible in cc so it is never announced after closing. When `claimDir` is given, also claims those events on disk so hidden sessions drop them. */
export function markSeen(state: AwayState, sessions: SessionView[], current: string | null, claimDir?: string): void {
  for (const s of sessions) {
    const key = sessionKey(s);
    if (s.inferred || s.unreachable) continue;
    const asking = needsYou(s);
    const why = failedOf(s);
    if (claimDir) {
      if (asking) claimNotice(claimDir, `ask:${key}:${askId(s)}`);
      else if (why) claimNotice(claimDir, `fail:${key}:${failId(s, why)}`);
    }
    if (key === current) continue;
    if (asking) remember(state.seenAsked, key, askId(s));
    if (why) remember(state.seenFailed, key, failId(s, why));
    if (isBusy(s)) state.working.add(key);
    else state.working.delete(key);
  }
  state.primed = true;
}

/** Compares a reading against `state` and returns newly happened events (needs-you and failed by default; finished is off, matching GPUI todoToasts). */
export function diffAway(state: AwayState, sessions: SessionView[], current: string | null): AwayEvent[] {
  if (!state.primed) {
    markSeen(state, sessions, current);
    return [];
  }
  const events: AwayEvent[] = [];
  for (const s of sessions) {
    const key = sessionKey(s);
    if (key === current || s.inferred || s.unreachable) continue;
    const name = nameOf(s);
    const asking = needsYou(s);
    const failure = failedOf(s);

    // Clear bare "blocked" once the session stops being blocked so a later bare block is told again.
    if (!(asking && !s.question)) {
      const seen = state.seenAsked.get(key);
      if (seen) for (const id of [...seen]) if (id.startsWith("blocked:")) seen.delete(id);
    }
    // Clear seen failures once the session works again so the same failure happening again is told again.
    if (s.state === "working" || s.state === "waiting") state.seenFailed.delete(key);

    if (asking) {
      const id = askId(s);
      if (remember(state.seenAsked, key, id)) {
        events.push({ key, id: `ask:${key}:${id}`, kind: "needs-you", name });
      }
    } else if (failure) {
      const id = failId(s, failure);
      if (remember(state.seenFailed, key, id)) {
        events.push({ key, id: `fail:${key}:${id}`, kind: "failed", name });
      }
    }
    if (isBusy(s)) state.working.add(key);
    else state.working.delete(key);
  }
  return events;
}

/** Drops pending events that are already over (question answered, session closed, or failure cleared). */
export function pruneOverPending(state: AwayState, sessions: SessionView[]): void {
  if (!state.pending.length) return;
  const byKey = new Map(sessions.map((s) => [sessionKey(s), s]));
  state.pending = state.pending.filter((e) => {
    const s = byKey.get(e.key);
    if (!s || s.unreachable) return false;
    if (e.kind === "needs-you") return needsYou(s) && e.id === `ask:${e.key}:${askId(s)}`;
    if (e.kind === "failed") {
      const why = failedOf(s);
      return why !== null && e.id === `fail:${e.key}:${failId(s, why)}`;
    }
    return false;
  });
}

/** Keeps pending events within TTL and returns the live queue. */
export function keepPending(state: AwayState, fresh: AwayEvent[], now: number): AwayEvent[] {
  const cutoff = now - PENDING_TTL_MS;
  state.pending = state.pending.filter((e) => (e.at ?? now) >= cutoff);
  const seen = new Set(state.pending.map((e) => e.id));
  for (const e of fresh) {
    if (!seen.has(e.id)) {
      state.pending.push({ ...e, at: now });
      seen.add(e.id);
    }
  }
  return state.pending;
}

/** Formats one or more away events into a single short chat notice. Never includes permission or message text. */
export function formatAwayNotice(events: AwayEvent[]): { text: string; level: "info" | "warning" } {
  if (events.length === 1) {
    const e = events[0]!;
    if (e.kind === "needs-you") return { text: `${e.name} needs you · /cc`, level: "warning" };
    if (e.kind === "failed") return { text: `${e.name} failed · /cc`, level: "warning" };
    return { text: `${e.name} finished · /cc`, level: "info" };
  }
  const level: "info" | "warning" = events.some((e) => e.kind !== "finished") ? "warning" : "info";
  const allSame = events.every((e) => e.kind === events[0]!.kind);
  if (allSame) {
    const kind = events[0]!.kind;
    if (kind === "needs-you") return { text: `${events.length} sessions need you · /cc`, level };
    if (kind === "failed") return { text: `${events.length} sessions failed · /cc`, level };
    return { text: `${events.length} sessions finished · /cc`, level };
  }
  return { text: `${events.length} updates in Command Center · /cc`, level };
}

/** Parses `herdr api snapshot` output and checks if `paneId` is the focused pane of the focused tab. */
export function parseHerdrFocused(stdout: string, paneId: string): boolean {
  try {
    const parsed = JSON.parse(stdout) as {
      result?: { snapshot?: { panes?: Array<{ pane_id?: string; tab_id?: string; focused?: boolean }>; tabs?: Array<{ tab_id?: string; focused?: boolean }> } };
    };
    const snapshot = parsed.result?.snapshot;
    const pane = snapshot?.panes?.find((p) => p.pane_id === paneId);
    if (!pane?.focused || !pane.tab_id) return false;
    const tab = snapshot?.tabs?.find((t) => t.tab_id === pane.tab_id);
    return tab?.focused === true;
  } catch {
    return false;
  }
}

/** Asynchronously asks Herdr whether `paneId` is the focused pane of the focused tab. Time-limited, never blocks the draw. */
export function checkHerdrFocused(paneId: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("herdr", ["api", "snapshot"], { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? false : parseHerdrFocused(stdout, paneId));
    });
  });
}

const focusFile = (dir: string) => join(dir, "focus.json");
const claimsDir = (dir: string) => join(dir, "claims");

export interface FocusRecord { sessionId: string; at: number }

export function recordFocus(dir: string, sessionId: string, at: number = Date.now()): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const target = focusFile(dir);
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ sessionId, at }), { mode: 0o600 });
    renameSync(tmp, target);
  } catch { /* Best-effort coordination. */ }
}

export function readFocus(dir: string): FocusRecord | null {
  try {
    const raw = JSON.parse(readFileSync(focusFile(dir), "utf8")) as Partial<FocusRecord>;
    if (typeof raw.sessionId === "string" && typeof raw.at === "number") return { sessionId: raw.sessionId, at: raw.at };
  } catch { /* Missing or unreadable. */ }
  return null;
}

/** Removes claim files older than 24 h, bounded to `PRUNE_LIMIT` entries per call. */
export function pruneClaims(dir: string, now: number = Date.now()): void {
  try {
    const base = claimsDir(dir);
    const entries = readdirSync(base);
    const cutoff = now - CLAIM_MAX_AGE_MS;
    for (const name of entries.slice(0, PRUNE_LIMIT)) {
      const path = join(base, name);
      try {
        if (statSync(path).mtimeMs < cutoff) unlinkSync(path);
      } catch { /* Gone or inaccessible. */ }
    }
  } catch { /* Missing or unreadable. */ }
}

const claimName = (eventId: string) => createHash("sha256").update(eventId).digest("hex").slice(0, 32);

/** Returns true when `eventId` already has a claim file on disk. */
export function isClaimed(dir: string, eventId: string): boolean {
  try {
    return existsSync(join(claimsDir(dir), claimName(eventId)));
  } catch {
    return false;
  }
}

/** Atomically claims `eventId` in `dir` so only one open Pi session per machine notifies for it. */
export function claimNotice(dir: string, eventId: string, at: number = Date.now()): boolean {
  try {
    const base = claimsDir(dir);
    mkdirSync(base, { recursive: true, mode: 0o700 });
    pruneClaims(dir, at);
    writeFileSync(join(base, claimName(eventId)), String(at), { flag: "wx", mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
