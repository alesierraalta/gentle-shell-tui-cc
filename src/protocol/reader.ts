import { isPaneId } from "../herdr/index.ts";
import { join } from "node:path";
import { sanitizeText } from "../shared/sanitize.ts";
import { NOTE_SCHEMA, notePath, privateChain, readSpooled, SPOOL_LIMITS } from "../answers/spool.ts";
import { capabilitiesOf } from "./actions.ts";
import { type Built, list, NO_CAPABILITIES, num, numOrNull, obj, type Obj, readFolder, text, textOrNull } from "./parse.ts";
import type { ActivityState, JobView, ProfilesView, QuestionContext, QuestionOption, QuestionPart, QuestionView, ReadResult, SessionView, SubagentView, TaskView, Pending } from "./types.ts";
import { FEED_LIMITS, FEED_SCHEMA, feedName, processGone, sessionsDir } from "./wire.ts";

export interface ReadOptions {
  /** Label stamped on every session; the feed itself carries no machine. */
  machine?: string;
  now?: number;
  staleMs?: number;
  maxBytes?: number;
  /** Replaces the process probe (tests). */
  processGone?: (pid: number) => boolean;
}

const STATES: readonly ActivityState[] = ["working", "waiting", "blocked", "idle"];
const FINISHED = ["completed", "failed", "cancelled", "timed_out"];

const INVISIBLE = /[\s\p{Default_Ignorable_Code_Point}\u2800]/u;
const ALLOWED_PROMPT_KINDS = new Set(["select", "confirm", "tool_permission", "permission"]);
const REMOTE_LABELS = new Set(["Allow once", "Deny"]);

export const validDigest = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 256 && !INVISIBLE.test(value) && sanitizeText(value, 256) === value;

/** What every terminal draws one column wide and in order, and nothing else looks like: ASCII and Western European letters. */
const PLAIN = /^[\t\n\x20-\x7e\u00a1\u00bf\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u00ff]+$/;

/** The command exactly as it will run, or null: any other character could hide, move or disguise part of what is approved. */
const fullActionText = (value: unknown): string | null => typeof value === "string" && PLAIN.test(value) && /\S/.test(value) ? value : null;

function validAllowedOptions(value: unknown, opts: QuestionOption[]): number[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const seen = new Set<number>();
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 0 || item >= opts.length || seen.has(item)) return null;
    if (!REMOTE_LABELS.has(opts[item]!.label)) return null;
    seen.add(item);
  }
  return [...seen];
}

/** Only ask tool questions (single choice, single part) or validated `tool_permission` prompts are answerable remotely. */
function answerable(
  kind: QuestionView["kind"],
  terminalOnly: boolean,
  toolCallId: string | null,
  parts: QuestionPart[],
  permission: { remoteKind?: "tool_permission"; digest?: string; actionText?: string; allowedOptions?: number[] },
): boolean {
  if (terminalOnly || toolCallId === null) return false;
  if (kind === "choice" || kind === "questionnaire") return parts.length === 1 && !parts[0]!.multi && parts[0]!.options.length >= 1;
  if (kind === "prompt") {
    return (
      permission.remoteKind === "tool_permission" &&
      permission.digest !== undefined &&
      permission.actionText !== undefined &&
      permission.allowedOptions !== undefined &&
      permission.allowedOptions.length > 0 &&
      parts.length === 1 &&
      !parts[0]!.multi &&
      parts[0]!.options.length >= 1
    );
  }
  return false;
}

function options(value: unknown): QuestionOption[] {
  return list(value, FEED_LIMITS.options).map((o) => {
    const preview = text(obj(o)?.preview, SPOOL_LIMITS.preview);
    return { label: text(obj(o)?.label), description: textOrNull(obj(o)?.description), ...(preview ? { preview } : {}) };
  });
}

