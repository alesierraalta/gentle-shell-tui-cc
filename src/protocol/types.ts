/**
 * `blocked`: a question or a permission needs the user. `waiting`: only background agents or jobs still run.
 * `unknown`: the source publishes no activity (a tower-only session that asks nothing).
 */
export type ActivityState = "working" | "waiting" | "blocked" | "idle" | "unknown";

/** desktop: the Gentle desktop feed (gentle-shell launches); tower: the Gentle Tower hub (plain `pi`). */
export type SessionSource = "desktop" | "tower" | "both";

/**
 * One visible turn of a session's conversation, as the tower `chat` publishes it: what a person typed into
 * that session (`user`, which includes messages sent remotely) and what its orchestrator said (`agent`).
 * The source publishes no recipient, so `to` is null; `at` is null when the turn carried no time.
 */
export interface TurnView { from: "user" | "agent"; to: null; text: string; at: number | null }

/** One end of a message between sessions. A linked machine publishes only a label: `sessionId` is then null. */
export interface PartyView {
  sessionId: string | null;
  label: string | null;
  /** The machine `sessionId` lives on; set when machines are merged. */
  machine?: string;
  /** The machine as the record of a message between machines names it; only on that record's other end. */
  host?: string;
  /** What its machine calls it while it runs; only on that record's other end. */
  activation?: string;
}

/** A message one session sent to another, from the recipient's transcript. `at` is when it was received. */
export interface ExchangeView {
  from: PartyView; to: PartyView; text: string;
  /** When it was received; when it was sent for the sender's record. */
  at: number | null;
  subagent?: SubagentLetter;
  /** The message's own id, the same in both ends' records. */
  id?: string;
  /** From the sender's record. */
  sent?: boolean;
  /** Not a message: an `ssh` the sender runs. `to.host` is the machine it names, `text` `ssh` and what it wrote. */
  ssh?: boolean;
}

/** Traffic between a session and its subagent: its own side has the session's id, the subagent's only a label. */
export interface SubagentLetter { kind: "task" | "message" | "reply" | "query" | "result" | "failure"; direction: "to" | "from"; taskId: string | null }

export type MessageView = TurnView | ExchangeView;

/** What can be asked of the session from here right now, given the channels it serves. */
export interface Capabilities { sendMessage: boolean; answerQuestion: boolean; cancelSubagent: boolean; abortTurn: boolean; applyProfile?: boolean; answerFull?: boolean; sendImages?: boolean }

/** The saved model profiles a session publishes; `about` is what its orchestrator routes to. */
export interface ProfilesView { active: string | null; default: string | null; items: Array<{ name: string; about: string }>; truncated: boolean }

export interface QuestionOption { label: string; description: string | null; preview?: string }

/** What the agent said about its question; null for each part it did not give. */
export interface QuestionContext { happening: string | null; done: string | null; risk: string | null; recommendation: string | null; ifUnanswered: string | null }

export interface QuestionPart { question: string; header: string | null; options: QuestionOption[]; multi: boolean; custom: boolean; context?: QuestionContext }

export interface QuestionView {
  /** choice / questionnaire: an ask tool call; prompt: an extension dialog; consent: a blocker with no content. */
  kind: "choice" | "questionnaire" | "prompt" | "consent";
  /** The id an `answer_question` action must carry; null when none exists (consent blockers). */
  toolCallId: string | null;
  question: string;
  header: string | null;
  options: QuestionOption[];
  multi: boolean;
  /** A typed answer is accepted next to (or instead of) the options. */
  custom: boolean;
  promptKind: string | null;
  /** Every question of a questionnaire; one entry for a single choice. */
  parts: QuestionPart[];
  /** Whether the protocol lets a remote client answer it. When false the user must answer in that session's terminal. */
  answerable: boolean;
  openedAt: number | null;
  /** Set on an ordinary tool permission dialog that carries the full action and a per-dialog digest. */
  remoteKind?: "tool_permission";
  /** Full sanitized action text for a `tool_permission` prompt; never silently truncated. */
  actionText?: string;
  /** Per-dialog digest echoed in `answer_question` to prove the answer matches what was shown. */
  digest?: string;
  /** Unique valid option indices allowed remotely for a `tool_permission` prompt. */
  allowedOptions?: number[];
  /**
   * The asking session takes `answer_questions` for this one: `parts` hold every step with its options,
   * descriptions, previews and context, and each takes own words. Set whatever `answerable` says.
   */
  full?: boolean;
}

export interface TaskView { id: number; title: string; state: string; note: string | null }

export interface SubagentView {
  id: string;
  name: string;
  state: string;
  /** The agent's last step, as the feed publishes it. */
  step: string;
  model: string;
  thinking: string | null;
  tokens: number;
  cost: number;
  running: boolean;
  /** Transcript only, matched by `id`: the task it was given, what it gave back and why it failed. */
  asked?: string;
  result?: string;
  failure?: string;
}

export interface JobView { id: string; label: string; status: string; startedAt: number; endedAt: number | null; exitCode: number | null }

