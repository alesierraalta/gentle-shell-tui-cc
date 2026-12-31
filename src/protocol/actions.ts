import { randomBytes, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { IMAGE_MIMES, type ImageMime } from "../attach/images.ts";
import { sanitizeText } from "../shared/sanitize.ts";
import { readPrivateFile, writeAtomically } from "./safe-file.ts";
import { type PartAnswer, partAnswers } from "../answers/question.ts";
import { notePath, NOTE_SCHEMA, privateChain, readSpooled, REPLY_SCHEMA, REQUEST_SCHEMA, sessionDir, SPOOL_LIMITS } from "../answers/spool.ts";
import { questionView, validDigest } from "./reader.ts";
import { readTowerHub } from "./tower.ts";
import type { Capabilities, SessionView } from "./types.ts";
import { ACTION_LIMITS, ACTION_SCHEMA, FEED_LIMITS, feedName, inboxDir, outboxDir, OWNER_FILE, ownedByUser, processGone, RESULT_SCHEMA, sessionsDir, TOWER_LIMITS, towerId, towerInboxDir } from "./wire.ts";

/** An image file as the publisher takes it: absolute, private to its owner, of the type it says. */
export interface ImageRef { path: string; mimeType: ImageMime }

export type ActionRequest =
  /** `images` only for a session with `capabilities.sendImages`. */
  | { kind: "send_prompt"; text: string; images?: ImageRef[] }
  /** Exactly one of `option` (index into the question's options) or `text`. Always sent as an answer through the session. */
  | { kind: "answer_question"; toolCallId: string; option?: number; text?: string; digest?: string }
  /**
   * The whole of an open `ask_user_question` whose `question.full` is set: one answer per part, in order. Goes
   * through this package's own inbox, which the asking session serves.
   */
  | { kind: "answer_questions"; toolCallId: string; answers: PartAnswer[] }
  | { kind: "cancel_subagent"; id: string }
  | { kind: "abort_turn" }
  /** The session's "use in this session"; `confirmation` is the token it asked back. */
  | { kind: "apply_profile"; name: string; confirmation?: string };

export type ActionOutcome =
  | { status: "accepted"; data: Record<string, unknown> }
  /** The request was refused: by the session (its own code), or locally when the protocol would refuse it (`invalid_action`, `too_large`). */
  | { status: "rejected"; code: string; message: string }
  /** No answer in time. `retracted`: the unread action was taken back, so it will not run later; false means the session may still have run it. */
  | { status: "timeout"; retracted: boolean }
  /** Nobody can serve this action for the session (session gone, no channel for it). Nothing was written. */
  | { status: "unavailable"; reason: string }
  /**
   * Tower channel only, which publishes no per-action result. `consumed`: the session took the action from its
   * inbox; how it went shows only in the session's `notice` or its conversation. `queued`: still in the inbox
   * when the wait ended; the session runs it when it next reads its inbox.
   */
  | { status: "consumed" }
  | { status: "queued" };

/** A session as read: the desktop channel is used while its inbox is live, else the tower one. */
export interface ActionTarget { id: string; agentDir?: string | null; hubDir?: string | null; answersDir?: string | null; capabilities?: Pick<Capabilities, "sendImages"> }

export interface SendOptions {
  timeoutMs?: number;
  pollMs?: number;
  /**
   * Stops the waiting early (the caller closes), never the action: once written it stays for the session, which
   * drops one older than a minute (desktop) or runs it when it next reads its inbox (tower). The outcome says so.
   */
  signal?: AbortSignal;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_MS = 50;

const rejected = (code: string, message: string): ActionOutcome => ({ status: "rejected", code, message });
const invalid = (message: string) => rejected("invalid_action", message);
const nonEmpty = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** Mirrors `argsValid` of the source inbox, so a request it would refuse never reaches the disk. */
function toWire(request: Exclude<ActionRequest, { kind: "answer_questions" }>): { kind: string; args: Record<string, unknown> } | ActionOutcome {
  switch (request.kind) {
    case "abort_turn":
      return { kind: "abort_turn", args: {} };
    case "apply_profile": {
      const { name, confirmation } = request;
      if (!nonEmpty(name, 128) || (confirmation !== undefined && !nonEmpty(confirmation, 128))) return invalid("A profile name of at most 128 characters is required");
      return { kind: "apply_profile", args: { name, ...(confirmation === undefined ? {} : { confirmation }) } };
    }
    case "cancel_subagent":
      return nonEmpty(request.id, 256) ? { kind: "cancel_subagent", args: { id: request.id } } : invalid("A subagent id is required");
    case "send_prompt": {
      const text = typeof request.text === "string" ? request.text.replace(/\r\n/g, "\n") : "";
      if (!nonEmpty(text, ACTION_LIMITS.prompt) || text.trim() === "") return invalid(`A prompt is 1 to ${ACTION_LIMITS.prompt} characters`);
      if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) return invalid("A prompt cannot hold control characters");
      const { images } = request;
      if (images === undefined) return { kind: "send_prompt", args: { text } };
      if (!Array.isArray(images) || images.length === 0 || !images.every((i) => typeof i?.path === "string" && isAbsolute(i.path) && IMAGE_MIMES.includes(i.mimeType))) return invalid("An image needs an absolute path and a PNG, JPEG, GIF or WebP type");
      return { kind: "send_prompt", args: { text, images: images.map(({ path, mimeType }) => ({ path, mimeType })) } };
    }
    case "answer_question": {
      if (!nonEmpty(request.toolCallId, 256)) return invalid("A question id is required");
      if (request.digest !== undefined && !validDigest(request.digest)) return invalid("A valid digest is required");
      const hasOption = request.option !== undefined;
      if (request.toolCallId.startsWith("dialog-")) {
        if (!validDigest(request.digest) || !hasOption || request.text !== undefined) {
          return rejected("answer_in_terminal", "Answer this permission or dialog in that session's terminal");
        }
      }
      if (hasOption === (request.text !== undefined)) return invalid("Give either an option or a text answer");
      if (hasOption) {
        const option = request.option;
        if (!Number.isInteger(option) || option! < 0 || option! >= 64) return invalid("No such option");
        return { kind: "answer_question", args: { toolCallId: request.toolCallId, option, via: "session", ...(request.digest === undefined ? {} : { digest: request.digest }) } };
      }
      if (!nonEmpty(request.text, ACTION_LIMITS.text) || /[\u0000-\u001f\u007f]/.test(request.text)) return invalid(`A typed answer is 1 to ${ACTION_LIMITS.text} characters on one line`);
      return { kind: "answer_question", args: { toolCallId: request.toolCallId, text: request.text, via: "session", ...(request.digest === undefined ? {} : { digest: request.digest }) } };
    }
  }
}

function privateDirectory(path: string): boolean {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink() && ownedByUser(stat);
  } catch { return false; }
}

