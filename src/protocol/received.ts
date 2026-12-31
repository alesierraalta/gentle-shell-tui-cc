// A `ReadResult` sent by another machine is untrusted input: it is rebuilt field by field with the rules and
// limits of the local readers. Paths of that machine are dropped; pid and Herdr pane id are validated for remote focus.
import { isPaneId } from "../herdr/index.ts";
import { sanitizeText } from "../shared/sanitize.ts";
import { list, num, numOrNull, obj, text, textOrNull } from "./parse.ts";
import { reasonOf } from "./letters.ts";
import { isEmptyScreenPrompt, job, pendingOf, questionView, turnsOf } from "./reader.ts";
import { type ActivityState, type MessageView, NOTICE_LIMITS, type NoticeRecipient, type NoticeView, OUTCOME_LIMITS, type PartyView, type QuestionView, RECENT_LIMITS, type RecentView, type SessionView, type SkippedFile, type StepView, type SubagentLetter } from "./types.ts";
import { FEED_LIMITS, TOWER_LIMITS, TRANSCRIPT_LIMITS } from "./wire.ts";

const RECEIVED_LIMITS = { sessions: 2 * FEED_LIMITS.entries, messages: 200 } as const;

const STATES: readonly ActivityState[] = ["working", "waiting", "blocked", "idle", "unknown"];
const LETTERS: readonly SubagentLetter["kind"][] = ["task", "message", "reply", "query", "result", "failure"];
const SKIPS: readonly SkippedFile["reason"][] = ["unsafe-directory", "unsafe-file", "unreadable", "too-large", "corrupt", "invalid", "unsupported-schema", "name-mismatch", "dead-process", "stale", "over-limit"];

/** An id is also the target of an action: it must survive sanitizing unchanged. */
const idOf = (v: unknown, max = 4096) => (typeof v === "string" && v !== "" && !/[\t\n]/.test(v) && sanitizeText(v, max) === v ? v : null);

/** `shift` moves the other machine's clock onto this one. */
type Shift = (at: number) => number;

function party(value: unknown, machine: string): PartyView {
  const p = obj(value) ?? {};
  const sessionId = idOf(p.sessionId, 256);
  const host = textOrNull(p.host, 64);
  const activation = idOf(p.activation, 256);
  return { sessionId, label: textOrNull(p.label, 120), ...(sessionId === null ? {} : { machine }), ...(host === null ? {} : { host }), ...(activation === null ? {} : { activation }) };
}

function message(value: unknown, machine: string, shift: Shift): MessageView[] {
  const m = obj(value);
  if (!m) return [];
  const at = typeof m.at === "number" && Number.isFinite(m.at) && m.at !== 0 ? shift(m.at) : numOrNull(m.at);
  if (m.from === "user" || m.from === "agent") return [{ from: m.from, to: null, text: text(m.text, TOWER_LIMITS.chatText), at }];
  if (!obj(m.from) || !obj(m.to)) return [];
  const letter = obj(m.subagent);
  const kind = LETTERS.find((k) => k === letter?.kind);
  return [{
    from: party(m.from, machine), to: party(m.to, machine), text: text(m.text, TRANSCRIPT_LIMITS.text), at,
    ...(idOf(m.id, 256) === null ? {} : { id: idOf(m.id, 256)! }), ...(m.sent === true ? { sent: true } : {}), ...(m.ssh === true ? { ssh: true } : {}),
    ...(letter && kind ? { subagent: { kind, direction: letter.direction === "to" ? "to" as const : "from" as const, taskId: textOrNull(letter.taskId, 256) } } : {}),
  }];
}