function context(value: unknown): QuestionContext | undefined {
  const c = obj(value) ?? {};
  const say = (v: unknown) => text(v, FEED_LIMITS.question).trim() || null;
  const read = { happening: say(c.happening), done: say(c.done), risk: say(c.risk), recommendation: say(c.recommendation), ifUnanswered: say(c.ifUnanswered) };
  return Object.values(read).some((said) => said !== null) ? read : undefined;
}

function part(q: Obj): QuestionPart {
  const about = context(q.context);
  return { ...(about ? { context: about } : {}), question: text(q.question, FEED_LIMITS.question), header: textOrNull(q.header), options: options(q.options), multi: q.multi === true, custom: q.custom === true };
}

export function pendingOf(value: unknown): { pending?: Pending } {
  const { messages, compacting } = obj(value) ?? {};
  const pending = { ...(typeof messages === "boolean" ? { messages } : {}), ...(typeof compacting === "boolean" ? { compacting } : {}) };
  return Object.keys(pending).length ? { pending } : {};
}

const DIALOG_PROMPT_KINDS = new Set(["select", "confirm", "input", "editor"]);

/** An extension screen (menu, editor, overlay) published as a content-free prompt with no dialog id or tool. */
export function isEmptyScreenPrompt(value: unknown): boolean {
  const q = obj(value);
  if (!q || q.kind !== "prompt" || textOrNull(q.toolCallId, 256) !== null || textOrNull(q.tool, 256) !== null) return false;
  const promptKind = textOrNull(q.promptKind, 64);
  if (promptKind !== null && DIALOG_PROMPT_KINDS.has(promptKind)) return false;
  const rawParts = list(q.questions, FEED_LIMITS.questions);
  const parts = rawParts.length > 0 ? rawParts.map((p) => part(obj(p) ?? {})) : [part(q)];
  return parts.every((p) => p.question.trim() === "" && p.options.length === 0 && p.header === null && p.context === undefined);
}

export function questionView(value: unknown): QuestionView | null {
  const q = obj(value);
  if (!q) return null;
  if (isEmptyScreenPrompt(q)) return null;
  const kind = (["choice", "questionnaire", "prompt", "consent"] as const).find((k) => k === q.kind);
  if (!kind) return null;
  let parts = list(q.questions, FEED_LIMITS.questions).map((p) => part(obj(p) ?? {}));
  if (parts.length === 0) parts = [part(q)];
  const first = parts[0]!;
  const toolCallId = textOrNull(q.toolCallId, 256);
  const promptKind = textOrNull(q.promptKind, 64);
  const opened = typeof q.openedAt === "string" ? Date.parse(q.openedAt) : Number.NaN;
  const permKindOk = kind === "prompt" && q.remoteKind === "tool_permission" && (promptKind === null || ALLOWED_PROMPT_KINDS.has(promptKind));
  const digest = permKindOk && validDigest(q.digest) ? q.digest : undefined;
  const actionText = permKindOk ? fullActionText(q.actionText) ?? undefined : undefined;
  const allowedOptions = permKindOk ? validAllowedOptions(q.allowedOptions, first.options) ?? undefined : undefined;
  const candidate = permKindOk && digest !== undefined && actionText !== undefined && allowedOptions !== undefined
    ? { remoteKind: "tool_permission" as const, digest, actionText, allowedOptions }
    : {};
  const canAnswerRemotely = answerable(kind, q.terminalOnly !== false, toolCallId, parts, candidate);
  const permission = canAnswerRemotely ? candidate : {};
  return {
    kind, toolCallId, question: first.question, header: first.header, options: first.options, multi: first.multi, custom: first.custom,
    promptKind, parts,
    ...permission,
    answerable: canAnswerRemotely,
    openedAt: Number.isFinite(opened) ? opened : null,
  };
}

/**
 * Marks the waiting question the session itself offers to take in full, with the parts as it wrote them. A
 * session without the answer extension writes no note and reads as before.
 */
