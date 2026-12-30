// Reader of the Gentle Tower hub (gentle-pi lib/tower-hub.ts): one TowerSnapshot per live plain `pi` session.
// Same untrusted-input handling as the desktop reader; the format is owned by gentle-pi and not imported.
import { sanitizeText } from "../shared/sanitize.ts";
import { type Built, list, NO_CAPABILITIES, num, numOrNull, obj, type Obj, readFolder, text, textOrNull } from "./parse.ts";
import type { MessageView, QuestionView, ReadResult, SessionView, SubagentView, TaskView } from "./types.ts";
import { processGone, TOWER_LIMITS, TOWER_LIVE_HELPER, TOWER_VERSION, towerId } from "./wire.ts";

export interface TowerReadOptions {
  machine?: string;
  maxBytes?: number;
  /** Replaces the process probe (tests). */
  processGone?: (pid: number) => boolean;
}

/** The tower publishes only a flag: the question itself lives in that session's terminal. */
const WAITING_TEXT = "A question is waiting in this session's terminal";
const waitingQuestion = (): QuestionView => ({
  kind: "consent", toolCallId: null, question: WAITING_TEXT, header: null, options: [], multi: false, custom: false, promptKind: null,
  parts: [{ question: WAITING_TEXT, header: null, options: [], multi: false, custom: false }], answerable: false, openedAt: null,
});

function messages(root: Obj): MessageView[] {
  const turns = list(root.chat, TOWER_LIMITS.chatTurns).flatMap((t): MessageView[] => {
    const x = obj(t) ?? {};
    const from = x.role === "you" ? "user" : x.role === "agent" ? "agent" : undefined;
    const said = text(x.text, TOWER_LIMITS.chatText);
    const at = num(x.at);
    return from && said ? [{ from, to: null, text: said, at: at > 0 ? at : null }] : [];
  });
  if (Array.isArray(root.chat)) return turns;
  // Publishers older than `chat` carry only the orchestrator's latest words.
  const said = text(root.said, TOWER_LIMITS.chatText);
  return said ? [{ from: "agent", to: null, text: said, at: null }] : [];
}

function build(value: unknown, file: string, hubDir: string, o: TowerReadOptions): Built {
  const root = obj(value);
  if (!root) return { reason: "invalid" };
  if (root.version !== TOWER_VERSION) return { reason: "unsupported-schema" };
  const id = root.sessionId;
  if (!towerId(id) || typeof root.name !== "string" || !Array.isArray(root.todos) || !Array.isArray(root.subagents)) return { reason: "invalid" };
  if (`${id}.json` !== file) return { reason: "name-mismatch" };
  // The hub's rule: a snapshot without a pid counts as live; one whose process is gone is frozen.
  const pid = typeof root.pid === "number" && Number.isInteger(root.pid) && root.pid > 0 ? root.pid : null;
  if (pid !== null && (o.processGone ?? processGone)(pid)) return { reason: "dead-process" };

  const tasks: TaskView[] = list(root.todos, TOWER_LIMITS.todos).map((t) => {
    const x = obj(t) ?? {};
    return { id: Math.trunc(num(x.id)), title: text(x.title), state: text(x.status), note: textOrNull(x.note) };
  });
  const subagents: SubagentView[] = list(root.subagents, TOWER_LIMITS.subagents).map((a) => {
    const x = obj(a) ?? {};
    const state = text(x.status);
    return { id: text(x.id, 128), name: text(x.name), state, step: text(x.lastStep), model: "", thinking: null, tokens: num(x.tokens), cost: num(x.cost), running: (TOWER_LIVE_HELPER as readonly string[]).includes(state) };
  });
  const permission = textOrNull(root.permission, 80);
  const notice = obj(root.notice);
  const waiting = root.waiting === true;

  const session: SessionView = {
    id,
    name: textOrNull(root.name),
    machine: o.machine === undefined ? null : sanitizeText(o.machine, 128) || null,
    source: "tower",
    agentDir: null,
    hubDir,
    file,
    pid,
    mode: "",
    project: { cwd: text(obj(root.project)?.cwd, 4096), branch: null, dirty: null },
    model: { id: textOrNull(root.model, 160), provider: null, effort: textOrNull(root.effort, 80) },
    permission: permission ? { mode: permission, yolo: permission === "yolo" || permission === "super-yolo" } : null,
    contextPercent: numOrNull(obj(root.context)?.percent),
    cost: num(obj(root.cost)?.total),
    state: waiting ? "blocked" : "unknown",
    activityLabel: waiting ? "Waiting for an answer in its terminal" : "",
    phase: textOrNull(root.phase, 80),
    blockedLabel: null,
    tasks: {
      items: tasks,
      done: tasks.filter((t) => t.state === "done").length,
      total: tasks.length,
      open: tasks.filter((t) => t.state !== "done" && t.state !== "dropped").length,
      current: tasks.find((t) => t.state === "in_progress")?.title ?? null,
    },
    subagents,
    activeSubagents: subagents.filter((a) => a.running).length,
    jobs: { running: [], recent: [] },
    question: waiting ? waitingQuestion() : null,
    messages: messages(root),
    notice: notice && typeof notice.ok === "boolean" ? { text: text(notice.text), ok: notice.ok, at: num(notice.at) } : null,
    capabilities: NO_CAPABILITIES,
    profiles: null,
    updatedAt: num(root.updatedAt),
  };
  return { session };
}

/** The live sessions of the hub, capabilities not yet derived. Nothing here throws. */
export function readTowerHub(hubDir: string, options: TowerReadOptions = {}): ReadResult {
  return readFolder([hubDir], options.maxBytes ?? TOWER_LIMITS.fileBytes, "tower", (value, name) => build(value, name, hubDir, options));
}