/** A notice over these limits or with a row that cannot be read is left out: part of it would read as all of it. */
function told(value: unknown): NoticeView | undefined {
  const n = obj(value);
  const calls = n?.calls;
  const rows = n?.recipients;
  if (!Array.isArray(calls) || !Array.isArray(rows) || calls.length > NOTICE_LIMITS.calls || !rows.length || rows.length > NOTICE_LIMITS.rows) return undefined;
  const ids = calls.flatMap((call) => idOf(call, 256) ?? []);
  const recipients = rows.flatMap((raw): NoticeRecipient[] => {
    const x = obj(raw);
    const address = idOf(x?.address, 256);
    const state = (["sent", "failed", "answered"] as const).find((s) => s === x?.state);
    if (!x || address === null || !state) return [];
    const host = textOrNull(x.host, 64);
    const answers = list(x.answers, NOTICE_LIMITS.answers).flatMap((at) => (typeof at === "number" && Number.isInteger(at) && at >= 0 ? [at] : []));
    return [{
      address, label: textOrNull(x.label, 120), ...(host === null ? {} : { host }), text: text(x.text, NOTICE_LIMITS.text), state,
      ...(typeof x.answer === "string" ? { answer: text(x.answer, NOTICE_LIMITS.text) } : {}), ...(answers.length ? { answers } : {}),
    }];
  });
  return ids.length === calls.length && recipients.length === rows.length ? { calls: ids, recipients } : undefined;
}

function question(value: unknown, shift: Shift): QuestionView | null {
  const q = obj(value);
  if (!q) return null;
  const opened = typeof q.openedAt === "number" ? new Date(shift(q.openedAt)) : undefined;
  const built = questionView({ ...q, questions: q.parts, terminalOnly: q.answerable !== true, openedAt: opened && Number.isFinite(opened.getTime()) ? opened.toISOString() : undefined });
  return built && q.full === true && built.toolCallId !== null && (built.kind === "choice" || built.kind === "questionnaire") ? { ...built, full: true } : built;
}

function recent(value: unknown, shift: Shift): RecentView | undefined {
  const r = obj(value);
  if (!r) return undefined;
  const asked = text(r.asked, RECENT_LIMITS.asked).trim();
  const steps = list(r.steps, RECENT_LIMITS.steps).flatMap((raw): StepView[] => {
    const x = obj(raw);
    const id = text(x?.id, RECENT_LIMITS.id);
    const line = text(x?.text, RECENT_LIMITS.step).trim();
    const state = (["running", "done", "failed"] as const).find((s) => s === x?.state);
    return id && line && state ? [{ id, text: line, state }] : [];
  });
  const at = numOrNull(r.askedAt);
  return { ...(asked ? { asked, ...(at === null ? {} : { askedAt: shift(at) }) } : {}), ...(steps.length ? { steps } : {}), ...(r.failed === true ? { failed: true } : {}) };
}

function details(x: Record<string, unknown>) {
  const read = (["asked", "result", "failure"] as const).flatMap((key) => {
    const said = text(x[key], OUTCOME_LIMITS.detail).trim();
    return said ? [[key, said] as const] : [];
  });
  return Object.fromEntries(read);
}

