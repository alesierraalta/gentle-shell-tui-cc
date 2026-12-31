// Run on each machine as `node <package>/src/remote/serve.ts`, usually over SSH: speaks the protocol of wire.ts
// on stdin and stdout. It runs from a bare clone, so it may import only Node and this package's own files.
import { statSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { IMAGE_LIMITS } from "../attach/images.ts";
import { cleanStaged, createImageUploads, stage, stagingFolder } from "../attach/stage.ts";
import { completeFolders } from "../command-center/folder-picker.ts";
import { createHerdrForSocket, findHerdrSocket } from "../herdr/index.ts";
import { listKnownRepos, listSavedSessionDirs } from "../open-session/repos.ts";
import { type ActionOutcome, type ImageRef, sendAction } from "../protocol/actions.ts";
import { readAllSessions } from "../protocol/sessions.ts";
import { createTranscriptReader } from "../protocol/transcripts.ts";
import type { ReadResult } from "../protocol/types.ts";
import { watchAllSessions } from "../protocol/watch.ts";
import { ACTION_LIMITS, towerHubDir } from "../protocol/wire.ts";
import { imagePiece, isCleanFolderPath, lineReader, PROTOCOL_VERSION, REMOTE_LIMITS, remoteRequest, stagedText } from "./wire.ts";

// As the extension resolves them: Pi's own agent dir holds the transcripts, gentle-shell's the feed.
const piDir = process.env.PI_CODING_AGENT_DIR?.replace(/^~(?=$|\/)/, homedir()) || join(homedir(), ".pi", "agent");
const dirs = { agentDir: process.env.GENTLE_PI_AGENT_HOME || piDir, hubDir: towerHubDir() };
const withExchanges = createTranscriptReader({ agentDir: piDir, sessionDir: process.env.PI_CODING_AGENT_SESSION_DIR || null });

const stop = () => process.exit(0);
process.stdout.on("error", stop);
for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const) process.on(signal, stop);

let writing = 0;
let stale = false;
let sent = "";

function write(line: string): void {
  writing++;
  process.stdout.write(`${line}\n`, () => {
    writing--;
    if (writing === 0 && stale) publish();
  });
  // A client that stopped reading must not grow this process without end.
  if (process.stdout.writableLength > 2 * REMOTE_LIMITS.line) stop();
}
const say = (message: Record<string, unknown>) => write(JSON.stringify(message));

/** The read as JSON that fits one line: older messages give way first, then the long
 * texts of subagents, then notices, then the sessions idle the longest. */
function fitted({ sessions, skipped }: ReadResult): string {
  const room = REMOTE_LIMITS.line - 100;
  let kept = sessions;
  let body = JSON.stringify({ sessions: kept, skipped });
  for (const messages of [10, 0]) {
    if (Buffer.byteLength(body) <= room) return body;
    kept = kept.map((s) => ({ ...s, messages: s.messages.slice(Math.max(0, s.messages.length - messages)) }));
    body = JSON.stringify({ sessions: kept, skipped });
  }
  if (Buffer.byteLength(body) <= room) return body;
  kept = kept.map((s) => ({ ...s, subagents: s.subagents.map(({ asked: _asked, result: _result, failure: _failure, ...rest }) => rest) }));
  body = JSON.stringify({ sessions: kept, skipped });
  if (Buffer.byteLength(body) <= room) return body;
  kept = kept.map((s) => { const { told, ...rest } = s; return told ? rest : s; });
  body = JSON.stringify({ sessions: kept, skipped });
  kept = [...kept].sort((a, b) => b.updatedAt - a.updatedAt);
  while (Buffer.byteLength(body) > room) {
    kept = kept.slice(0, Math.floor(kept.length / 2));
    const left = { file: `${sessions.length - kept.length} sessions`, reason: "over-limit" as const, source: "desktop" as const };
    body = JSON.stringify({ sessions: kept, skipped: [left, ...skipped.slice(0, 100)] });
  }
  return body;
}

function publish(): void {
  // While the last data is still on its way, only remember that newer data is due.
  if (writing > 0) { stale = true; return; }
  stale = false;
  const { sessions, skipped } = readAllSessions(dirs);
  const body = fitted({ sessions: withExchanges(sessions), skipped });
  if (body === sent) return;
  sent = body;
  write(`{"type":"sessions","now":${Date.now()},${body.slice(1)}`);
}

let pending = 0;
const uploads = createImageUploads();
const startedRequests = new Map<string, ActionOutcome>();
const inFlightRequests = new Map<string, Promise<ActionOutcome>>();
const MAX_STARTED_CACHE = 100;