/** Why nobody can serve this session's inbox, or undefined when a live owner is there. */
function inboxProblem(inbox: string, outbox: string): string | undefined {
  if (!privateDirectory(inbox) || !privateDirectory(outbox)) return "The session has no action inbox";
  const marker = readPrivateFile(join(inbox, OWNER_FILE), 4096);
  if (!marker.ok) return "The session's inbox has no owner";
  let pid: unknown;
  try { pid = (JSON.parse(marker.text) as { pid?: unknown } | null)?.pid; } catch { return "The session's inbox has no owner"; }
  if (typeof pid !== "number") return "The session's inbox has no owner";
  return processGone(pid) ? "The session has ended" : undefined;
}

export const CLEAN_DATA_ARRAY_LIMIT = 64;

export function cleanData(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return sanitizeText(value, ACTION_LIMITS.text);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (depth >= 3) return undefined;
  if (Array.isArray(value)) return value.slice(0, CLEAN_DATA_ARRAY_LIMIT).map((v) => cleanData(v, depth + 1));
  if (typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).slice(0, CLEAN_DATA_ARRAY_LIMIT).map(([k, v]) => [sanitizeText(k, 64), cleanData(v, depth + 1)]));
  }
  return undefined;
}

function readResult(outbox: string, id: string, sessionId: string): ActionOutcome | undefined {
  const path = join(outbox, `${id}.json`);
  const read = readPrivateFile(path, ACTION_LIMITS.resultBytes);
  if (!read.ok) return undefined;
  let value: Record<string, unknown> | null;
  try { value = JSON.parse(read.text) as Record<string, unknown> | null; } catch { return undefined; }
  if (!value || typeof value !== "object" || value.schema !== RESULT_SCHEMA || value.id !== id || value.sessionId !== sessionId || typeof value.ok !== "boolean") return undefined;
  try { unlinkSync(path); } catch { /* the owner prunes leftovers */ }
  if (value.ok) return { status: "accepted", data: (cleanData(value.data ?? {}) as Record<string, unknown>) ?? {} };
  const error = (value.error ?? {}) as { code?: unknown; message?: unknown };
  return rejected(sanitizeText(error.code, 64) || "rejected", sanitizeText(error.message, 500));
}

