import type { EventBus } from "@earendil-works/pi-coding-agent";
// Drives the overlay the way Pi does: raw key data in, rendered lines out. Protocol calls are recorded.
import { KeybindingsManager, stripTerminalSequences, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { CommandCenter, type Drafts } from "../../src/command-center/view.ts";
import type { ActionOutcome, ActionRequest, ActionTarget, QuestionView, SessionView, SkippedFile, SubagentView } from "../../src/protocol/index.ts";
import type { MachineView, RemoteFolders, RemoteStartResult } from "../../src/remote/machines.ts";
import type { Focused, Herdr, Started, Closed, Inspected, Target } from "../../src/herdr/index.ts";
import type { Staged, StagedImage } from "../../src/attach/stage.ts";
import type { ClipboardResult } from "../../src/attach/clipboard.ts";
import type { ImageMime } from "../../src/attach/images.ts";

export const KEY = { up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", enter: "\r", esc: "\x1b", pageUp: "\x1b[5~", pageDown: "\x1b[6~" };

/** A row of the panel without the rim of its box. */
export const unboxed = (line: string) => (/^ ?[╭╰]?─+[╮╯]$/.test(line) ? "" : line.replace(/ │$/, "").trimEnd());

/** Working, in a Herdr pane: closing it asks first. */
export const busy = (id: string, overrides: Partial<SessionView> = {}) => session(id, { herdr: { paneId: `w1:${id}` }, pid: 41, ...overrides });

export function session(id: string, overrides: Partial<SessionView> = {}): SessionView {
  return {
    id, name: id, machine: "pc", source: "both", agentDir: "/a", hubDir: "/h", file: `${id}.json`, pid: 1, mode: "interactive",
    project: { cwd: `/work/${id}-repo`, branch: "main", dirty: 0 }, model: { id: "gpt-x", provider: "openai", effort: "high" },
    permission: null, contextPercent: 42, cost: 1, state: "working", activityLabel: "Working", phase: null, blockedLabel: null,
    tasks: { items: [], done: 0, total: 0, open: 0, current: null }, subagents: [], activeSubagents: 0, jobs: { running: [], recent: [] },
    question: null, messages: [], notice: null,
    capabilities: { sendMessage: true, answerQuestion: false, cancelSubagent: false, abortTurn: true }, updatedAt: 1,
    ...overrides,
  };
}

export function subagent(id: string, overrides: Partial<SubagentView> = {}): SubagentView {
  return { id, name: id, state: "running", step: "editing", model: "m", thinking: null, tokens: 1, cost: 0, running: true, ...overrides };
}

export function question(overrides: Partial<QuestionView> = {}): QuestionView {
  const base = { question: "Proceed?", header: null, options: [{ label: "Yes", description: null }, { label: "No", description: "stop here" }], multi: false, custom: true, ...overrides };
  return { kind: "choice", toolCallId: "call-1", promptKind: null, parts: [base], answerable: true, openedAt: null, ...base };
}

export const asking = (id: string, q: Partial<QuestionView> = {}) => session(id, {
  state: "blocked", question: question(q), capabilities: { sendMessage: true, answerQuestion: q.answerable !== false, cancelSubagent: false, abortTurn: true },
});

const plain = { fg: (_color: string, text: string) => text, bold: (text: string) => text };

export function open(sessions: SessionView[], options: { minimal?: boolean; saveMinimal?: (on: boolean) => void; cols?: number; rows?: number; current?: string; skipped?: SkippedFile[]; theme?: typeof plain; drafts?: Drafts; machines?: MachineView[]; warnings?: string[]; cwd?: string; herdr?: boolean; workspaceFolders?: () => Promise<string[]>; focus?: Focused; machine?: string; file?: (id: string) => string | null; pane?: () => "there" | "gone" | "unknown"; inspect?: Inspected | ((target: Target) => Inspected); events?: Pick<EventBus, "emit">; stage?: (machine: string, text: string, options: { signal: AbortSignal }) => Promise<Staged>; clipboard?: () => Promise<ClipboardResult>; stageImage?: (machine: string, image: { bytes: Buffer; mimeType: ImageMime }, options: { signal: AbortSignal }) => Promise<StagedImage>; remoteFolders?: (machine: string, prefix?: string, options?: { signal?: AbortSignal }) => Promise<RemoteFolders>; startRemoteSession?: (machine: string, cwd: string, text: string | null, options?: { requestId?: string; signal?: AbortSignal }) => Promise<RemoteStartResult> } = {}) {
  const state = { sessions, machines: options.machines, skipped: options.skipped ?? [], cols: options.cols ?? 80, rows: options.rows ?? 40, closed: 0, renders: 0, watching: false };
  const sent: Array<{ target: ActionTarget & { machine: string | null }; request: ActionRequest }> = [];
  const settlers: Array<(outcome: ActionOutcome) => void> = [];
  const signals: AbortSignal[] = [];
  let changed = () => {};
  const started: Array<{ cwd: string; text: string }> = [];
  const starts: Array<(result: Started) => void> = [];
  const asked: string[] = [];
  const opened: string[] = [];
  const copied: string[] = [];
  const closed: Target[] = [];
  const closes: Array<(result: Closed) => void> = [];
  const resumed: Array<{ cwd: string; file: string; live: string[] }> = [];
  const resumes: Array<(result: Started) => void> = [];
  const herdr: Herdr = {
    start: (cwd, text) => { started.push({ cwd, text: text as string }); return new Promise((resolve) => starts.push(resolve)); },
    show: async (tabId) => { asked.push(`show ${tabId}`); return true; },
    focus: async ({ paneId, pid, machine }) => { asked.push(`focus ${machine ?? "here"} ${paneId} ${pid}`); return options.focus ?? "focused"; },
    close: (target) => { closed.push(target); return new Promise((resolve) => closes.push(resolve)); },
    resume: (cwd, file, live) => { resumed.push({ cwd, file, live: live.map((s) => s.id) }); return new Promise((resolve) => resumes.push(resolve)); },
    inspect: async (target) => typeof options.inspect === "function" ? options.inspect(target) : options.inspect ?? "session",
    pane: async () => options.pane?.() ?? "there",
    ...(options.workspaceFolders ? { workspaceFolders: options.workspaceFolders } : {}),
  };
  const center = new CommandCenter({
    theme: options.theme ?? plain,
    keybindings: new KeybindingsManager(TUI_KEYBINDINGS),
    rows: () => state.rows,
    requestRender: () => { state.renders++; },
    close: () => { state.closed++; },
    machine: "pc",
    currentSessionId: options.current ?? null,
    drafts: options.drafts,
    cwd: options.cwd ?? "/work/here",
    herdr: options.herdr === false ? null : herdr,
    sessionFile: options.file,
    warnings: options.warnings,
    remoteFolders: options.remoteFolders,
    startRemoteSession: options.startRemoteSession,
    minimal: options.minimal,
    saveMinimal: options.saveMinimal,
    open: async (at) => { opened.push(at); return true; },
    copy: async (at) => { copied.push(at); },
    read: () => ({ sessions: state.sessions, skipped: state.skipped, ...(state.machines ? { machines: state.machines } : {}) }),
    watch: (onChange) => { changed = onChange; state.watching = true; return () => { state.watching = false; }; },
    send: (target, request, { signal }) => { signals.push(signal); sent.push({ target, request }); return new Promise((resolve) => settlers.push(resolve)); },
    ...(options.stage ? { stage: options.stage } : {}),
    ...(options.events ? { events: options.events } : {}),
    ...(options.clipboard ? { clipboard: options.clipboard } : {}),
    ...(options.stageImage ? { stageImage: options.stageImage } : {}),
  });
  center.focused = true;
  const lines = () => center.render(state.cols).map(stripTerminalSequences);
  const mouse = (type: "click" | "wheel", x: number, y: number, extra: { clickCount?: number; wheelDelta?: number } = {}) =>
    center.handleMouse({ type, button: type === "wheel" ? "none" : "left", x, y, screenX: x, screenY: y, width: state.cols, height: state.rows, shift: false, alt: false, ctrl: false, ...extra });
  /** Where the first line showing this text has it. */
  const at = (text: string) => {
    const shown = lines();
    const y = shown.findIndex((line) => line.includes(text));
    if (y < 0) throw new Error(`Not on screen: ${text}\n${shown.join("\n")}`);
    return { x: shown[y]!.indexOf(text), y };
  };
  return {
    center, state, closed, resumed, sent, signals,
    /** Lets what was asked of Herdr and the files be answered and drawn. */
    tick: () => new Promise<void>((r) => setImmediate(r)),
    finishClose: async (result: Closed, index = closes.length - 1) => { closes[index]!(result); await new Promise((r) => setImmediate(r)); },
    finishResume: async (result: Started, index = resumes.length - 1) => { resumes[index]!(result); await new Promise((r) => setImmediate(r)); }, started, asked, opened, copied,
    /** Presses keys with a frame drawn after each, as Pi does. */
    hit: (...keys: string[]) => { for (const key of keys) { center.render(state.cols); center.handleInput(key); center.render(state.cols); } },
    finishStart: async (result: Started, index = starts.length - 1) => { starts[index]!(result); await new Promise((r) => setImmediate(r)); },
    press: (...keys: string[]) => { for (const key of keys) center.handleInput(key); },
    type: (text: string) => { for (const char of text) center.handleInput(char); center.render(state.cols); },
    lines,
    at,
    clickAt: (x: number, y: number, clickCount = 1) => mouse("click", x, y, { clickCount }),
    /** Clicks the text where the last frame drew it. */
    click: (text: string, clickCount = 1) => { const { x, y } = at(text); mouse("click", x, y, { clickCount }); },
    /** Clicks the text where the map drew it, left of the panel. */
    card: (text: string) => {
      const all = lines();
      const wide = all[0]?.length ?? 0;
      const width = wide >= 116 ? wide - Math.min(64, Math.max(46, Math.floor(wide * 0.32))) - 1 : wide;
      const map = all.map((line) => line.slice(0, width));
      const y = map.findIndex((line) => line.includes(text) && !/ ⌄|Open session|New session/.test(line));
      if (y < 0) throw new Error(`Not on the map: ${text}\n${all.join("\n")}`);
      mouse("click", map[y]!.indexOf(text), y, { clickCount: 1 });
    },
    wheel: (x: number, y: number, wheelDelta: number) => mouse("wheel", x, y, { wheelDelta }),
    screen: () => center.render(state.cols).map(stripTerminalSequences).join("\n"),
    /** Publishes a new fleet and lets the watcher report it. */
    update: (next: SessionView[], machines = state.machines) => { state.sessions = next; state.machines = machines; changed(); },
    /** Publishes a new fleet the watcher has not reported yet. */
    publishQuietly: (next: SessionView[], machines = state.machines) => { state.sessions = next; state.machines = machines; },
    settle: async (outcome: ActionOutcome, index = settlers.length - 1) => { settlers[index]!(outcome); await new Promise((r) => setImmediate(r)); },
  };
}

/** Chooses a card, pastes the text and presses Enter, reading it to the top first when asked. */
export const sendToCard = (ui: ReturnType<typeof open>, name: string, text: string, scroll = false) => {
  ui.screen();
  ui.card(name);
  ui.screen();
  ui.press(`\x1b[200~${text}\x1b[201~`);
  ui.screen();
  if (scroll) {
    for (let i = 0; i < 60 && ui.screen().includes("more above"); i++) ui.hit(KEY.pageUp);
  }
  ui.hit(KEY.enter);
};
