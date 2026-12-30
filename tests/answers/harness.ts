// A Pi as far as the answer extension sees it: its events, one shared UI object, and ask tools running on them.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import answersExtension from "../../extensions/answers.ts";
import { readAllSessions, sendAction, type SessionView } from "../../src/protocol/index.ts";
import type { ActionRequest } from "../../src/protocol/actions.ts";
import { choiceQuestion, publish, snapshot, tempDir } from "../protocol/fixtures.ts";

export const SIGNATURE = { blocked: { kind: "question", message: "Questionnaire awaiting input" } };
export const SEND = { timeoutMs: 3000, pollMs: 10 };
export const SID = "sess-1";

export const PARAMS = {
  questions: [
    { question: "Which one?", header: "One", options: [{ label: "Red", description: "warm", preview: "```\nred\n```" }, { label: "Blue", description: "cold" }] },
    { question: "Which extras?", header: "Extras", multiSelect: true, options: [{ label: "Bell", description: "rings" }, { label: "Light", description: "shines" }, { label: "Flag", description: "waves" }] },
  ],
};

export interface Tool { execute(id: string, params: any, signal: AbortSignal | undefined, update: undefined, ctx: any): Promise<any> }

/** An ask list as gentle-pi opens it: the same tool name, arguments and `ui.custom` call. */
export const standIn: Tool = {
  async execute(_id, _params, _signal, _update, ctx) {
    const result = await ctx.ui.custom((_tui: unknown, _theme: unknown, _keys: unknown, done: (r: unknown) => void) => ({ done, render: () => [], invalidate() {} }), SIGNATURE);
    return { details: result };
  },
};

export const GENTLE_PI = process.env.GENTLE_PI_DIR ?? `${process.env.HOME}/gentle-pi`;

/** The real gentle-pi ask tool in `GENTLE_PI`, or why it is not there. */
export async function realTool(file: "ask-user-question" | "ask-user-choice"): Promise<{ tool: Tool; skip: false } | { tool: null; skip: string }> {
  const path = `${GENTLE_PI}/extensions/${file}.ts`;
  if (!existsSync(path)) return { tool: null, skip: `gentle-pi not found at ${GENTLE_PI}` };
  let tool: Tool | undefined;
  const module = (await import(path)) as { default(pi: unknown): void };
  module.default({ registerTool: (t: Tool) => { tool = t; }, on() {}, events: { emit() {}, on() {} }, registerCommand() {}, registerShortcut() {} });
  return { tool: tool!, skip: false };
}

/** A package laid out as gentle-pi, and the digests that make it an audited one for a test. */
export function standInPackage() {
  const root = tempDir("pcc-gentle-");
  const audited: Record<string, string[]> = {};
  for (const file of ["extensions/ask-user-question.ts", "lib/auto-permission-answers.ts", "lib/auto-permission-runtime.ts"]) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), file);
    audited[file] = [createHash("sha256").update(file).digest("hex")];
  }
  return { root, audited, path: join(root, "extensions", "ask-user-question.ts") };
}