export function withAnswers(session: SessionView, agentDir: string | null): SessionView {
  const asked = session.question;
  // A tower-only session publishes only that it waits; anywhere else a question without an id is a permission.
  const towerPlaceholder = session.source === "tower" && asked?.toolCallId === null;
  if (agentDir === null || !asked || (!towerPlaceholder && (asked.kind === "consent" || asked.kind === "prompt" || asked.toolCallId === null)) || !privateChain(agentDir)) return session;
  const note = readSpooled(notePath(agentDir, session.id), SPOOL_LIMITS.noteBytes);
  const toolCallId = textOrNull(note?.toolCallId, 256);
  const pid = note?.pid;
  if (note?.schema !== NOTE_SCHEMA || toolCallId === null || (asked.toolCallId !== null && toolCallId !== asked.toolCallId) ||
    (session.pid !== null && pid !== session.pid) || processGone(pid)) return session;
  const parts = list(note.parts, FEED_LIMITS.questions).map((p) => part(obj(p) ?? {}));
  const first = parts[0];
  if (!first) return session;
  const { question, header, options: offered, multi, custom } = first;
  const kind = parts.length > 1 ? "questionnaire" : "choice";
  return { ...session, answersDir: agentDir, question: { ...asked, kind, toolCallId, question, header, options: offered, multi, custom, parts, full: true } };
}

export function job(value: unknown): JobView {
  const j = obj(value) ?? {};
  return { id: text(j.id), label: text(j.label), status: text(j.status) || "running", startedAt: num(j.startedAt), endedAt: numOrNull(j.endedAt), exitCode: numOrNull(j.exitCode) };
}

/** Spread into a session: no key at all for what is not a count. */
export const turnsOf = (value: unknown): { turns?: number } =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? { turns: value } : {};

function profilesView(value: unknown): ProfilesView | null {
  const p = obj(value);
  if (!p) return null;
  const items = list(p.items, FEED_LIMITS.profiles).flatMap((raw) => {
    const item = obj(raw) ?? {};
    const route = obj(item.orchestrator) ?? {};
    const name = text(item.name, 128);
    return name ? [{ name, about: [text(route.model), text(route.thinking), text(route.tier)].filter(Boolean).join(" · ") }] : [];
  });
  return { active: textOrNull(p.active, 128), default: textOrNull(p.default, 128), items, truncated: p.truncated === true };
}

