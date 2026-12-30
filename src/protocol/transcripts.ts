// Messages between sessions, read from the recipients' Pi transcripts (JSONL that Pi appends to). A transcript is
// the user's private conversation: of it only the received session messages, what its last notice to other sessions
// sent and got back, the subagent traffic, the latest assistant text, how the last turn stands, the latest ask and one line for each of the latest tool calls (which
// holds its command, path or query) are kept. Thinking, tool output and file contents are never kept.
import { readdirSync, readSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { sanitizeText } from "../shared/sanitize.ts";
import { loadMachines, machinesFile } from "../remote/config.ts";
import { addressed, type Letters, readLetters, reasonOf, sshDestinations } from "./letters.ts";
import { obj, textOrNull, unsafeFolder } from "./parse.ts";
import { withPrivateFile } from "./safe-file.ts";
import { type ExchangeView, NOTICE_LIMITS, type NoticeRecipient, type NoticeView, RECENT_LIMITS, type RecentView, type SessionView, type StepView } from "./types.ts";
import { PEER_MESSAGE_TYPE, TRANSCRIPT_LIMITS, transcriptDir } from "./wire.ts";

export interface TranscriptDirs {
  /** Pi's own agent dir, home of the default transcript folders. */
  agentDir: string;
  /** The configured session directory, if any; a relative one belongs to each session's folder. */
  sessionDir: string | null;
}

const NEWLINE = 10;
const CONVERSATION = ['"type":"message"', '"type":"custom_message"'];
const ASSISTANT = '"role":"assistant"';
const SEND_TOOL = "orchestrator_send_message";
const NEEDLES = ['"gentle-agents.', '"subagent_', `"${SEND_TOOL}"`];
const SHELL_TOOL = "bash";

/** Who an `ssh` may name: the configured machines, and the commands that work like it. */
interface Reach { machines: Array<{ name: string; hosts?: string[] }>; via: string[]; needles: Buffer[] }

interface Place { path: string; chain: string[] }

type Sent = { kind: "sent"; call: string; address: string; label: string | null; host?: string; text: string; failed: boolean };

/** What an entry tells of the session's notices. */
type Mark = { entry?: string } & (Sent | { kind: "turn" } | { kind: "heard"; from: string; text: string });

/** The most marks and unfinished sends kept of one transcript. */
const MARKS = 512;
const CALLS = 64;

interface Cursor extends Place {
  dev: number;
  ino: number;
  /** Everything before it is done with. */
  pos: number;
  /** `pos` lies inside a line whose start was skipped: ignore up to the next newline. */
  inside: boolean;
  /** By a key that copies of the message in forked transcripts share. */
  found: Map<string, ExchangeView>;
  letters: Letters;
  /** The last `ssh` to each machine. */
  ssh: Map<string, ExchangeView>;
  /** How the conversation's latest entry leaves it; absent while that is not known. */
  turn?: { kind: "done" | "going" | "failed"; at: number | null };
  said?: { text: string; at: number | null };
  /** The entry `said` came in, when it names its place in the tree. */
  saidEntry?: string;
  /** Entry ids from the oldest one followed to the leaf: what hangs elsewhere was left by a branch change. */
  branch: string[];
  asked?: { text: string; at: number | null; entry?: string };
  /** The latest tool calls, oldest first. */
  steps: Array<StepView & { entry?: string }>;
  marks: Mark[];
  /** The error the latest reply ended in, unless Pi retried it or a new turn started. */
  failure?: { why: string; id: unknown; entry?: string };
  /** Marks are missing before the first one kept: whose notice a send belongs to is unknown until the user writes. */
  lost: boolean;
  /** The arguments of the sends not yet answered by a result: a failed one does not repeat them. */
  sends: Map<string, unknown>;
  activation?: string;
  /** The last pass left new bytes unread: `asked`, `steps` and the notice may be stale. */
  behind: boolean;
  /** When the file was begun: what is older was copied in by a fork and is another session's traffic. */
  born: number;
}

const idOf = (value: unknown) => (typeof value === "string" && value !== "" && sanitizeText(value, 256) === value ? value : null);

/** `<time>_<session id>.jsonl`; the time holds no underscore, the id may. */
export const isSessionFile = (name: string, id: string) => name.slice(name.indexOf("_") + 1) === `${id}.jsonl`;

/** `<time>_<id>.jsonl`, with the time's `:` and `.` written as `-`; 0 when the name says none. */
const bornAt = (path: string) => Date.parse(basename(path).split("_")[0]!.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, "T$1:$2:$3.$4Z")) || 0;

