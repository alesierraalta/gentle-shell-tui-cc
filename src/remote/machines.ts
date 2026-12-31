// The other machines, each behind one long-lived child process that runs `serve.ts` there. What a child says is
// untrusted input. No shell, no retry of an action, and nothing here waits for a machine.
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import type { ImageMime } from "../attach/images.ts";
import { isStagedImagePath, isStagedPath, shortMessage, type Staged, type StagedImage, STAGE_BYTES, TOO_LARGE } from "../attach/stage.ts";
import { isPaneId } from "../herdr/index.ts";
import { type ActionOutcome, type ActionRequest, CLEAN_DATA_ARRAY_LIMIT, cleanData } from "../protocol/actions.ts";
import { obj, type Obj, text } from "../protocol/parse.ts";
import { receivedRead } from "../protocol/received.ts";
import type { MessageView, PartyView, ReadResult, SessionView, SkippedFile } from "../protocol/types.ts";
import { sanitizeText } from "../shared/sanitize.ts";
import type { MachineConfig } from "./config.ts";
import { imagePieces, isCleanFolderPath, lineReader, PROTOCOL_VERSION, REMOTE_LIMITS, remoteRequest } from "./wire.ts";

export { loadMachines, machinesFile, type MachineConfig } from "./config.ts";

export type MachineStatus = "connecting" | "online" | "offline" | "incompatible";

export interface MachineView {
  name: string;
  /** This machine. */
  local: boolean;
  status: MachineStatus;
  /** When it was lost, on this clock; null while connecting or online. */
  since: number | null;
  reason: string | null;
  /** When it last sent data, on this clock; only told of a machine that was lost. */
  lastSeen?: number;
  /** Its system, as Node names it, when its helper told one. */
  platform?: NodeJS.Platform;
  /** True when the helper announced support for listing folders and starting sessions. */
  startSession?: boolean;
}

export interface RemoteRepo {
  path: string;
  name: string;
  label: string;
}

export type RemoteFolders =
  | { ok: true; repos: RemoteRepo[]; incomplete: boolean; completions: string[]; truncated: boolean }
  | { ok: false; code: string; message: string };

export type RemoteStartResult =
  | { ok: true; tabId: string; paneId?: string }
  | { ok: false; unknown: boolean; code: string; message: string };

/** `sessions` are the last known ones; while the machine is not online they are `unreachable` and can do nothing. */
export interface MachineRead extends MachineView { sessions: SessionView[]; skipped: SkippedFile[] }

type SendOptions = { timeoutMs?: number; signal?: AbortSignal };

export interface MachinesOptions {
  /** This machine's hostname (tests). */
  hostname?: string;
  /** How long a new connection has to deliver its first data. Default 30 s. */
  connectMs?: number;
  /** Silence after which an online machine counts as lost. Default 15 s. */
  silenceMs?: number;
  /** First and longest wait before reconnecting. Default 1 s and 30 s. */
  retryMs?: number;
  maxRetryMs?: number;
  /** Wait before retrying a machine with another protocol version. Default 5 min. */
  incompatibleRetryMs?: number;
}

export interface Machines {
  read(): MachineRead[];
  /** Calls `onChange` when anything `read` returns changed. Returns the unsubscribe function. */
  watch(onChange: () => void): () => void;
  /** Never throws and never retries. `timeout` with `retracted: false` means it may still have run. */
  send(target: { machine: string | null; id: string }, request: ActionRequest, options?: SendOptions): Promise<ActionOutcome>;
  /** Writes `text` to a private file on that machine, as `attach/stage.ts` does here. Never throws and never retries. */
  stage(machine: string, text: string, options?: SendOptions): Promise<Staged>;
  /** Copies an image to a private file on that machine, piece by piece; `timeoutMs` is each piece's. Never throws and never retries. */
  stageImage(machine: string, image: { bytes: Buffer; mimeType: ImageMime }, options?: SendOptions): Promise<StagedImage>;
  /** Lists known repos and optional folder path completions on that machine. */
  folders(machine: string, prefix?: string, options?: SendOptions): Promise<RemoteFolders>;
  /** Starts a new session in `cwd` on that machine with optional `text`. Never retries. */
  startSession(machine: string, cwd: string, text: string | null, options?: SendOptions & { requestId?: string }): Promise<RemoteStartResult>;
  close(): void;
}