/** Resolves after `ms`, or at once when `signal` aborts; either way no timer or listener is left. */
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  if (signal?.aborted) { resolve(); return; }
  const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
  const timer = setTimeout(done, ms);
  signal?.addEventListener("abort", done, { once: true });
});

const desktopProblem = (agentDir: string | null | undefined, id: string) =>
  agentDir ? inboxProblem(inboxDir(agentDir, id), outboxDir(agentDir, id)) : "The session has no action inbox";

/** What the session's live channels let a client ask now. `sendAction` routes by the same rules. */
export function capabilitiesOf(session: Pick<SessionView, "id" | "agentDir" | "hubDir" | "question" | "subagents" | "profiles"> & { capabilities?: Capabilities }): Capabilities {
  const desktop = desktopProblem(session.agentDir, session.id) === undefined;
  // A tower session is only read while its publisher lives, and that publisher drains its inbox.
  const any = desktop || session.hubDir !== null;
  return {
    sendMessage: any,
    answerQuestion: desktop && session.question?.answerable === true,
    ...(session.question?.full ? { answerFull: true } : {}),
    cancelSubagent: any && session.subagents.some((a) => a.running),
    abortTurn: desktop,
    // What the publisher announced; the reader keeps it until here.
    ...(desktop && session.capabilities?.sendImages ? { sendImages: true } : {}),
    ...(desktop && session.profiles?.items.length ? { applyProfile: true } : {}),
  };
}

let towerSequence = 0;

/** Queues the action the way gentle-pi's writeTowerAction does, then watches for the session to take it. */
async function sendTower(hubDir: string, sessionId: string, action: Record<string, unknown>, options: SendOptions): Promise<ActionOutcome> {
  if (!towerId(sessionId) || !readTowerHub(hubDir).sessions.some((s) => s.id === sessionId)) return { status: "unavailable", reason: "The session has ended" };
  const body = JSON.stringify(action);
  if (Buffer.byteLength(body) > TOWER_LIMITS.actionBytes) return rejected("too_large", "Action too large");
  const inbox = towerInboxDir(hubDir, sessionId);
  const name = `${Date.now().toString().padStart(15, "0")}-${String(towerSequence++ % 1e6).padStart(6, "0")}-${randomBytes(6).toString("hex")}`;
  try {
    mkdirSync(inbox, { recursive: true, mode: 0o700 });
    if (!privateDirectory(dirname(inbox)) || !privateDirectory(inbox)) return { status: "unavailable", reason: "The session's inbox is not private" };
    writeAtomically(inbox, name, body);
  } catch {
    return { status: "unavailable", reason: "The session's inbox cannot be written" };
  }
  const path = join(inbox, `${name}.json`);
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  for (;;) {
    try { lstatSync(path); } catch { return { status: "consumed" }; }
    if (Date.now() >= deadline || options.signal?.aborted) return { status: "queued" };
    await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())), options.signal);
  }
}