/** The message a session received, or the one its own send tool says it sent. */
function parseRecord(entry: ReturnType<typeof obj>): [key: string, message: ExchangeView] | undefined {
  const call = entry?.type === "message" ? obj(entry.message) : null;
  const sent = call?.role === "toolResult" && call.toolName === SEND_TOOL;
  if (!sent && (entry?.type !== "custom_message" || entry.customType !== PEER_MESSAGE_TYPE)) return undefined;
  const d = obj(obj(sent ? call!.details : entry!.details)?.gentleAgents);
  const said = sanitizeText(d?.message, TRANSCRIPT_LIMITS.text);
  if (!d || said.trim() === "" || (sent ? d.state !== "accepted" : d.direction !== "incoming")) return undefined;
  // Messages from a linked machine have no correlation id; a fork copies the entry with its id and time.
  const own = idOf(entry!.id) && typeof entry!.timestamp === "string" ? `${String(entry!.id)}@${entry!.timestamp}` : null;
  const remote = obj(d.remote);
  const id = (sent ? idOf(d.messageId) : idOf(d.correlationId)) ?? idOf(remote?.messageId);
  const key = idOf(d.correlationId) ?? (sent ? id : own);
  if (key === null) return undefined;
  const at = typeof entry!.timestamp === "string" ? Date.parse(entry!.timestamp) : Number.NaN;
  const host = textOrNull(remote?.machine, 64);
  // There `activationId` is the one that got it; who sent it is the one its `replyTo` answers to.
  const answered = idOf(remote?.replyTo)?.split("/");
  const activation = sent ? idOf(remote?.activationId) : answered?.length === 2 && answered[0] === remote?.machine ? idOf(answered[1]) : null;
  const party = (session: unknown, label: unknown, away: boolean) => ({ sessionId: idOf(session), label: textOrNull(label, 120), ...(away && host !== null ? { host, ...(activation === null ? {} : { activation }) } : {}) });
  return [
    key,
    {
      from: party(d.senderSessionId, d.senderLabel, !sent),
      to: party(d.recipientSessionId, d.recipientLabel, sent),
      text: said, at: Number.isFinite(at) ? at : null,
      ...(id === null ? {} : { id }), ...(sent ? { sent: true } : {}),
    },
  ];
}

const timeOf = (value: unknown) => {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? at : null;
};

/** Where an entry leaves the conversation; undefined for one that is no part of it. */
function turnOf(entry: NonNullable<ReturnType<typeof obj>>): Cursor["turn"] {
  const at = timeOf(entry.timestamp);
  // gentle-pi's messages start a turn, as a user's do.
  if (entry.type === "custom_message") return String(entry.customType).startsWith("gentle-agents.") ? { kind: "going", at } : undefined;
  const message = entry.type === "message" ? obj(entry.message) : undefined;
  if (message?.role === "user" || message?.role === "toolResult") return { kind: "going", at };
  if (message?.role !== "assistant") return undefined;
  const stop = message.stopReason;
  if (stop === "stop" || stop === "length" || stop === "aborted") return { kind: "done", at };
  return { kind: stop === "toolUse" || stop === "pending" || stop === "deferred" ? "going" : "failed", at };
}

/** The text blocks of an assistant message and nothing else of it. */
function wordsOf(entry: NonNullable<ReturnType<typeof obj>>): Cursor["said"] {
  const message = entry.type === "message" ? obj(entry.message) : undefined;
  if (message?.role !== "assistant" || !Array.isArray(message.content)) return undefined;
  const blocks = message.content.map(obj).filter((block) => block?.type === "text").map((block) => String(block!.text ?? ""));
  const said = sanitizeText(blocks.join("\n"), TRANSCRIPT_LIMITS.text);
  return said.trim() === "" ? undefined : { text: said, at: timeOf(entry.timestamp) };
}

type Entry = NonNullable<ReturnType<typeof obj>>;

/** An entry's id, when it also says which one it follows. */
const placeOf = (entry: Entry) => (typeof entry.id === "string" && entry.parentId !== undefined ? entry.id : undefined);

