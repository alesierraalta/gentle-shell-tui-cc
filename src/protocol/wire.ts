// Wire constants of gentle-pi's desktop feed v1, mirrored from lib/desktop-feed*.ts (read-only reference).
// The format is owned by gentle-pi; nothing here imports it.
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const FEED_SCHEMA = "gentle-shell.desktop-feed/v1";
export const ACTION_SCHEMA = "gentle-shell.desktop-action/v1";
export const RESULT_SCHEMA = "gentle-shell.desktop-action-result/v1";
/** Marker the inbox owner writes (`{ pid }`) so a client can tell a live inbox from a leftover. */
export const OWNER_FILE = ".owner";

export const FEED_LIMITS = {
  /** The source's own sweep treats a larger snapshot as foreign. */
  fileBytes: 2 * 1024 * 1024,
  entries: 256,
  /** The source sweep drops a snapshot a day without update. */
  staleMs: 24 * 60 * 60 * 1000,
  text: 500,
  question: 2000,
  path: 4096,
  changes: 200,
  todo: 100,
  agents: 50,
  jobs: 50,
  questions: 4,
  options: 10,
  profiles: 20,
} as const;

export const ACTION_LIMITS = {
  /** Largest action file the inbox reads. */
  bytes: 16 * 1024,
  /** Free-text answer. */
  text: 2_000,
  prompt: 4_000,
  /** Largest outbox answer read: the source bounds `data` at 4 KiB, plus its envelope. */
  resultBytes: 16 * 1024,
} as const;

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const SAFE_ACTION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The session's name on disk: the id when it is a plain name, else its SHA-256 (never escapes a folder). */
export function feedName(sessionId: string): string {
  return SAFE_ID.test(sessionId) ? sessionId : createHash("sha256").update(sessionId).digest("hex");
}

export const sessionsDir = (agentDir: string) => join(agentDir, "desktop", "sessions");
export const inboxDir = (agentDir: string, sessionId: string) => join(agentDir, "desktop", "inbox", feedName(sessionId));
export const outboxDir = (agentDir: string, sessionId: string) => join(agentDir, "desktop", "outbox", feedName(sessionId));

/** Only ESRCH proves a recorded publisher dead; EPERM means it is alive under another account. */
export function processGone(pid: unknown): boolean {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
  return false;
}

// ---- Gentle Tower hub, mirrored from lib/tower-hub.ts, lib/tower-actions.ts and lib/tower-snapshot.ts ----

export const TOWER_VERSION = 1;

export const TOWER_LIMITS = {
  /** The hub refuses a larger snapshot (TOWER_SNAPSHOT_MAX_BYTES). */
  fileBytes: 64 * 1024,
  /** The session drops a larger action file unread (TOWER_ACTION_MAX_BYTES). */
  actionBytes: 8 * 1024,
  message: 4000,
  chatTurns: 12,
  chatText: 1200,
  todos: 200,
  subagents: 40,
} as const;

/** Helper states the tower server shows as live. */
export const TOWER_LIVE_HELPER = ["queued", "running", "waiting"] as const;

const TOWER_ID = /^[A-Za-z0-9._-]{1,128}$/;
/** The tower's session and helper id rule; it also keeps an inbox path inside its folder. */
export const towerId = (v: unknown): v is string => typeof v === "string" && TOWER_ID.test(v) && !v.startsWith(".");

/** `GENTLE_TOWER_HOME` overrides the hub, as in gentle-pi; an empty value falls back to the default. */
export function towerHubDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return env.GENTLE_TOWER_HOME || join(home, ".gentle-shell", "tower", "sessions");
}

export const towerInboxDir = (hubDir: string, sessionId: string) => join(dirname(hubDir), "inbox", sessionId);

// ---- Pi session transcripts, mirrored from Pi's core/session-manager.js and gentle-pi's extensions/gentle-agents.ts ----

export const PEER_MESSAGE_TYPE = "gentle-agents.orchestrator-message";
export const SUBAGENT_RESULT_TYPE = "gentle-agents.result";
export const SUBAGENT_MESSAGE_TYPE = "gentle-agents.message";

export const TRANSCRIPT_LIMITS = {
  /** Most bytes read of one transcript at once: its tail first, then what was appended. */
  tailBytes: 1024 * 1024,
  /** Most bytes read of all transcripts in one pass; the rest waits for the next pass. */
  readBytes: 8 * 1024 * 1024,
  /** Latest messages kept per transcript. */
  messages: 50,
  text: 2000,
  /** Most kept of what goes between a session and a subagent (GPUI's LETTER_MOST). */
  letter: 160,
  /** How long an unfinished turn at the end of a transcript is still taken as work in progress. */
  workingMs: 5 * 60 * 1000,
} as const;

/** Where Pi keeps the transcripts of a folder when no session directory is configured. */
export const transcriptDir = (agentDir: string, cwd: string) => join(agentDir, "sessions", `--${resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`);

export const ownedByUser =(stat: { uid: number }) => process.platform === "win32" || stat.uid === process.getuid?.();