/** Waits for the answer to the request at `path`, taking it back when none comes. */
async function awaitResult(path: string, result: () => ActionOutcome | undefined, options: SendOptions): Promise<ActionOutcome> {
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  for (;;) {
    const outcome = result();
    if (outcome) return outcome;
    if (options.signal?.aborted) return { status: "timeout", retracted: false };
    if (Date.now() >= deadline) break;
    await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())), options.signal);
  }
  let retracted = false;
  try { unlinkSync(path); retracted = true; } catch { /* consumed already: its fate is unknown */ }
  return { status: "timeout", retracted };
}

function readReply(path: string, id: string): ActionOutcome | undefined {
  const value = readSpooled(path, SPOOL_LIMITS.replyBytes);
  if (!value || value.schema !== REPLY_SCHEMA || value.id !== id || typeof value.ok !== "boolean") return undefined;
  try { unlinkSync(path); } catch { /* the session clears its folder */ }
  return value.ok ? { status: "accepted", data: {} } : rejected(sanitizeText(value.code, 64) || "rejected", sanitizeText(value.message, 500));
}

async function sendAnswers(target: ActionTarget, request: Extract<ActionRequest, { kind: "answer_questions" }>, options: SendOptions): Promise<ActionOutcome> {
  const answers = partAnswers(request.answers);
  if (!nonEmpty(request.toolCallId, 256) || !answers) return invalid("Give one answer for each part of the question");
  const root = target.answersDir ?? target.agentDir;
  if (!root) return { status: "unavailable", reason: "Answer this question in the session's own terminal" };
  const gone: ActionOutcome = { status: "unavailable", reason: "The question is no longer open" };
  if (!privateChain(root)) return gone;
  const note = readSpooled(notePath(root, target.id), SPOOL_LIMITS.noteBytes);
  if (note?.schema !== NOTE_SCHEMA || note.toolCallId !== request.toolCallId) return gone;
  if (processGone(note.pid)) return { status: "unavailable", reason: "The session has ended" };
  const dir = sessionDir(root, target.id);
  const session = basename(dir);
  if (!privateChain(root, [session, "inbox"]) || !privateChain(root, [session, "outbox"])) return { status: "unavailable", reason: "The session's inbox is not private" };
  const id = randomUUID();
  const body = JSON.stringify({ schema: REQUEST_SCHEMA, id, sessionId: target.id, toolCallId: request.toolCallId, answers, createdAt: new Date().toISOString() });
  if (Buffer.byteLength(body) > SPOOL_LIMITS.requestBytes) return rejected("too_large", "Answer too large");
  try {
    writeAtomically(join(dir, "inbox"), id, `${body}\n`);
  } catch {
    return { status: "unavailable", reason: "The session's inbox cannot be written" };
  }
  return awaitResult(join(dir, "inbox", `${id}.json`), () => readReply(join(dir, "outbox", `${id}.json`), id), options);
}

/**
 * Asks a live session to act and waits for its answer. Never throws: every failure is an outcome.
 * The action is written the way the session's inbox reads it; nothing is sent without the caller's explicit call.
 * The desktop inbox is used while it is live; otherwise a tower session gets messages and helper cancels.
 */
