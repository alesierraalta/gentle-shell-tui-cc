// Lets the Command Center answer this session's open `ask_user_question`, whole. It touches no other screen:
// consents, permissions, tokens, editors and `ask_user_choice` are answered in the terminal that shows them.
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { type Audited, auditedAskTool } from "../src/answers/attribution.ts";
import { type AnswerHost, createAnswerHost } from "../src/answers/host.ts";
import { askParts } from "../src/answers/question.ts";

const TOOL = "ask_user_question";
/** Says in the session's own record that the answer to a call came from outside its terminal. */
const REMOTE_ANSWER = "pi-command-center.remote-answer";

type Custom = ExtensionContext["ui"]["custom"];

/** How gentle-pi opens its ask list. A release that opens it another way is left alone. */
const isAskList = (options: Parameters<Custom>[1]) => {
  const blocked = (options as { blocked?: { kind?: unknown; message?: unknown } } | undefined)?.blocked;
  return blocked?.kind === "question" && blocked.message === "Questionnaire awaiting input";
};

/** Pi passes `pi` alone; tests pass the digests of their stand-in for gentle-pi. */
export default function answers(pi: ExtensionAPI, audited?: Audited): void {
  /** The ask calls running now, by id, with the very arguments the tool was given. */
  const running = new Map<string, unknown>();
  let host: AnswerHost | undefined;
  let restore: (() => void) | undefined;

  /** Writes the mark and makes sure the session now ends in it, which is what keeps gentle-pi from recording the answer. */
  function markRemote(session: ExtensionContext["sessionManager"], toolCallId: string): boolean {
    try {
      const before = session.getLeafId();
      pi.appendEntry(REMOTE_ANSWER, { toolCallId });
      const leaf = session.getLeafId();
      const entry = leaf === null || leaf === before ? undefined : session.getEntry(leaf);
      return entry?.type === "custom" && entry.customType === REMOTE_ANSWER;
    } catch { return false; }
  }

  function wrap({ ui, sessionManager }: ExtensionContext, offer: AnswerHost): () => void {
    const original = ui.custom;
    const wrapper = ((factory, options) => {
      if (!isAskList(options)) return original.call(ui, factory, options);
      const [call] = running;
      const parts = running.size === 1 ? askParts(call![1]) : undefined;
      if (!parts) {
        offer.close();
        return original.call(ui, factory, options);
      }
      return original.call(ui, (tui, theme, keys, done) => {
        let closed = false;
        // The terminal's own answer and ours end here: the first one wins.
        const finish = (result: unknown) => {
          if (closed) return false;
          closed = true;
          offer.close();
          done(result as never);
          return true;
        };
        const list = factory(tui, theme, keys, finish);
        offer.open(call![0], parts, (rows) => finish({ cancelled: false, answers: rows }), () => markRemote(sessionManager, call![0]));
        return list;
      }, options);
    }) as Custom;
    ui.custom = wrapper;
    return () => { if (ui.custom === wrapper) ui.custom = original; };
  }

  function reset(): void {
    restore?.();
    host?.dispose();
    host = restore = undefined;
    running.clear();
  }

  pi.on("session_start", (_event, ctx) => {
    reset();
    if (ctx.mode !== "tui" || typeof ctx.ui.custom !== "function") return;
    // Where an answer from outside could count as the user's, the question stays in the terminal.
    if (!auditedAskTool(pi.getAllTools().find((tool) => tool.name === TOOL)?.sourceInfo.path, audited)) return;
    host = createAnswerHost(process.env.GENTLE_PI_AGENT_HOME || getAgentDir(), ctx.sessionManager.getSessionId());
    restore = wrap(ctx, host);
  });
  pi.on("tool_call", (event) => { if (event.toolName === TOOL) running.set(event.toolCallId, event.input); });
  pi.on("tool_execution_end", (event) => { if (running.delete(event.toolCallId)) host?.close(); });
  pi.on("session_shutdown", reset);
}