function isExistingDir(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

async function handleFolders(asked: { prefix?: unknown }): Promise<ActionOutcome> {
  const sessions = readAllSessions(dirs).sessions;
  const result = await listKnownRepos({
    machine: hostname(),
    home: homedir(),
    sessions,
    listSaved: async () => listSavedSessionDirs(join(piDir, "sessions")),
  });
  const completed = typeof asked.prefix === "string" && isAbsolute(asked.prefix)
    ? completeFolders(asked.prefix, homedir(), { home: homedir() })
    : { matches: [], truncated: false };
  const repos = result.repos.filter((r) => isCleanFolderPath(r.path, true));
  const incomplete = result.incomplete || repos.length !== result.repos.length;
  const completions = completed.matches.filter((m) => isCleanFolderPath(m, true));
  const truncated = completed.truncated || completions.length !== completed.matches.length;
  return {
    status: "accepted",
    data: {
      repos,
      incomplete,
      completions,
      truncated,
    },
  };
}

async function handleStartSession(asked: { requestId?: unknown; cwd?: unknown; text?: unknown }): Promise<ActionOutcome> {
  const requestId = asked.requestId;
  if (typeof requestId !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(requestId)) {
    return { status: "rejected", code: "invalid_action", message: "A valid request id is required" };
  }
  if (startedRequests.has(requestId)) return startedRequests.get(requestId)!;
  const existing = inFlightRequests.get(requestId);
  if (existing) return existing;
  const cwd = asked.cwd;
  if (typeof cwd !== "string" || !isAbsolute(cwd) || !isCleanFolderPath(cwd, false) || !isExistingDir(cwd)) {
    return { status: "rejected", code: "invalid_folder", message: "That folder does not exist or is not absolute" };
  }
  let text: string | null = null;
  if (asked.text !== null && asked.text !== undefined) {
    if (typeof asked.text !== "string") {
      return { status: "rejected", code: "invalid_text", message: "A prompt must be text or null" };
    }
    const normalized = asked.text.replace(/\r\n/g, "\n");
    if (normalized.length === 0 || normalized.length > ACTION_LIMITS.prompt || normalized.trim() === "") {
      return { status: "rejected", code: "invalid_text", message: `A prompt is 1 to ${ACTION_LIMITS.prompt} characters` };
    }
    if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(normalized)) {
      return { status: "rejected", code: "invalid_text", message: "A prompt cannot hold control characters" };
    }
    text = normalized;
  }
  const run = (async (): Promise<ActionOutcome> => {
    try {
      const found = await findHerdrSocket(process.env);
      if (!found.ok) return { status: "unavailable", reason: found.reason };
      const herdr = createHerdrForSocket(found.socket, process.env, [], 10_000, { preferGentleShell: true });
      const started = await herdr.start(cwd, text);
      if (started.ok) {
        return { status: "accepted", data: { tabId: started.tabId, ...(started.paneId ? { paneId: started.paneId } : {}) } };
      }
      if (started.unknown) return { status: "timeout", retracted: false };
      return { status: "rejected", code: "herdr_refused", message: started.why };
    } finally {
      inFlightRequests.delete(requestId);
    }
  })();
  inFlightRequests.set(requestId, run);
  const outcome = await run;
  if (startedRequests.size >= MAX_STARTED_CACHE) {
    const oldest = startedRequests.keys().next().value;
    if (oldest !== undefined) startedRequests.delete(oldest);
  }
  startedRequests.set(requestId, outcome);
  return outcome;
}

/** Whether the images are files of this machine's own staging folder, within the limit of one message. */
function ownImages(images: ImageRef[]): boolean {
  try {
    return images.every((i) => dirname(i.path) === stagingFolder()) && images.reduce((sum, i) => sum + statSync(i.path).size, 0) <= IMAGE_LIMITS.totalBytes;
  } catch { return false; }
}

async function handle(line: string): Promise<void> {
  let message: { id?: unknown; sessionId?: unknown; request?: unknown } | null;
  try { message = JSON.parse(line) as typeof message; } catch { return; }
  const id = message?.id;
  if (!Number.isSafeInteger(id)) return;
  const reply = (outcome: ActionOutcome) => say({ type: "outcome", id, outcome });
  const asked = message!.request as { kind?: unknown; data?: unknown } | null | undefined;
  if (asked?.kind === "stage_text") {
    const content = stagedText(asked.data);
    if (content === undefined) return reply({ status: "rejected", code: "invalid_action", message: "That is not a text to save" });
    const staged = stage(content);
    return reply(staged.ok ? { status: "accepted", data: { path: staged.path } } : { status: "rejected", code: staged.reason, message: staged.words });
  }
  if (asked?.kind === "stage_image") {
    const piece = imagePiece(asked);
    if (!piece) return reply({ status: "rejected", code: "invalid_action", message: "That is not a piece of an image" });
    const result = uploads.piece(piece);
    if (result.status === "refused") return reply({ status: "rejected", code: result.code, message: result.message });
    return reply({ status: "accepted", data: result.status === "done" ? { path: result.path } : {} });
  }
  if (asked?.kind === "folders") {
    return reply(await handleFolders(asked as { prefix?: unknown }));
  }
  if (asked?.kind === "start_session") {
    return reply(await handleStartSession(asked as { requestId?: unknown; cwd?: unknown; text?: unknown }));
  }
  // Only the staging requests may be longer.
  if (Buffer.byteLength(line) > REMOTE_LIMITS.requestLine) return;
  const request = remoteRequest(asked);
  if (!request) return reply({ status: "rejected", code: "invalid_action", message: "This cannot be done from another machine" });
  if (request.kind === "send_prompt" && request.images && !ownImages(request.images)) return reply({ status: "rejected", code: "invalid_action", message: "Those images cannot be sent from here" });
  if (pending >= REMOTE_LIMITS.pending) return reply({ status: "rejected", code: "busy", message: "Too many actions waiting" });
  const session = readAllSessions(dirs).sessions.find((s) => s.id === message!.sessionId);
  if (!session) return reply({ status: "unavailable", reason: "The session has ended" });
  pending++;
  try { reply(await sendAction(session, request)); } finally { pending--; }
}

// `platform`, `stages`, `images` and `startSession` are optional on the other side: an older one ignores them, and an older helper sends none.
say({ type: "hello", version: PROTOCOL_VERSION, hostname: hostname(), platform: process.platform, stages: true, images: true, startSession: true, now: Date.now() });
cleanStaged();
publish();
watchAllSessions(dirs, publish);
setInterval(() => { if (writing === 0) say({ type: "heartbeat", now: Date.now() }); }, REMOTE_LIMITS.heartbeatMs);
const read = lineReader(REMOTE_LIMITS.stageLine, (line) => void handle(line), () => {});
process.stdin.on("data", read).on("end", stop).on("error", stop);