export async function sendAction(target: ActionTarget, request: ActionRequest, options: SendOptions = {}): Promise<ActionOutcome> {
  if (request.kind === "answer_questions") return sendAnswers(target, request, options);
  const wire = toWire(request);
  if ("status" in wire) return wire;
  const images = "images" in wire.args;
  if (images && target.capabilities?.sendImages !== true) return rejected("unsupported", "This session can't take images");
  const problem = desktopProblem(target.agentDir, target.id);
  if (problem) {
    // The tower carries text only.
    if (!target.hubDir || images) return { status: "unavailable", reason: problem };
    switch (wire.kind) {
      case "send_prompt":
        return sendTower(target.hubDir, target.id, { type: "message", sessionId: target.id, text: (wire.args.text as string).trim() }, options);
      case "cancel_subagent":
        if (!towerId(wire.args.id)) return invalid("No such subagent");
        return sendTower(target.hubDir, target.id, { type: "cancel-helper", sessionId: target.id, helperId: wire.args.id }, options);
      case "answer_question":
        return { status: "unavailable", reason: "Answer this question in the session's own terminal" };
      case "apply_profile":
        return { status: "unavailable", reason: "This session's profile cannot be changed from here" };
      default:
        return { status: "unavailable", reason: "This session cannot stop a turn from here" };
    }
  }
  if (wire.kind === "answer_question" && request.kind === "answer_question") {
    const isDialog = request.toolCallId.startsWith("dialog-");
    const needsDigestCheck = isDialog || request.digest !== undefined;
    const snap = readPrivateFile(join(sessionsDir(target.agentDir!), `${feedName(target.id)}.json`), FEED_LIMITS.fileBytes);
    const refuseDialog = () => rejected("answer_in_terminal", "Answer this permission or dialog in that session's terminal");
    if (!snap.ok) {
      if (needsDigestCheck) return refuseDialog();
    } else {
      let pending: unknown;
      let parsed = false;
      try {
        pending = (JSON.parse(snap.text) as { pendingQuestion?: unknown } | null)?.pendingQuestion;
        parsed = true;
      } catch {
        if (needsDigestCheck) return refuseDialog();
      }
      if (parsed) {
        const live = questionView(pending);
        // Words only: what is refused stays the same.
        const refuse = () => {
          const now = pending as { toolCallId?: unknown; digest?: unknown } | null | undefined;
          if (!now) return rejected("question_changed", "This question is no longer waiting for an answer. Nothing was sent.");
          if (now.toolCallId !== request.toolCallId || (request.digest !== undefined && now.digest !== request.digest))
            return rejected("question_changed", "This question is no longer waiting: it asks something else now. Nothing was sent.");
          return refuseDialog();
        };
        if (isDialog) {
          if (
            !live ||
            live.kind !== "prompt" ||
            live.toolCallId !== request.toolCallId ||
            live.remoteKind !== "tool_permission" ||
            !live.answerable ||
            !validDigest(request.digest) ||
            request.digest !== live.digest ||
            request.option === undefined ||
            !live.allowedOptions?.includes(request.option)
          ) {
            return refuse();
          }
        } else if (needsDigestCheck || (pending && live?.kind !== "choice" && live?.kind !== "questionnaire")) {
          const permMatch =
            live?.kind === "prompt" &&
            live.toolCallId === request.toolCallId &&
            live.remoteKind === "tool_permission" &&
            live.answerable &&
            validDigest(request.digest) &&
            request.digest === live.digest &&
            request.option !== undefined &&
            live.allowedOptions?.includes(request.option);
          if (!permMatch) return refuse();
        }
      }
    }
  }
  const inbox = inboxDir(target.agentDir!, target.id);
  const outbox = outboxDir(target.agentDir!, target.id);

  const id = randomUUID();
  const body = JSON.stringify({ schema: ACTION_SCHEMA, id, sessionId: target.id, kind: wire.kind, args: wire.args, createdAt: new Date().toISOString() });
  if (Buffer.byteLength(body) > ACTION_LIMITS.bytes) return rejected("too_large", "Action too large");
  try {
    writeAtomically(inbox, id, `${body}\n`);
  } catch {
    return { status: "unavailable", reason: "The session's inbox cannot be written" };
  }

  return awaitResult(join(inbox, `${id}.json`), () => readResult(outbox, id, target.id), options);
}
