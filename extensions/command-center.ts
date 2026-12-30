// /command-center: every live Pi session, its agents, questions and messages, in a full-screen overlay.
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { copyToClipboard, type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { readClipboardImage } from "../src/attach/clipboard.ts";
import { stage } from "../src/attach/stage.ts";
import { needsYou, noteFinished } from "../src/command-center/fleet.ts";
import { attachStore, Launches } from "../src/command-center/launches.ts";
import { systemOpener } from "../src/command-center/open.ts";
import { createFirstPromptTitles } from "../src/command-center/titles.ts";
import { CommandCenter, carriedOver, type Drafts } from "../src/command-center/view.ts";
import { createHerdr } from "../src/herdr/index.ts";
import { createMachines, loadMachines, type Machines, machinesFile, mergeMachines } from "../src/remote/machines.ts";
import { loadMinimal, saveMinimal } from "../src/remote/config.ts";
import { sessionKey } from "../src/protocol/sessions.ts";
import { type ActionOutcome, createTranscriptReader, readAllSessions, sendAction, type SessionView, towerHubDir, watchAllSessions } from "../src/protocol/index.ts";
import { sessionFile } from "../src/protocol/transcripts.ts";
import type { ImageRef } from "../src/protocol/actions.ts";

const DRAFTS = Symbol.for("pi-command-center.drafts");
const STATUS = "command-center";
/** How often the footer's count is read again while the Command Center is closed. */
const POLL_MS = 10_000;

// gentle-pi resolves the home it publishes to in this order.
const sourceDirs = () => ({ agentDir: process.env.GENTLE_PI_AGENT_HOME || getAgentDir(), hubDir: towerHubDir() });

export default function commandCenter(pi: ExtensionAPI): void {
  let close: (() => void) | undefined;
  // On the process, not the extension instance: a reload or a session switch loads it again. Never on disk.
  const kept = globalThis as { [DRAFTS]?: Drafts };
  const drafts = (kept[DRAFTS] = carriedOver(kept[DRAFTS], hostname()));

  const launches = (drafts.launches ??= new Launches());

  let poll: ReturnType<typeof setInterval> | undefined;

  /** The other sessions that need the user. The overlay shows its own, so nothing is read while it is open. */
  const count = (ctx: ExtensionContext) => {
    if (close) return;
    const own = ctx.sessionManager.getSessionId();
    const machine = hostname();
    const { sessions } = readAllSessions({ ...sourceDirs(), machine });
    // The count stays local: nothing is held open to other machines while the Command Center is closed.
    noteFinished(drafts.finished, sessions, sessionKey({ machine, id: own }), (name) => name === machine);
    const asking = sessions.filter((s) => s.id !== own && needsYou(s)).length;
    ctx.ui.setStatus(STATUS, asking ? ctx.ui.theme.fg("warning", `Command Center · ${asking} need${asking === 1 ? "s" : ""} you`) : undefined);
  };

  let compacting = false;
  pi.on("session_before_compact", () => { compacting = true; });
  pi.on("session_compact", () => { compacting = false; });
  pi.on("session_compact_failed", () => { compacting = false; });

  /** The session this overlay is open in. Pi reports the overlay as a prompt that waits for the user, which is no question of the session. */
  const own = (ctx: ExtensionContext, s: SessionView): SessionView => {
    const reachable = { ...s, capabilities: { ...s.capabilities, sendMessage: true } };
    if (s.question?.kind !== "prompt" || s.question.toolCallId !== null) return reachable;
    return { ...reachable, question: null, state: s.state === "blocked" ? (ctx.isIdle() ? "idle" : "working") : s.state };
  };

  /** A message to the session this overlay is open in. Its inbox refuses one while the overlay waits; the rules are gentle-pi's (`sendPrompt`). */
  const tellOwn = (ctx: ExtensionContext, text: string, images: ImageRef[] = []): ActionOutcome => {
    const prompt = text.trim();
    const command = prompt.startsWith("/") ? pi.getCommands().find((c) => c.name === prompt.slice(1).split(/\s/, 1)[0]) : undefined;
    const refused = prompt.startsWith("!") ? "Close the Command Center to run ! shell commands"
      : command?.source === "extension" ? "Close the Command Center to run /commands"
      : compacting ? "This session is compacting; send it when that ends"
      : images.length && !ctx.model?.input.includes("image") ? `${ctx.model?.id ?? "This model"} does not accept images. Switch to a model with image input, or remove the attachments.`
      : undefined;
    if (refused) return { status: "rejected", code: "not_sent", message: refused };
    const queued = !ctx.isIdle();
    // The paths are our own staged copies.
    const content = images.length
      ? [{ type: "text" as const, text: prompt }, ...images.map((image) => ({ type: "image" as const, mimeType: image.mimeType, data: readFileSync(image.path).toString("base64") }))]
      : prompt;
    pi.sendUserMessage(content, { deliverAs: "steer", expandPromptTemplates: command !== undefined });
    return { status: "accepted", data: { queued } };
  };

  const open = async (ctx: ExtensionContext) => {
    // Thrown, not notified: notifications go nowhere in print mode, while a command's error is always reported.
    if (ctx.mode !== "tui") throw new Error("The Command Center needs Pi's terminal UI; run pi interactively");
    if (close) return;
    const dirs = sourceDirs();
    const machine = hostname();
    // Transcripts are Pi's own files: its agent dir, and the session directory this Pi was configured with.
    const transcripts = { agentDir: getAgentDir(), sessionDir: ctx.sessionManager.getSessionDir() || null };
    const withExchanges = createTranscriptReader(transcripts);
    const titled = createFirstPromptTitles((id, cwd) => sessionFile(transcripts, id, cwd));
    attachStore(drafts, dirs.agentDir, machine);
    let others: Machines | undefined;
    const leave = () => { others?.close(); others = undefined; };
    try {
      await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
        // Quit, reload and switches close the machines at once, not when the overlay's promise settles.
        close = () => { leave(); done(); };
        const config = loadMachines(machinesFile(dirs.agentDir));
        // Connections are begun here and never waited for.
        if (config.machines.length) others = createMachines(config.machines, { hostname: machine });
        return new CommandCenter({
          warnings: config.warnings,
          minimal: loadMinimal(machinesFile(dirs.agentDir)),
          saveMinimal: (on) => saveMinimal(machinesFile(dirs.agentDir), on),
          theme, keybindings, machine, drafts,
          events: pi.events,
          rows: () => tui.terminal.rows,
          requestRender: () => tui.requestRender(),
          close: () => done(),
          currentSessionId: ctx.sessionManager.getSessionId(),
          cwd: ctx.cwd,
          herdr: createHerdr(process.env, config.machines),
          sessionFile: (id, cwd) => sessionFile(transcripts, id, cwd),
          // Read after the overlay has closed, so it uses nothing of `ctx`.
          peek: () => titled(withExchanges(readAllSessions({ ...dirs, machine }).sessions)).map((s) => ({ ...s, machine })),
          open: systemOpener(),
          copy: copyToClipboard,
          clipboard: () => readClipboardImage(),
          stageImage: (name, image, options) => others?.stageImage(name, image, options) ?? Promise.resolve({ ok: false, reason: "unavailable", words: "Its machine is out of reach. Your message is still here." }),
          read: () => {
            const { sessions, skipped } = readAllSessions({ ...dirs, machine });
            const local = { sessions: titled(withExchanges(sessions.map((s) => (s.id === ctx.sessionManager.getSessionId() ? own(ctx, s) : s)))), skipped };
            return others ? mergeMachines(local, machine, others.read()) : local;
          },
          watch: (onChange) => {
            const unwatch = [watchAllSessions(dirs, onChange), others?.watch(onChange)];
            return () => { for (const stop of unwatch) stop?.(); };
          },
          send: async (target, request, options) => {
            if (target.machine !== machine) return others?.send(target, request, options) ?? { status: "unavailable", reason: "The machine is not connected" };
            return target.id === ctx.sessionManager.getSessionId() && request.kind === "send_prompt" ? tellOwn(ctx, request.text, request.images) : sendAction(target, request, options);
          },
          stage: (name, content, options) => name === machine
            ? Promise.resolve(stage(content))
            : others?.stage(name, content, options) ?? Promise.resolve({ ok: false, reason: "unavailable", words: "Its machine is out of reach. Your message is still here." }),
        });
      }, { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", row: 0, col: 0 } });
    } finally {
      leave();
      close = undefined;
      if (poll) count(ctx);
    }
  };

  for (const name of ["command-center", "cc"]) {
    pi.registerCommand(name, { description: "See every live Pi session, answer its questions and send it messages", handler: (_args, ctx) => open(ctx) });
  }
  pi.registerShortcut("alt+c", { description: "Open the Command Center", handler: open });
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    launches.notify = (said) => ctx.ui.notify(said, "info");
    launches.unseen = [];
    clearInterval(poll);
    count(ctx);
    poll = setInterval(() => count(ctx), POLL_MS);
    poll.unref?.();
  });
  // What the chat gets next stands after the last line said, which is then no longer replaced.
  pi.on("message_start", () => { launches.unseen = []; });
  // Quit, reload and session switches all pass here: closing disposes the overlay, its watchers and timers.
  pi.on("session_shutdown", async (event, ctx) => {
    if (poll) {
      clearInterval(poll);
      poll = undefined;
      ctx.ui.setStatus(STATUS, undefined);
    }
    // Before closing, which would let it finish.
    drafts.voice?.cancel();
    close?.();
    drafts.store?.flush();
    // A reload or a switch keeps waiting; a quit can't, so it closes what was asked and says it.
    if (event?.reason !== "quit") return;
    launches.notify = null;
    const said = await launches.finish();
    if (said.length) process.once("exit", () => process.stdout.write(`${said.join("\n")}\n`));
  });
}