/** `reason`: the line that says why a session failed (GPUI's LINE_MOST); `detail`: each subagent text (its SAID_MOST). */
export const OUTCOME_LIMITS = { reason: 400, detail: 2000 } as const;

export const RECENT_LIMITS = { asked: 1000, steps: 6, step: 160, id: 256 } as const;

export interface StepView { id: string; text: string; state: "running" | "done" | "failed" }

export interface RecentView {
  asked?: string;
  /** When `asked` was sent, epoch ms. */
  askedAt?: number;
  /** The latest tool calls, oldest first. */
  steps?: StepView[];
  /** The transcript is there and could not be read. */
  failed?: true;
}

/** `messages`: something queued and not delivered; `compacting`: a compaction is running. */
export interface Pending { messages?: boolean; compacting?: boolean }

export interface SessionView {
  /** The session id; also the target of every action. */
  id: string;
  name: string | null;
  /** Label of the machine the agent dir lives on: the feed does not carry one, so it is whatever the caller injected. */
  machine: string | null;
  source: SessionSource;
  /** The agent dir of the desktop feed (where its inbox lives); null when the session is not in it. */
  agentDir: string | null;
  /** The tower hub the session publishes to (its inbox is beside it); null when it does not. */
  hubDir: string | null;
  /** The agent dir whose answer inbox serves `question`; set with `question.full`, to be passed on to `sendAction`. */
  answersDir?: string;
  /** The snapshot file name (the desktop one when both exist). */
  file: string;
  /** Null when the tower snapshot names no publisher process. */
  pid: number | null;
  mode: string;
  /** The Herdr pane it runs in; absent or null where none is published. It names no server. */
  herdr?: { paneId: string } | null;
  project: { cwd: string; branch: string | null; dirty: number | null };
  model: { id: string | null; provider: string | null; effort: string | null };
  permission: { mode: string; yolo: boolean } | null;
  contextPercent: number | null;
  cost: number;
  /** Assistant responses in its session file, desktop feed only; absent where it publishes none, never 0 for unknown. */
  turns?: number;
  state: ActivityState;
  activityLabel: string;
  phase: string | null;
  blockedLabel: string | null;
  tasks: { items: TaskView[]; done: number; total: number; open: number; current: string | null };
  subagents: SubagentView[];
  activeSubagents: number;
  jobs: { running: JobView[]; recent: JobView[] };
  question: QuestionView | null;
  /** Latest conversation turns, oldest first (tower only), then the messages other sessions sent it (transcripts only). */
  messages: MessageView[];
  /** The session's own report on the last tower action it ran (the tower inbox has no per-action result). */
  notice: { text: string; ok: boolean; at: number } | null;
  capabilities: Capabilities;
  /** What the session holds and has not run yet; absent, or a field of it, when the publisher doesn't say. */
  pending?: Pending;
  /** Desktop feed only; absent or null where the session publishes none. */
  profiles?: ProfilesView | null;
  /** Desktop feed only: the files its worktrees changed, deleted ones left out. */
  files?: string[];
  /** Its machine stopped answering: this is what was last known, and nothing can be sent to it. */
  unreachable?: boolean;
  /** Last snapshot write, epoch ms: the session's last activity. */
  updatedAt: number;
  /** Transcript only: its last assistant text, when the source publishes no turn of it. */
  said?: { text: string; at: number | null } | null;
  /** `state` was read from the transcript, not published: it never enables an action or announces an end. */
  inferred?: boolean;
  /** Transcript only: the latest entry of a conversation whose state nobody can tell. */
  activeAt?: number;
  /** Present when the reader looked at the transcript; absent from an older helper, which never does. */
  recent?: RecentView;
  /** Transcript only: why its last turn ended in an error that Pi does not retry. */
  failure?: string;
  /** Transcript only: its last notice. */
  told?: NoticeView;
  /** What another machine calls this session, once one of them wrote to it. */
  activation?: string;
}

export type SkipReason =
  | "unsafe-directory"
  | "unsafe-file"
  | "unreadable"
  | "too-large"
  | "corrupt"
  | "invalid"
  | "unsupported-schema"
  | "name-mismatch"
  | "dead-process"
  | "stale"
  /** More files than are read at once; `file` counts the ones left out. */
  | "over-limit";

export interface SkippedFile { file: string; reason: SkipReason; source: "desktop" | "tower"; machine?: string }

export interface ReadResult { sessions: SessionView[]; skipped: SkippedFile[] }
/** Over `rows` or `calls` a notice is left out, so that part of one never reads as all of it. */
export const NOTICE_LIMITS = { rows: 64, calls: 256, text: 8000, answers: 64 } as const;

/** One address of a notice: what it was sent and what came of it. */
export interface NoticeRecipient {
  /** A session id, or `machine/activation` for one of another machine. */
  address: string;
  label: string | null;
  host?: string;
  text: string;
  state: "sent" | "failed" | "answered";
  answer?: string;
  /** How many of the notice's calls came before each answer. */
  answers?: number[];
}

/** All a session sent others since the user last wrote to it. */
export interface NoticeView { calls: string[]; recipients: NoticeRecipient[] }