export function pi({ mode = "tui", agentDir = tempDir("pcc-answers-"), sessionId = SID, real = false, gentle = standInPackage(), append }: {
  mode?: string; agentDir?: string; sessionId?: string; real?: boolean; gentle?: { path: string; audited?: Record<string, string[]> };
  /** Stands in for `pi.appendEntry`, given the session it would write to. */
  append?: (manager: SessionManager, type: string, data: unknown) => void;
} = {}) {
  process.env.GENTLE_PI_AGENT_HOME = agentDir;
  const handlers = new Map<string, Array<(event: any, ctx: any) => unknown>>();
  /** Every screen Pi was asked to show, the latest last. */
  const screens: Array<{ component: any; options: any; closed: () => boolean }> = [];
  const custom = (factory: any, options?: any) => new Promise((resolve) => {
    let closed = false;
    const done = (result: unknown) => { if (!closed) { closed = true; resolve(result); } };
    const tui = { requestRender() {}, terminal: { rows: 24 } };
    const theme = { fg: (_c: string, t: string) => t, bg: (_c: string, t: string) => t, bold: (t: string) => t };
    screens.push({ component: factory(tui, theme, undefined, done), options, closed: () => closed });
  });
  const ui = { custom };
  const manager = SessionManager.inMemory("/work/app");
  manager.newSession({ id: sessionId });
  // A real session has something in it before its agent asks.
  manager.appendCustomEntry("test.earlier", {});
  const ctx = { mode, hasUI: true, ui, cwd: "/work/app", sessionManager: manager };
  const emit = async (name: string, event: object = {}) => { for (const handler of handlers.get(name) ?? []) await handler({ type: name, ...event }, ctx); };
  const path = real ? `${GENTLE_PI}/extensions/ask-user-question.ts` : gentle.path;
  const api = {
    on: (name: string, handler: any) => { handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
    getAllTools: () => [{ name: "ask_user_question", sourceInfo: { path } }],
    appendEntry: (type: string, data: unknown) => (append ? append(manager, type, data) : void manager.appendCustomEntry(type, data)),
  };
  // The real gentle-pi is held to the digests the package ships; only the stand-in brings its own.
  (answersExtension as (api: unknown, audited?: unknown) => void)(api, real ? undefined : gentle.audited);

  /** A tool call as Pi runs it: its hooks, the execution, its end. */
  async function call(tool: Tool, params: any, { id = "call-1", name = "ask_user_question" } = {}) {
    await emit("tool_call", { toolName: name, toolCallId: id, input: params });
    const result = tool.execute(id, params, undefined, undefined, ctx).finally(() => emit("tool_execution_end", { toolName: name, toolCallId: id }));
    await new Promise((r) => setImmediate(r));
    return result;
  }
  /** Like `call`, but leaves the list open and hands back its result. */
  async function open(tool: Tool = standIn, params: any = PARAMS, options: { id?: string; name?: string } = {}) {
    await emit("tool_call", { toolName: options.name ?? "ask_user_question", toolCallId: options.id ?? "call-1", input: params });
    const result = tool.execute(options.id ?? "call-1", params, undefined, undefined, ctx)
      .finally(() => emit("tool_execution_end", { toolName: options.name ?? "ask_user_question", toolCallId: options.id ?? "call-1" }));
    await new Promise((r) => setImmediate(r));
    return { result };
  }
  return { agentDir, sessionId, manager, ctx, ui, custom, screens, emit, call, open, start: () => emit("session_start", { reason: "startup" }), shutdown: () => emit("session_shutdown", { reason: "quit" }) };
}

/** The session as the Command Center reads it, its feed saying a question of `toolCallId` waits. */
export function read(agentDir: string, toolCallId = "call-1", params: any = PARAMS, sessionId = SID): SessionView {
  const questions = params.questions.map((q: any) => ({ question: q.question, header: q.header, options: q.options, multi: q.multiSelect === true, custom: true, context: null }));
  const first = questions[0];
  publish(agentDir, snapshot({ pendingQuestion: choiceQuestion({ kind: "questionnaire", tool: "ask_user_question", toolCallId, question: first.question, header: first.header, options: first.options, multi: first.multi, questions, terminalOnly: questions.length > 1 || first.multi }) }, sessionId));
  return readAllSessions({ agentDir, hubDir: null }).sessions[0]!;
}

export const answer = (session: SessionView, answers: unknown, toolCallId = "call-1", options = SEND) =>
  sendAction(session, { kind: "answer_questions", toolCallId, answers } as unknown as ActionRequest, options);

export const ANSWERS = [{ options: [1] }, { options: [2, 0] }];
export const ROWS = [
  { questionIndex: 0, question: "Which one?", kind: "option", answer: "Blue" },
  { questionIndex: 1, question: "Which extras?", kind: "multi", answer: null, selected: ["Bell", "Flag"] },
];