export interface MergedResult extends ReadResult { machines: MachineView[] }

/** Longer than the helper's own wait for the session, so its answer arrives first. */
const SEND_TIMEOUT_MS = 20_000;
const INCOMPATIBLE_RETRY_MS = 5 * 60_000;
const OFF = { sendMessage: false, answerQuestion: false, cancelSubagent: false, abortTurn: false };
const UNKNOWN: ActionOutcome = { status: "timeout", retracted: false };

function incompatibleReason(name: string, version: unknown): string {
  if (typeof version === "number" && Number.isFinite(version)) {
    if (version < PROTOCOL_VERSION) return `protocol ${version} < ${PROTOCOL_VERSION}; update gentle-shell-tui-cc on ${name}`;
    if (version > PROTOCOL_VERSION) return `protocol ${version} > ${PROTOCOL_VERSION}; update gentle-shell-tui-cc here`;
  }
  return `protocol ${sanitizeText(String(version), 20)} vs ${PROTOCOL_VERSION}; update gentle-shell-tui-cc on ${name} or here`;
}

export { sessionKey } from "../protocol/sessions.ts";

function outcomeOf(value: unknown): ActionOutcome {
  const o = obj(value);
  switch (o?.status) {
    case "accepted": {
      const raw = obj(o.data) ?? {};
      const data = cleanData(raw) as Obj;
      if (Array.isArray(raw.repos) && raw.repos.length > CLEAN_DATA_ARRAY_LIMIT) data.incomplete = true;
      if (Array.isArray(raw.completions) && raw.completions.length > CLEAN_DATA_ARRAY_LIMIT) data.truncated = true;
      return { status: "accepted", data };
    }
    case "rejected": return { status: "rejected", code: text(o.code, 64) || "rejected", message: text(o.message) };
    case "unavailable": return { status: "unavailable", reason: text(o.reason) };
    case "timeout": return { status: "timeout", retracted: o.retracted === true };
    case "consumed": case "queued": return { status: o.status };
    default: return UNKNOWN;
  }
}

/** The child and whatever it started: each leads its own process group. */
function killTree(child: ChildProcessWithoutNullStreams): void {
  if (child.pid === undefined) return;
  try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
}

