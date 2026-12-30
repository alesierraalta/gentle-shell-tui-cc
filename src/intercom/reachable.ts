// Keeps an interactive root session reachable from linked machines, through the event gentle-pi offers the program that
// hosts a session. No socket of ours, and nothing a model can call.
import { basename } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { aliasFor } from "./alias.ts";

const CHANNEL = "gentle:desktop:session-intercom/v1";
const ALIAS_TRIES = 9;

type Action = { action: "state" } | { action: "on"; alias: string };
type Result = { state: { on: boolean } } | { refused: string; noDaemon: boolean };

export interface ReachableOptions {
  /** Waits before each attempt, the last one repeating while gentle-pi answers. */
  delays?: number[];
  /** How often an opted-in session is looked at, for a daemon that stopped or an `off` by hand. */
  watchMs?: number;
}

interface Run {
  ctx: ExtensionContext;
  timer?: ReturnType<typeof setTimeout>;
  busy: boolean;
  failures: number;
  wasOn: boolean;
  /** gentle-pi said the daemon stopped answering: an `off` after that was not the person's. */
  lost: boolean;
  /** Whether a permission-prompts-off notice has already been shown for this session. */
  warned: boolean;
}

// Held on the process, so a `/reload` of this module keeps what the person turned off.
const turnedOff: Set<string> = ((globalThis as Record<symbol, unknown>)[Symbol.for("pi-command-center.intercom-off")] ??= new Set<string>()) as Set<string>;
const warnedSessions: Set<string> = ((globalThis as Record<symbol, unknown>)[Symbol.for("pi-command-center.intercom-warned")] ??= new Set<string>()) as Set<string>;

const PERMISSION_OFF = /permission prompts are off/i;

/** The session's context, with routine gentle-pi notices swallowed but permission warnings forwarded once. */
const quietly = (ctx: ExtensionContext, noticed: (message: string, type?: Parameters<ExtensionContext["ui"]["notify"]>[1]) => void): ExtensionContext =>
  Object.create(ctx, { ui: { value: Object.create(ctx.ui, { notify: { value: noticed } }) } });

export function createReachable(pi: ExtensionAPI, { delays = [1000, 2000, 5000, 15_000, 60_000], watchMs = 5000 }: ReachableOptions = {}) {
  let run: Run | undefined;

  const ask = (current: Run, action: Action) => {
    let pending: Promise<Result> | undefined;
    // The only routine notice a `state` request raises is the daemon being lost.
    const context = quietly(current.ctx, (message, type) => {
      if (PERMISSION_OFF.test(message)) {
        const sid = current.ctx.sessionManager.getSessionId();
        if (!current.warned && !warnedSessions.has(sid)) {
          current.warned = true;
          warnedSessions.add(sid);
          current.ctx.ui.notify(message, type);
        }
        return;
      }
      if (action.action === "state") current.lost = true;
    });
    pi.events.emit(CHANNEL, { context, action, respond: (result: Promise<Result>) => { pending ??= result; } });
    return pending;
  };

  const later = (current: Run, ms: number) => {
    if (current !== run) return;
    clearTimeout(current.timer);
    current.timer = setTimeout(() => void look(current), ms);
    current.timer.unref?.();
  };

  /** Another attempt after a longer wait; one nobody answers is given up. */
  const retry = (current: Run, answered: boolean) => {
    if (!answered && current.failures >= delays.length) return;
    later(current, delays[Math.min(current.failures++, delays.length - 1)]!);
  };

  const holding = (current: Run) => {
    current.wasOn = true;
    current.lost = false;
    current.failures = 0;
    later(current, watchMs);
  };

  const attempt = async (current: Run) => {
    // Emitted before the first await, so a lost daemon is noticed before the caller goes on.
    const asked = ask(current, { action: "state" });
    if (!asked) return retry(current, false);
    const now = await asked;
    if (current !== run) return;
    if (!("state" in now)) return retry(current, true);
    // On already, ours or the person's: left as it is, so no unread message is dropped.
    if (now.state.on) return holding(current);
    if (current.wasOn && !current.lost) return void turnedOff.add(current.ctx.sessionManager.getSessionId());
    const title = pi.getSessionName() || basename(current.ctx.cwd);
    for (let n = 1; n <= ALIAS_TRIES; n++) {
      const result = await ask(current, { action: "on", alias: aliasFor(title, n) });
      if (current !== run) return;
      if (result && "state" in result && result.state.on) return holding(current);
      if (!(result && "refused" in result && /already registered/.test(result.refused))) break;
    }
    retry(current, true);
  };

  const look = async (current: Run) => {
    if (current !== run || current.busy || turnedOff.has(current.ctx.sessionManager.getSessionId())) return;
    clearTimeout(current.timer);
    current.busy = true;
    // A failure is never the user's concern: it is tried again.
    try { await attempt(current); } catch { retry(current, true); } finally { current.busy = false; }
  };

  const stop = () => {
    clearTimeout(run?.timer);
    run = undefined;
  };

  return {
    stop,
    start(ctx: ExtensionContext) {
      stop();
      run = { ctx, busy: false, failures: 0, wasOn: false, lost: false, warned: false };
      // Not at once: gentle-pi's own `session_start` ends any earlier opt-in first.
      retry(run, false);
    },
    renamed() {
      if (!run) return;
      run.failures = 0;
      void look(run);
    },
    /** Looks now, before gentle-pi itself finds the daemon gone and it passes for an `off`. */
    check() {
      if (run?.wasOn) void look(run);
    },
  };
}