function session(value: unknown, machine: string, shift: Shift): SessionView | undefined {
  const s = obj(value);
  const id = idOf(s?.id);
  if (!s || id === null || typeof s.updatedAt !== "number" || !Number.isFinite(s.updatedAt)) return undefined;
  const project = obj(s.project) ?? {};
  const model = obj(s.model) ?? {};
  const permission = obj(s.permission);
  const tasks = obj(s.tasks) ?? {};
  const jobs = obj(s.jobs) ?? {};
  const notice = obj(s.notice);
  const can = obj(s.capabilities) ?? {};
  const said = obj(s.said);
  const subagents = list(s.subagents, FEED_LIMITS.agents).map((a) => {
    const x = obj(a) ?? {};
    return { id: text(x.id), name: text(x.name), state: text(x.state), step: text(x.step), model: text(x.model), thinking: textOrNull(x.thinking), tokens: num(x.tokens), cost: num(x.cost), running: x.running === true, ...details(x) };
  });
  const asked = question(s.question, shift);
  const lately = recent(s.recent, shift);
  const last = told(s.told);
  const activation = idOf(s.activation, 256);
  const failure = reasonOf(s.failure);
  const moved = (j: unknown) => {
    const read = job(j);
    return { ...read, startedAt: read.startedAt && shift(read.startedAt), endedAt: read.endedAt && shift(read.endedAt) };
  };
  return {
    id,
    name: textOrNull(s.name),
    machine,
    source: s.source === "tower" || s.source === "both" ? s.source : "desktop",
    agentDir: null,
    hubDir: null,
    file: text(s.file, 200),
    pid: typeof s.pid === "number" && Number.isInteger(s.pid) && s.pid > 0 && s.pid <= 0x7fffffff ? s.pid : null,
    mode: text(s.mode),
    herdr: isPaneId(obj(s.herdr)?.paneId) ? { paneId: obj(s.herdr)!.paneId as string } : null,
    project: { cwd: text(project.cwd, FEED_LIMITS.path), branch: textOrNull(project.branch), dirty: numOrNull(project.dirty) },
    model: { id: textOrNull(model.id), provider: textOrNull(model.provider), effort: textOrNull(model.effort) },
    permission: permission ? { mode: text(permission.mode), yolo: permission.yolo === true } : null,
    contextPercent: numOrNull(s.contextPercent),
    cost: num(s.cost),
    ...turnsOf(s.turns),
    state: isEmptyScreenPrompt(s.question) && s.state === "blocked" ? "idle" : STATES.find((x) => x === s.state) ?? "idle",
    activityLabel: text(s.activityLabel),
    phase: textOrNull(s.phase),
    blockedLabel: textOrNull(s.blockedLabel),
    tasks: {
      items: list(tasks.items, TOWER_LIMITS.todos).map((t) => {
        const x = obj(t) ?? {};
        return { id: Math.trunc(num(x.id)), title: text(x.title), state: text(x.state), note: textOrNull(x.note) };
      }),
      done: Math.trunc(num(tasks.done)), total: Math.trunc(num(tasks.total)), open: Math.trunc(num(tasks.open)), current: textOrNull(tasks.current),
    },
    subagents,
    activeSubagents: Math.trunc(num(s.activeSubagents)),
    jobs: { running: list(jobs.running, FEED_LIMITS.jobs).map(moved), recent: list(jobs.recent, FEED_LIMITS.jobs).map(moved) },
    question: asked,
    messages: list(s.messages, RECEIVED_LIMITS.messages).flatMap((m) => message(m, machine, shift)),
    notice: notice && typeof notice.ok === "boolean" ? { text: text(notice.text), ok: notice.ok, at: shift(num(notice.at)) } : null,
    // Profiles cannot be applied from another machine, so neither they nor the capability travel on.
    capabilities: {
      sendMessage: can.sendMessage === true,
      answerQuestion: can.answerQuestion === true && asked?.answerable === true,
      cancelSubagent: can.cancelSubagent === true && subagents.some((a) => a.running),
      abortTurn: can.abortTurn === true,
      ...(can.sendImages === true && can.sendMessage === true ? { sendImages: true } : {}),
      ...(can.answerFull === true && asked?.full === true ? { answerFull: true } : {}),
    },
    profiles: null,
    files: list(s.files, FEED_LIMITS.changes).map((f) => text(f, FEED_LIMITS.path)).filter(Boolean),
    updatedAt: shift(s.updatedAt),
    ...pendingOf(s.pending),
    ...(said && text(said.text) ? { said: { text: text(said.text, TRANSCRIPT_LIMITS.text), at: numOrNull(said.at) === null ? null : shift(num(said.at)) } } : {}),
    ...(s.inferred === true ? { inferred: true } : {}),
    ...(numOrNull(s.activeAt) === null ? {} : { activeAt: shift(num(s.activeAt)) }),
    ...(lately ? { recent: lately } : {}),
    ...(last ? { told: last } : {}),
    ...(failure ? { failure } : {}),
    ...(activation === null ? {} : { activation }),
  };
}

export function receivedRead(value: unknown, machine: string, shift: Shift): { sessions: SessionView[]; skipped: SkippedFile[] } {
  const root = obj(value) ?? {};
  const sessions = new Map<string, SessionView>();
  for (const raw of list(root.sessions, RECEIVED_LIMITS.sessions)) {
    const read = session(raw, machine, shift);
    if (read && !sessions.has(read.id)) sessions.set(read.id, read);
  }
  const skipped = list(root.skipped, RECEIVED_LIMITS.sessions).flatMap((raw): SkippedFile[] => {
    const x = obj(raw) ?? {};
    const reason = SKIPS.find((r) => r === x.reason);
    return reason ? [{ file: text(x.file, 200), reason, source: x.source === "tower" ? "tower" : "desktop", machine }] : [];
  });
  return { sessions: [...sessions.values()], skipped };
}