function connect(config: MachineConfig, own: string, options: MachinesOptions, changed: () => void) {
  const connectMs = options.connectMs ?? 30_000;
  const silenceMs = options.silenceMs ?? 15_000;
  const firstRetry = options.retryMs ?? 1000;
  const maxRetry = options.maxRetryMs ?? 30_000;
  const incompatibleRetryMs = options.incompatibleRetryMs ?? INCOMPATIBLE_RETRY_MS;
  const waiting = new Map<number, (outcome: ActionOutcome, raw?: Obj) => void>();
  let status: MachineStatus = "connecting";
  let since: number | null = null;
  let reason: string | null = null;
  let data: { sessions: SessionView[]; skipped: SkippedFile[] } = { sessions: [], skipped: [] };
  let child: ChildProcessWithoutNullStreams | undefined;
  let delay = firstRetry;
  let sequence = 0;
  let self = false;
  let stages = false;
  let images = false;
  let startSessionCap = false;
  let lastSeen: number | undefined;
  let platform: NodeJS.Platform | undefined;
  let deadline: NodeJS.Timeout | undefined;
  let retry: NodeJS.Timeout | undefined;
  let resume: NodeJS.Timeout | undefined;

  function drop(): void {
    clearTimeout(deadline);
    clearTimeout(resume);
    if (child) {
      killTree(child);
      for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
      child = undefined;
    }
    for (const settle of [...waiting.values()]) settle(UNKNOWN);
  }

  function lose(why: string, as: "offline" | "incompatible" = "offline"): void {
    drop();
    since ??= Date.now();
    status = as;
    reason = sanitizeText(why.replace(/\s+/g, " ").trim(), 200);
    if (as === "incompatible") {
      retry = setTimeout(start, incompatibleRetryMs);
    } else {
      retry = setTimeout(start, delay);
      delay = Math.min(delay * 2, maxRetry);
    }
    changed();
  }

  const expect = (ms: number) => {
    clearTimeout(deadline);
    deadline = setTimeout(() => lose(`no answer for ${Math.round(ms / 1000)} s`), ms);
  };

  function start(): void {
    let greeted = false;
    let offset = 0;
    let complaint = "";
    /** The newest data of the chunk being read: older lines of the same chunk are never looked into. */
    let latest: Obj | undefined;
    let spawned: ChildProcessWithoutNullStreams;
    try {
      // Detached: its own group to kill, and no terminal for a password prompt to write on.
      spawned = spawn(config.command[0]!, config.command.slice(1), { stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
    } catch (error) {
      return lose((error as Error).message);
    }
    child = spawned;
    const current = () => child === spawned;
    expect(connectMs);

    const receive = (line: string) => {
      if (!current()) return;
      let message: Obj | undefined;
      try { message = obj(JSON.parse(line)); } catch { /* handled below */ }
      if (!message || (!greeted && message.type !== "hello")) return lose("it sent something that is not the protocol");
      if (message.type === "hello") {
        if (message.version !== PROTOCOL_VERSION) return lose(incompatibleReason(config.name, message.version), "incompatible");
        const theirs = text(message.hostname, 255).toLowerCase();
        if (theirs === own) { self = true; drop(); return changed(); }
        if (config.name.toLowerCase() === own) return lose("its name is this machine's hostname");
        platform = (["linux", "darwin", "win32"] as const).find((known) => known === message.platform);
        offset = typeof message.now === "number" && Number.isFinite(message.now) ? Date.now() - message.now : 0;
        stages = message.stages === true;
        images = message.images === true;
        startSessionCap = message.startSession === true;
        greeted = true;
      } else if (message.type === "sessions") {
        latest = message;
      } else if (message.type === "heartbeat") {
        delay = firstRetry;
      } else if (message.type === "outcome" && typeof message.id === "number") {
        waiting.get(message.id)?.(outcomeOf(message.outcome), obj(obj(message.outcome)?.data));
      }
    };
    const apply = () => {
      const message = latest;
      latest = undefined;
      if (!message || !current()) return;
      const before = performance.now();
      data = receivedRead(message, config.name, (at) => at + offset);
      status = "online";
      since = reason = null;
      lastSeen = Date.now();
      expect(silenceMs);
      changed();
      // A machine that floods gets at most about a fifth of this process.
      spawned.stdout.pause();
      clearTimeout(resume);
      resume = setTimeout(() => spawned.stdout.resume(), Math.max(50, 4 * (performance.now() - before)));
    };
    const push = lineReader(REMOTE_LIMITS.line, receive, () => { if (current()) lose("it sent a line that is too long"); });
    spawned.stdout.on("data", (chunk: Buffer) => {
      if (!current()) return;
      if (status === "online") {
        expect(silenceMs);
        lastSeen = Date.now();
      }
      push(chunk);
      apply();
    });
    spawned.stderr.on("data", (chunk: Buffer) => { complaint = (complaint + chunk.toString("utf8")).slice(-2000); });
    for (const stream of [spawned.stdin, spawned.stdout, spawned.stderr]) stream.on("error", () => {});
    spawned.on("error", (error) => { if (current()) lose(error.message); });
    // Whatever it left behind would hold the pipes open.
    spawned.on("exit", () => killTree(spawned));
    spawned.on("close", (code, signal) => {
      if (!current()) return;
      const said = sanitizeText(complaint, 2000).split("\n").map((l) => l.trim()).filter((l) => l && !/^at |^Node\.js v/.test(l)).at(-1);
      lose(said ?? (signal ? `ended by ${signal}` : `exited with code ${code}`));
    });
  }

  const oldForImages = `The helper on ${config.name} is too old to take images. Update it there. Your message is still here.`;
  const oldForStart = `The helper on ${config.name} is too old to start sessions. Update it there.`;

  function askWithRaw(message: Obj, maxLine: number, { timeoutMs = SEND_TIMEOUT_MS, signal }: SendOptions): Promise<{ outcome: ActionOutcome; raw?: Obj }> {
    if (self || status !== "online" || !child) return Promise.resolve({ outcome: { status: "unavailable", reason: "The machine is not connected" } });
    if (signal?.aborted) return Promise.resolve({ outcome: { status: "unavailable", reason: "Cancelled before it was sent" } });
    const id = ++sequence;
    const line = JSON.stringify({ id, ...message });
    if (Buffer.byteLength(line) > maxLine) {
      return Promise.resolve({
        outcome: {
          status: "rejected",
          code: "too_large",
          message: `This message with its images or text is too large to send to ${config.name}. Nothing was sent.`,
        },
      });
    }
    if (waiting.size >= REMOTE_LIMITS.pending) return Promise.resolve({ outcome: { status: "unavailable", reason: "Too many actions waiting for this machine" } });
    const stdin = child.stdin;
    return new Promise((resolve) => {
      const settle = (outcome: ActionOutcome, raw?: Obj) => {
        waiting.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", unknown);
        resolve({ outcome, raw });
      };
      const unknown = () => settle(UNKNOWN);
      const timer = setTimeout(unknown, timeoutMs);
      signal?.addEventListener("abort", unknown, { once: true });
      waiting.set(id, settle);
      stdin.write(`${line}\n`);
    });
  }

  const ask = (message: Obj, maxLine: number, options: SendOptions): Promise<ActionOutcome> =>
    askWithRaw(message, maxLine, options).then((r) => r.outcome);

  start();

  return {
    name: config.name,
    read(): MachineRead | undefined {
      if (self) return undefined;
      const sessions = status === "online" ? data.sessions : data.sessions.map((s) => ({ ...s, unreachable: true, capabilities: { ...OFF } }));
      return { name: config.name, local: false, status, since, reason, ...(status !== "online" && lastSeen !== undefined ? { lastSeen } : {}), ...(platform ? { platform } : {}), ...(startSessionCap ? { startSession: true } : {}), sessions, skipped: data.skipped };
    },
    send(sessionId: string, request: ActionRequest, options: SendOptions): Promise<ActionOutcome> {
      // An older helper would drop the images and send the text alone.
      if (status === "online" && !images && request.kind === "send_prompt" && request.images) return Promise.resolve({ status: "rejected", code: "unsupported", message: oldForImages });
      return ask({ sessionId, request }, REMOTE_LIMITS.requestLine, options);
    },
    async stage(content: string, options: SendOptions): Promise<Staged> {
      const failed = (words: string): Staged => ({ ok: false, reason: "unavailable", words });
      const away = "Its machine is out of reach. Your message is still here.";
      if (self || status !== "online") return failed(away);
      if (!stages) return { ok: false, reason: "old-helper", words: `The helper on ${config.name} is too old to take a long message. Update it there. Your message is still here.` };
      const body = Buffer.from(content, "utf8");
      if (body.length > STAGE_BYTES) return { ok: false, reason: "too-large", words: TOO_LARGE };
      const outcome = await ask({ request: { kind: "stage_text", data: body.toString("base64") } }, REMOTE_LIMITS.stageLine, options);
      if (outcome.status === "rejected") return failed(outcome.message);
      if (outcome.status === "unavailable") return failed(away);
      if (outcome.status !== "accepted") return failed(`${config.name} didn't answer in time. Your message is still here.`);
      const path = typeof outcome.data.path === "string" ? outcome.data.path : "";
      if (!isStagedPath(path)) return failed(`${config.name} didn't say where it saved the message. Your message is still here.`);
      return { ok: true, path, message: shortMessage(path) };
    },
    async stageImage(image: { bytes: Buffer; mimeType: ImageMime }, options: SendOptions): Promise<StagedImage> {
      const failed = (words: string): StagedImage => ({ ok: false, reason: "unavailable", words });
      const away = "Its machine is out of reach. Your message is still here.";
      if (self || status !== "online") return failed(away);
      if (!images) return { ok: false, reason: "old-helper", words: oldForImages };
      let path = "";
      for (const piece of imagePieces(image)) {
        const outcome = await ask({ request: piece }, REMOTE_LIMITS.stageLine, options);
        if (outcome.status === "rejected") return failed(outcome.message);
        if (outcome.status === "unavailable") return failed(away);
        if (outcome.status !== "accepted") return failed(`${config.name} didn't answer in time. Your message is still here.`);
        path = typeof outcome.data.path === "string" ? outcome.data.path : "";
      }
      if (!isStagedImagePath(path)) return failed(`${config.name} didn't say where it saved the image. Your message is still here.`);
      return { ok: true, path };
    },
    async folders(prefix?: string, options: SendOptions = {}): Promise<RemoteFolders> {
      if (self || status !== "online") return { ok: false, code: "unavailable", message: "The machine is not connected" };
      if (!startSessionCap) return { ok: false, code: "old-helper", message: oldForStart };
      const { outcome, raw } = await askWithRaw({ request: { kind: "folders", ...(prefix === undefined ? {} : { prefix }) } }, REMOTE_LIMITS.requestLine, options);
      if (outcome.status === "accepted") {
        const source = raw ?? {};
        const rawRepos = Array.isArray(source.repos) ? source.repos : [];
        let incomplete = source.incomplete === true || !Array.isArray(source.repos) || rawRepos.length > CLEAN_DATA_ARRAY_LIMIT;
        const repos: RemoteRepo[] = [];
        for (const entry of rawRepos.slice(0, CLEAN_DATA_ARRAY_LIMIT)) {
          const r = obj(entry);
          if (!r || !isCleanFolderPath(r.path, true) || typeof r.name !== "string" || typeof r.label !== "string") {
            incomplete = true;
            continue;
          }
          const name = sanitizeText(r.name, 256).replace(/[\t\r\n]/g, "");
          const label = sanitizeText(r.label, 256).replace(/[\t\r\n]/g, "");
          repos.push({ path: r.path, name, label });
        }
        const rawCompletions = Array.isArray(source.completions) ? source.completions : [];
        let truncated = source.truncated === true || !Array.isArray(source.completions) || rawCompletions.length > CLEAN_DATA_ARRAY_LIMIT;
        const completions: string[] = [];
        for (const entry of rawCompletions.slice(0, CLEAN_DATA_ARRAY_LIMIT)) {
          if (!isCleanFolderPath(entry, true)) {
            truncated = true;
            incomplete = true;
            continue;
          }
          completions.push(entry);
        }
        return { ok: true, repos, incomplete, completions, truncated };
      }
      if (outcome.status === "rejected") {
        return outcome.code === "invalid_action"
          ? { ok: false, code: "old-helper", message: oldForStart }
          : { ok: false, code: outcome.code, message: outcome.message };
      }
      if (outcome.status === "unavailable") return { ok: false, code: "unavailable", message: outcome.reason };
      return { ok: false, code: "timeout", message: `${config.name} didn't answer in time.` };
    },
    async startSession(cwd: string, text: string | null, options: SendOptions & { requestId?: string } = {}): Promise<RemoteStartResult> {
      if (self || status !== "online") return { ok: false, unknown: false, code: "unavailable", message: "The machine is not connected" };
      if (!startSessionCap) return { ok: false, unknown: false, code: "old-helper", message: oldForStart };
      const requestId = options.requestId ?? randomUUID();
      const outcome = await ask({ request: { kind: "start_session", requestId, cwd, text } }, REMOTE_LIMITS.requestLine, options);
      if (outcome.status === "accepted") {
        const tabId = outcome.data.tabId;
        const paneId = outcome.data.paneId;
        if (!isPaneId(tabId) || (paneId !== undefined && !isPaneId(paneId))) {
          return {
            ok: false,
            unknown: true,
            code: "invalid_response",
            message: `${config.name} did not return a valid tab or pane id. Look there before you send it again.`,
          };
        }
        return { ok: true, tabId, ...(paneId !== undefined ? { paneId } : {}) };
      }
      if (outcome.status === "timeout") {
        return { ok: false, unknown: true, code: "timeout", message: `The connection to ${config.name} ended before it said whether the session started.` };
      }
      if (outcome.status === "rejected") {
        return outcome.code === "invalid_action"
          ? { ok: false, unknown: false, code: "old-helper", message: oldForStart }
          : { ok: false, unknown: false, code: outcome.code, message: outcome.message };
      }
      if (outcome.status === "unavailable") return { ok: false, unknown: false, code: "unavailable", message: outcome.reason };
      return { ok: false, unknown: true, code: outcome.status, message: `The connection to ${config.name} ended before it said whether the session started.` };
    },
    kill: () => { if (child) killTree(child); },
    close(): void {
      clearTimeout(retry);
      drop();
      status = "offline";
    },
  };
}

/** Starts connecting to every machine at once. `close` it, or its children live as long as this process. */
export function createMachines(configs: MachineConfig[], options: MachinesOptions = {}): Machines {
  const listeners = new Set<() => void>();
  let closed = false;
  const changed = () => {
    for (const listener of listeners) {
      try { listener(); } catch { /* the listener's problem */ }
    }
  };
  const own = (options.hostname ?? hostname()).toLowerCase();
  const all = configs.map((config) => connect(config, own, options, changed));
  const killAll = () => { for (const machine of all) machine.kill(); };
  process.on("exit", killAll);

  return {
    read: () => all.flatMap((machine) => machine.read() ?? []),
    watch(onChange) {
      listeners.add(onChange);
      return () => { listeners.delete(onChange); };
    },
    async send(target, request, sendOptions = {}) {
      const allowed = remoteRequest(request);
      if (!allowed) return { status: "rejected", code: "invalid_action", message: "This cannot be done from another machine" };
      const machine = all.find((m) => m.name === target.machine);
      if (closed || !machine) return { status: "unavailable", reason: "The machine is not connected" };
      return machine.send(target.id, allowed, sendOptions);
    },
    async stage(name, content, stageOptions = {}) {
      const machine = all.find((m) => m.name === name);
      if (closed || !machine) return { ok: false, reason: "unavailable", words: "Its machine is out of reach. Your message is still here." };
      return machine.stage(content, stageOptions);
    },
    async stageImage(name, image, imageOptions = {}) {
      const machine = all.find((m) => m.name === name);
      if (closed || !machine) return { ok: false, reason: "unavailable", words: "Its machine is out of reach. Your message is still here." };
      return machine.stageImage(image, imageOptions);
    },
    async folders(name, prefix, folderOptions = {}) {
      const machine = all.find((m) => m.name === name);
      if (closed || !machine) return { ok: false, code: "unavailable", message: "The machine is not connected" };
      return machine.folders(prefix, folderOptions);
    },
    async startSession(name, cwd, text, startOptions = {}) {
      const machine = all.find((m) => m.name === name);
      if (closed || !machine) return { ok: false, unknown: false, code: "unavailable", message: "The machine is not connected" };
      return machine.startSession(cwd, text, startOptions);
    },
    close() {
      if (closed) return;
      closed = true;
      process.off("exit", killAll);
      listeners.clear();
      for (const machine of all) machine.close();
    },
  };
}

/** One result for the view: the local read and every machine's, each session and link carrying its machine. */
export function mergeMachines(local: ReadResult, localName: string, remote: MachineRead[]): MergedResult {
  const here = (party: PartyView): PartyView => (party.sessionId === null ? party : { ...party, machine: localName });
  const stamp = (message: MessageView): MessageView => (typeof message.from === "string" ? message : { ...message, from: here(message.from), to: here((message as { to: PartyView }).to) });
  return {
    sessions: [...local.sessions.map((s) => ({ ...s, machine: localName, messages: s.messages.map(stamp) })), ...remote.flatMap((m) => m.sessions)],
    skipped: [...local.skipped, ...remote.flatMap((m) => m.skipped)],
    machines: [
      { name: localName, local: true, status: "online", since: null, reason: null },
      ...remote.map(({ sessions: _sessions, skipped: _skipped, ...view }) => view),
    ],
  };
}