function build(value: unknown, file: string, agentDir: string, o: Required<Pick<ReadOptions, "now" | "staleMs">> & ReadOptions): Built {
  const root = obj(value);
  if (!root) return { reason: "invalid" };
  if (root.schema !== FEED_SCHEMA) return { reason: "unsupported-schema" };
  const identity = obj(root.identity);
  const id = identity?.sessionId;
  const pid = identity?.pid;
  const updatedAt = typeof root.updatedAt === "string" ? Date.parse(root.updatedAt) : Number.NaN;
  // The id is also the inbox name: it must survive sanitizing unchanged, or the action would target another session.
  if (typeof id !== "string" || id === "" || sanitizeText(id, 4096) !== id || typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0 || !Number.isFinite(updatedAt)) return { reason: "invalid" };
  if (`${feedName(id)}.json` !== file) return { reason: "name-mismatch" };
  if ((o.processGone ?? processGone)(pid)) return { reason: "dead-process" };
  if (o.now - updatedAt > o.staleMs) return { reason: "stale" };

  const project = obj(root.project) ?? {};
  const model = obj(root.model) ?? {};
  const permission = obj(root.permission);
  const todo = obj(root.todo) ?? {};
  const progress = obj(todo.progress) ?? {};
  const agents = obj(root.agents);
  const jobs = obj(root.jobs);
  const activity = obj(root.activity) ?? {};

  const subagents: SubagentView[] = list(agents?.items, FEED_LIMITS.agents).map((a) => {
    const x = obj(a) ?? {};
    const spend = obj(x.spend) ?? {};
    const state = text(x.state);
    return { id: text(x.id), name: text(x.name), state, step: text(x.step), model: text(x.model), thinking: textOrNull(x.thinking), tokens: num(spend.tokens), cost: num(spend.cost), running: !FINISHED.includes(state) };
  });
  const tasks: TaskView[] = list(todo.items, FEED_LIMITS.todo).map((t) => {
    const x = obj(t) ?? {};
    return { id: Math.trunc(num(x.id)), title: text(x.title), state: text(x.state), note: textOrNull(x.note) };
  });

  const files = list(obj(root.changes)?.files, FEED_LIMITS.changes).flatMap((raw) => {
    const x = obj(raw) ?? {};
    const path = text(x.path, FEED_LIMITS.path);
    return path === "" || x.status === "deleted" ? [] : [path];
  });
  const session: SessionView = {
    files,
    id,
    name: textOrNull(identity?.sessionName),
    machine: o.machine === undefined ? null : sanitizeText(o.machine, 128) || null,
    source: "desktop",
    agentDir,
    hubDir: null,
    file: sanitizeText(file, 200),
    pid,
    mode: text(identity?.mode),
    herdr: isPaneId(obj(identity?.herdr)?.paneId) ? { paneId: obj(identity?.herdr)!.paneId as string } : null,
    project: { cwd: text(project.cwd, FEED_LIMITS.path), branch: textOrNull(project.branch), dirty: numOrNull(project.dirty) },
    model: { id: textOrNull(model.id), provider: textOrNull(model.provider), effort: textOrNull(model.effort) },
    permission: permission ? { mode: text(permission.mode), yolo: permission.yolo === true } : null,
    contextPercent: numOrNull(obj(root.context)?.percent),
    cost: num(obj(root.cost)?.total),
    ...turnsOf(obj(root.stats)?.turns),
    state: isEmptyScreenPrompt(root.pendingQuestion) && activity.state === "blocked" ? "idle" : STATES.find((s) => s === activity.state) ?? "idle",
    activityLabel: text(activity.label),
    phase: textOrNull(activity.phaseLabel) ?? textOrNull(activity.phase),
    blockedLabel: textOrNull(activity.blockedLabel),
    tasks: { items: tasks, done: Math.trunc(num(progress.done)), total: Math.trunc(num(progress.total)), open: Math.trunc(num(progress.open)), current: textOrNull(todo.current) },
    subagents,
    activeSubagents: Math.trunc(num(agents?.active, subagents.filter((a) => a.running).length)),
    jobs: { running: list(jobs?.running, FEED_LIMITS.jobs).map((j) => ({ ...job(j), status: "running" })), recent: list(jobs?.recent, FEED_LIMITS.jobs).map(job) },
    question: questionView(root.pendingQuestion),
    messages: [],
    notice: null,
    capabilities: obj(root.capabilities)?.sendImages === true ? { ...NO_CAPABILITIES, sendImages: true } : NO_CAPABILITIES,
    profiles: profilesView(root.profiles),
    updatedAt,
    ...pendingOf(root.pending),
  };
  return { session };
}

/** The desktop feed as published, capabilities not yet derived. */
export function readDesktopFeed(agentDir: string, options: ReadOptions = {}): ReadResult {
  const resolved = { ...options, now: options.now ?? Date.now(), staleMs: options.staleMs ?? FEED_LIMITS.staleMs };
  return readFolder([join(agentDir, "desktop"), sessionsDir(agentDir)], options.maxBytes ?? FEED_LIMITS.fileBytes, "desktop", (value, name) => build(value, name, agentDir, resolved));
}

/**
 * The live sessions published under `<agentDir>/desktop/sessions`. A file that cannot be trusted or used
 * becomes a `skipped` entry with a reason; nothing here throws.
 */
export function readSessions(agentDir: string, options: ReadOptions = {}): ReadResult {
  const { sessions, skipped } = readDesktopFeed(agentDir, options);
  const answered = sessions.map((s) => withAnswers(s, agentDir));
  return { sessions: answered.map((s) => ({ ...s, capabilities: capabilitiesOf(s) })), skipped };
}