// Gentle Agents starts a turn with this user message: the person never wrote it.
export const WAKE = /^\[System-generated Gentle Agents notification, not written by the user\] Subagent output was delivered to this session above\. Review it and continue\.(?: \[gentle-agents wake: [0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\])?$/;
/** As Pi expands `/skill:name args`. */
const SKILL = /^<skill name="[^"\n]+" location="[^"\n]+">\n[\s\S]*?\n<\/skill>(?:\n\n?([\s\S]+))?$/;

/** Sent text without its closing `Attached files:` block; the files' names when there is nothing else. As GPUI. */
function typed(message: string): string {
  const lines = message.trimEnd().split("\n");
  let header = lines.length;
  while (header > 0 && /^- ./.test(lines[header - 1]!)) header--;
  const paths = lines.slice(header--);
  if (!paths.length || lines[header] !== "Attached files:" || (header > 0 && lines[header - 1] !== "")) return message;
  const body = lines.slice(0, header).join("\n").trimEnd();
  // An uploaded file's absolute path is marked with its machine.
  const name = (line: string) => line.slice(2).replace(/^((?:[/\\]|.:\\).*) \(on .*\)$/, "$1").split(/[/\\]/).at(-1)!;
  return body || paths.map(name).join(", ");
}

const firstText = (content: unknown) => (typeof content === "string" ? content : Array.isArray(content) ? content.map(obj).find((b) => typeof b?.text === "string")?.text : undefined);

/** What a user message asked; "" when it asks nothing new. */
function askOf(content: unknown): string {
  const first = firstText(content);
  if (typeof first !== "string" || WAKE.test(first)) return "";
  const clean = sanitizeText(first, Number.MAX_SAFE_INTEGER).trim();
  const skill = SKILL.exec(clean);
  return sanitizeText(typed(skill ? (skill[1] ?? "") : clean).trim(), RECENT_LIMITS.asked);
}

/** One line for a tool call, named as GPUI names tools. */
function stepOf(tool: unknown, args: unknown): string {
  const a = obj(args) ?? {};
  const word = (v: unknown) => (typeof v === "string" ? v : "");
  const firstLine = (v: unknown) => {
    const [line = "", ...more] = word(v).split("\n");
    return more.some((l) => l !== "") ? `${line} …` : line;
  };
  const joined = (head: unknown[], detail: unknown) => [head.filter((v) => v !== "" && v !== undefined).join(" "), detail].filter(Boolean).join(" · ");
  const name = sanitizeText(tool, RECENT_LIMITS.step);
  const known: Record<string, () => [string, string]> = {
    bash: () => ["Bash", firstLine(a.command)],
    edit: () => ["Edit", word(a.path)],
    write: () => ["Write", word(a.path)],
    read: () => ["Read", word(a.path)],
    grep: () => ["Grep", word(a.pattern)],
    find: () => ["Find", word(a.pattern)],
    ls: () => ["List", word(a.path)],
    todo: () => ["Todo", word(a.action)],
    browser: () => ["Browser", firstLine(joined([word(a.op), word(a.tab)], [a.url, a.target, a.js, a.text].map(word).find(Boolean)))],
    screen: () => {
      const command = Array.isArray(a.command) ? a.command.filter((w) => typeof w === "string").join(" ") : "";
      const point = typeof a.x === "number" && typeof a.y === "number" ? `${a.x},${a.y}` : "";
      const detail = [command, point, word(a.text), word(a.keys), word(a.app)].find(Boolean);
      return ["Screen", firstLine(joined([word(a.op), typeof a.window === "number" ? a.window : undefined], detail))];
    },
  };
  const [title, subject] = Object.hasOwn(known, name)
    ? known[name]!()
    : [name.replaceAll("_", " ").replace(/^[a-z]/, (c) => c.toUpperCase()), firstLine([a.path, a.command, a.query, a.url, a.pattern, a.prompt, a.task].find((v) => typeof v === "string"))];
  return sanitizeText(`${title} ${sanitizeText(subject, Number.MAX_SAFE_INTEGER)}`.replace(/\s+/g, " ").trim(), RECENT_LIMITS.step);
}

/** Drops what a change of branch left behind. */
function follow(cursor: Cursor, entry: Entry): void {
  const id = placeOf(entry);
  if (id === undefined || entry.type === "session") return;
  const parent = cursor.branch.lastIndexOf(entry.parentId as string);
  if (cursor.branch.length && parent !== cursor.branch.length - 1) {
    cursor.branch.length = parent + 1;
    const here = new Set(cursor.branch).add(id);
    const left = (from: string | undefined) => from !== undefined && !here.has(from);
    if (left(cursor.asked?.entry)) delete cursor.asked;
    if (left(cursor.saidEntry)) { delete cursor.said; delete cursor.saidEntry; }
    cursor.steps = cursor.steps.filter((step) => !left(step.entry));
    if (left(cursor.failure?.entry)) delete cursor.failure;
    cursor.marks = cursor.marks.filter((mark) => !left(mark.entry));
  }
  cursor.branch.push(id);
}

function keep(cursor: Cursor, mark: Mark): void {
  const last = cursor.marks.at(-1);
  if (mark.kind === "turn" && last?.kind === "turn") return;
  if (mark.kind === "heard" && !cursor.marks.some((m) => m.kind === "sent")) return;
  cursor.marks.push(mark);
  if (cursor.marks.length <= MARKS) return;
  cursor.marks.splice(0, cursor.marks.length - MARKS);
  cursor.lost = true;
}

/** What one send call did; nothing when it went to nobody. */
function sentOf(call: unknown, args: unknown, details: unknown, failed: boolean): Sent | undefined {
  const d = obj(details);
  const about = obj(d?.gentleAgents);
  const a = obj(args);
  const id = idOf(call);
  const address = idOf(about?.recipientSessionId ?? a?.recipient_session_id);
  const message = a?.message ?? about?.message;
  if (id === null || address === null || typeof message !== "string") return undefined;
  const slash = address.indexOf("/");
  const host = textOrNull(obj(about?.remote)?.machine ?? (slash > 0 ? address.slice(0, slash) : null), 64);
  // gentle-shell answers a refused send with `details.error`, not with an error result.
  const refused = (d?.error ?? null) !== null;
  return { kind: "sent", call: id, address, label: textOrNull(about?.recipientLabel, 120), ...(host === null ? {} : { host }), text: sanitizeText(message, NOTICE_LIMITS.text), failed: failed || refused };
}

/** Takes the marks of one entry: the user writing, what was sent, also by a script, and what came from others. */
function mark(cursor: Cursor, entry: Entry): void {
  const at = placeOf(entry);
  const place = at === undefined ? {} : { entry: at };
  const copied = typeof entry.timestamp === "string" && Date.parse(entry.timestamp) < cursor.born;
  if (entry.type === "custom_message") {
    const about = entry.customType === PEER_MESSAGE_TYPE ? obj(obj(entry.details)?.gentleAgents) : undefined;
    if (!about) return;
    const remote = obj(about.remote);
    const activation = idOf(remote?.activationId);
    // What a fork copied names its parent there, not this session.
    if (activation !== null && !copied) cursor.activation = activation;
    const from = idOf(remote ? remote.replyTo : about.senderSessionId);
    const text = sanitizeText(about.message, NOTICE_LIMITS.text);
    if (from !== null && text !== "") keep(cursor, { ...place, kind: "heard", from, text });
    return;
  }
  const message = entry.type === "message" ? obj(entry.message) : undefined;
  if (message?.role === "user") {
    const first = firstText(message.content);
    if (typeof first !== "string" || !WAKE.test(first)) keep(cursor, { ...place, kind: "turn" });
  } else if (message?.role === "assistant" && Array.isArray(message.content)) {
    for (const block of message.content.map(obj)) {
      if (block?.type !== "toolCall" || block.name !== SEND_TOOL || typeof block.id !== "string") continue;
      cursor.sends.set(block.id, block.arguments);
      if (cursor.sends.size > CALLS) cursor.sends.delete(cursor.sends.keys().next().value!);
    }
  } else if (message?.role === "toolResult") {
    if (message.toolName === SEND_TOOL) {
      const id = String(message.toolCallId);
      const sent = sentOf(id, cursor.sends.get(id), message.details, message.isError === true);
      cursor.sends.delete(id);
      if (sent) keep(cursor, { ...place, ...sent });
      return;
    }
    const nested = obj(message.nestedCalls)?.calls;
    for (const raw of Array.isArray(nested) ? nested : []) {
      const call = obj(raw);
      if (call?.name !== SEND_TOOL) continue;
      const sent = sentOf(call.id, call.arguments, undefined, call.status !== "ok");
      if (sent) keep(cursor, { ...place, ...sent });
    }
  }
}

const after = (before: string | undefined, text: string) => (before === undefined ? text : sanitizeText(`${before}\n\n${text}`, NOTICE_LIMITS.text));

/** The last notice the marks tell, as GPUI's `notices::latest`; nothing when it may not be all of it. */
function noticeOf(marks: Mark[], lost: boolean): NoticeView | undefined {
  type Row = Omit<NoticeRecipient, "state" | "answers"> & { got?: string; failed: boolean; answers: number[] };
  const rows = new Map<string, Row>();
  let calls: string[] = [];
  // `over`: the next send starts another notice; `unknown`: it may belong to one that was not read.
  let open: "over" | "going" | "unknown" = lost ? "unknown" : "over";
  for (const mark of marks) {
    if (mark.kind === "turn") open = "over";
    else if (mark.kind === "heard") {
      const row = rows.get(mark.from);
      if (row?.got === undefined) continue;
      row.answers = [...row.answers, calls.length].slice(-NOTICE_LIMITS.answers);
      row.answer = after(row.answer, mark.text);
    } else if (open !== "unknown") {
      if (open === "over") { rows.clear(); calls = []; }
      open = "going";
      if (calls.length > NOTICE_LIMITS.calls || rows.size > NOTICE_LIMITS.rows) continue;
      calls.push(mark.call);
      const { address, label, host, failed } = mark;
      let row = rows.get(address);
      if (!row) rows.set(address, (row = { address, label, ...(host === undefined ? {} : { host }), text: mark.text, failed, answers: [] }));
      else {
        // A row first named by a failed send takes the name of the later one.
        if (row.failed) row.label = label;
        row.text = after(row.got, mark.text);
        row.failed = failed;
      }
      if (!failed) row.got = row.text;
    }
  }
  if (!rows.size || rows.size > NOTICE_LIMITS.rows || calls.length > NOTICE_LIMITS.calls) return undefined;
  const recipients = [...rows.values()].map(({ got: _got, failed, answers, ...row }): NoticeRecipient => ({
    ...row, state: failed ? "failed" : answers.length ? "answered" : "sent", ...(answers.length ? { answers } : {}),
  }));
  return { calls, recipients };
}

/** Follows whether the conversation stands at an error that is final. */
function failureOf(cursor: Cursor, entry: Entry, message: Entry | undefined): void {
  if (message?.role === "assistant" && message.stopReason === "error") {
    cursor.failure = { why: reasonOf(message.errorMessage) || "The provider returned an error", id: entry.id, entry: placeOf(entry) };
  } else if (message?.role === "assistant" || message?.role === "user" || (entry.type === "custom_message" && turnOf(entry))) delete cursor.failure;
  // Before it retries an attempt, Pi appends this to leave it out of what the model is shown.
  else if (entry.type === "context_edit" && entry.replacement === null && entry.targetId === cursor.failure?.id) delete cursor.failure;
}

/** Takes what was asked and run from the new lines, in the file's order. */
function recall(cursor: Cursor, bytes: Buffer, start: number, end: number): void {
  for (let from = start, stop; from < end; from = stop + 1) {
    stop = bytes.indexOf(NEWLINE, from);
    let entry: ReturnType<typeof obj>;
    try { entry = obj(JSON.parse(bytes.toString("utf8", from, stop))); } catch { continue; }
    if (!entry) continue;
    follow(cursor, entry);
    mark(cursor, entry);
    const message = entry.type === "message" ? obj(entry.message) : undefined;
    failureOf(cursor, entry, message);
    if (message?.role === "user") {
      const text = askOf(message.content);
      // The message's own time is when it was sent, as the hub's chat gives it; the entry's is when it was written.
      const at = typeof message.timestamp === "number" && Number.isFinite(message.timestamp) ? message.timestamp : timeOf(entry.timestamp);
      if (text) cursor.asked = { text, at, entry: placeOf(entry) };
    } else if (message?.role === "assistant" && Array.isArray(message.content)) {
      const ran = message.content.map(obj).filter((block) => block?.type === "toolCall" && typeof block.id === "string").slice(-RECENT_LIMITS.steps);
      for (const block of ran) cursor.steps.push({ id: block!.id as string, text: stepOf(block!.name, block!.arguments), state: "running", entry: placeOf(entry) });
      cursor.steps.splice(0, cursor.steps.length - RECENT_LIMITS.steps);
    } else if (message?.role === "toolResult") {
      for (const step of cursor.steps) if (step.id === message.toolCallId) step.state = message.isError === true ? "failed" : "done";
    }
  }
}

/** Reads the new lines backwards, only as far as it takes to find the latest turn and the latest words. */
function latest(cursor: Cursor, bytes: Buffer, start: number, end: number): void {
  let turn: Cursor["turn"];
  let said: Cursor["said"];
  let saidEntry: string | undefined;
  for (let stop = end - 1; stop >= start && !(turn && said);) {
    const from = stop > 0 ? bytes.lastIndexOf(NEWLINE, stop - 1) + 1 : 0;
    const line = bytes.subarray(from, stop);
    stop = from - 1;
    if (turn ? !line.includes(ASSISTANT) : !CONVERSATION.some((needle) => line.includes(needle))) continue;
    let entry: ReturnType<typeof obj>;
    try { entry = obj(JSON.parse(line.toString("utf8"))); } catch { continue; }
    if (!entry) continue;
    turn ??= turnOf(entry);
    if (!said && (said = wordsOf(entry))) saidEntry = placeOf(entry);
  }
  if (turn) cursor.turn = turn;
  // Words said in this same chunk on a branch that was then left are not the latest.
  if (said && (saidEntry === undefined || cursor.branch.includes(saidEntry))) Object.assign(cursor, { said, saidEntry });
}

/** What the transcript adds to a session whose source publishes no words or no state of it. */
function evidence(session: SessionView, { turn, said }: Partial<Cursor>, now: number): Partial<SessionView> {
  const words = said && !session.messages.some((m) => m.to === null && m.from === "agent") ? { said } : {};
  if (session.state !== "unknown" || !turn) return words;
  if (turn.kind === "done") return { ...words, state: "idle", inferred: true };
  if (turn.kind === "going" && turn.at !== null && now - turn.at < TRANSCRIPT_LIMITS.workingMs) return { ...words, state: "working", inferred: true };
  return { ...words, ...(turn.at === null ? {} : { activeAt: turn.at }) };
}

function recentOf(cursor: Cursor | undefined, running: boolean): RecentView {
  if (!cursor || cursor.behind) return {};
  const steps = cursor.steps
    .filter((step) => running || step.state !== "running")
    .map(({ id, text, state }) => ({ id: sanitizeText(id, RECENT_LIMITS.id), text, state }));
  const asked = cursor.asked && { asked: cursor.asked.text, ...(cursor.asked.at === null ? {} : { askedAt: cursor.asked.at }) };
  return { ...asked, ...(steps.length ? { steps } : {}) };
}

/** The `ssh`es an assistant entry runs that name one configured machine; of each command only the destination stays. */
function readSsh(entry: NonNullable<ReturnType<typeof obj>>, sessionId: string, reach: Reach, into: Cursor["ssh"]): void {
  const message = entry.type === "message" ? obj(entry.message) : null;
  if (message?.role !== "assistant" || !Array.isArray(message.content)) return;
  const time = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
  for (const raw of message.content.slice(0, 64)) {
    const block = obj(raw);
    const command = block?.type === "toolCall" && block.name === SHELL_TOOL ? obj(block.arguments)?.command : undefined;
    if (typeof command !== "string") continue;
    for (const { to, host } of sshDestinations(command, reach.via)) {
      const same = (name: string) => name.toLowerCase() === host.toLowerCase() || name.toLowerCase() === to.toLowerCase();
      const found = reach.machines.filter((m) => same(m.name) || m.hosts?.some(same));
      if (found.length !== 1) continue;
      const { name } = found[0]!;
      into.set(name, { from: { sessionId, label: null }, to: { sessionId: null, label: name, host: name }, text: `ssh ${to}`, at: Number.isFinite(time) ? time : null, ssh: true });
    }
  }
}

/** Takes the new complete lines of `bytes`, which start at `cursor.pos`, and moves the cursor past them. */
function take(cursor: Cursor, bytes: Buffer, sessionId: string, reach: Reach): void {
  let start = 0;
  if (cursor.inside) {
    start = bytes.indexOf(NEWLINE) + 1;
    if (start === 0) { cursor.pos += bytes.length; return; }
    cursor.inside = false;
  }
  const end = Math.max(start, bytes.lastIndexOf(NEWLINE) + 1);
  const { found } = cursor;
  // Where each line with a needle starts, in the file's order.
  const lines = new Set<number>();
  for (const needle of reach.needles) {
    for (let hit = bytes.indexOf(needle, start); hit !== -1 && hit < end; hit = bytes.indexOf(needle, bytes.indexOf(NEWLINE, hit))) {
      lines.add(bytes.lastIndexOf(NEWLINE, hit) + 1);
    }
  }
  for (const from of [...lines].sort((x, y) => x - y)) {
    let entry: ReturnType<typeof obj>;
    try { entry = obj(JSON.parse(bytes.toString("utf8", from, bytes.indexOf(NEWLINE, from)))); } catch { continue; }
    if (!entry) continue;
    const record = parseRecord(entry);
    if (record) found.set(...record);
    else if (!(typeof entry.timestamp === "string" && Date.parse(entry.timestamp) < cursor.born)) {
      readLetters(entry, cursor.letters);
      if (reach.machines.length) readSsh(entry, sessionId, reach, cursor.ssh);
    }
    if (found.size > TRANSCRIPT_LIMITS.messages) found.delete(found.keys().next().value!);
  }
  recall(cursor, bytes, start, end);
  latest(cursor, bytes, start, end);
  cursor.pos += end;
}

const trusted = (chain: string[]) => { try { return !unsafeFolder(chain); } catch { return false; } };
const entries = (chain: string[]) => { try { return trusted(chain) ? readdirSync(chain.at(-1)!) : []; } catch { return []; } };

/** The newest transcript of a session among the folders Pi would keep it in, unchecked as a file. */
function locate(dirs: TranscriptDirs, id: string, cwd: string, names: (chain: string[]) => string[]): Place | undefined {
  if (cwd === "") return undefined;
  const chains = [[join(dirs.agentDir, "sessions"), transcriptDir(dirs.agentDir, cwd)]];
  if (dirs.sessionDir) chains.unshift([resolve(cwd, dirs.sessionDir)]);
  for (const chain of chains) {
    const name = names(chain).filter((n) => isSessionFile(n, id)).sort().at(-1);
    if (name) return { path: join(chain.at(-1)!, name), chain };
  }
  return undefined;
}

/** The file a session is saved in, or null when there is none that can be trusted. */
export function sessionFile(dirs: TranscriptDirs, id: string, cwd: string): string | null {
  const path = locate(dirs, id, cwd, entries)?.path;
  return path !== undefined && withPrivateFile(path, () => null).ok ? path : null;
}

/**
 * Returns a function that adds to each live session the messages other sessions sent it and what went between it and
 * its subagents, as far as the end of its transcript shows them. Each call reads only what was appended since the last one, within `TRANSCRIPT_LIMITS`, and
 * holds no file open in between. A session without a transcript is normal; one that cannot be trusted adds nothing.
 */
export function createTranscriptReader(dirs: TranscriptDirs): (sessions: SessionView[]) => SessionView[] {
  const cursors = new Map<string, Cursor>();
  const { machines, via = [] } = loadMachines(machinesFile(process.env.GENTLE_PI_AGENT_HOME || dirs.agentDir));
  // A line is only parsed for an `ssh` when there is a machine it could name.
  const reach: Reach = { machines, via, needles: [...NEEDLES, ...(machines.length ? ["ssh", ...via] : [])].map((needle) => Buffer.from(needle)) };

  return (sessions) => {
    const live = new Set(sessions.map((s) => s.id));
    for (const id of cursors.keys()) if (!live.has(id)) cursors.delete(id);

    const listings = new Map<string, string[]>();
    const names = (chain: string[]) => {
      const dir = chain.at(-1)!;
      let listed = listings.get(dir);
      if (!listed) {
        listed = entries(chain);
        listings.set(dir, listed);
      }
      return listed;
    };
    let budget: number = TRANSCRIPT_LIMITS.readBytes;
    const unread = new Set<string>();
    const update = (session: SessionView): Cursor | undefined => {
      // A known place is checked again on every pass: a folder can be swapped for a link at any time.
      const known = cursors.get(session.id);
      if (known && !trusted(known.chain)) cursors.delete(session.id);
      const place = cursors.get(session.id) ?? locate(dirs, session.id, session.project.cwd, names);
      if (!place) return undefined;
      const { path, chain } = place;
      const read = withPrivateFile(path, (fd, stat) => {
        let cursor = cursors.get(session.id);
        const newlineBefore = Buffer.alloc(1, NEWLINE);
        if (cursor && !cursor.inside && cursor.pos > 0) readSync(fd, newlineBefore, 0, 1, cursor.pos - 1);
        // Shrunk, replaced, or rewritten in place: what was found belongs to a file that is gone.
        if (!cursor || cursor.dev !== stat.dev || cursor.ino !== stat.ino || stat.size < cursor.pos || newlineBefore[0] !== NEWLINE) {
          cursor = { path, chain, dev: stat.dev, ino: stat.ino, pos: 0, inside: false, found: new Map(), letters: { found: new Map(), agents: new Map(), details: new Map() }, ssh: new Map(), branch: [], steps: [], marks: [], lost: false, sends: new Map(), behind: false, born: bornAt(path) };
          cursors.set(session.id, cursor);
        }
        const length = Math.min(stat.size - cursor.pos, TRANSCRIPT_LIMITS.tailBytes);
        // What waits for the next pass may have moved the conversation on.
        cursor.behind = length > budget;
        if (length === 0) return cursor;
        if (cursor.behind) { delete cursor.turn; return cursor; }
        budget -= length;
        if (stat.size - cursor.pos > length) {
          Object.assign(cursor, { pos: stat.size - length, inside: true, branch: [], steps: [], marks: [], lost: true });
          cursor.sends.clear();
          delete cursor.turn;
          delete cursor.asked;
          delete cursor.failure;
          delete cursor.saidEntry;
        }
        const bytes = Buffer.allocUnsafe(length);
        take(cursor, bytes.subarray(0, readSync(fd, bytes, 0, length, cursor.pos)), session.id, reach);
        return cursor;
      });
      if (read.ok) return read.value;
      cursors.delete(session.id);
      unread.add(session.id);
      return undefined;
    };

    const seen = new Set<string>();
    const received = new Map<string, ExchangeView[]>();
    const read = sessions.map((session) => [session, update(session)] as const);
    for (const [session, cursor] of read) {
      if (cursor?.letters.found.size) received.set(session.id, [...(received.get(session.id) ?? []), ...addressed(cursor.letters, session)]);
      if (cursor?.ssh.size) received.set(session.id, [...(received.get(session.id) ?? []), ...cursor.ssh.values()]);
    }
    // What was received first: the sender's record counts only where the recipient's is not there.
    for (const sent of [false, true]) {
      for (const [session, cursor] of read) {
        for (const [key, message] of cursor?.found ?? []) {
          if ((message.sent ?? false) !== sent || seen.has(key)) continue;
          seen.add(key);
          // A fork carries messages its parent had.
          const { sessionId } = sent ? message.from : message.to;
          const owner = sessionId !== null && live.has(sessionId) ? sessionId : session.id;
          received.set(owner, [...(received.get(owner) ?? []), message]);
        }
      }
    }
    const now = Date.now();
    return sessions.map((s) => {
      const added = evidence(s, cursors.get(s.id) ?? {}, now);
      const state = added.state ?? s.state;
      const running = state === "working" || state === "waiting" || state === "blocked";
      const recent: RecentView = unread.has(s.id) ? { failed: true } : recentOf(cursors.get(s.id), running);
      const cursor = cursors.get(s.id);
      const told = cursor && !cursor.behind ? noticeOf(cursor.marks, cursor.lost) : undefined;
      const activation = cursor?.activation;
      const failure = cursor && !cursor.behind && state !== "working" ? cursor.failure?.why : undefined;
      const subagents = s.subagents.map((a) => ({ ...a, ...cursor?.letters.details.get(a.id) }));
      return { ...s, ...added, subagents, recent, ...(failure ? { failure } : {}), ...(told ? { told } : {}), ...(activation === undefined ? {} : { activation }), messages: [...s.messages, ...(received.get(s.id) ?? [])] };
    });
  };
}
