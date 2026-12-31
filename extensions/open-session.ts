// Pi extension providing the `open_session` tool to start a new session in a named repository.
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createHerdr } from "../src/herdr/index.ts";
import { createOpenSessionController } from "../src/open-session/controller.ts";
import { listKnownRepos, listSavedSessionDirs } from "../src/open-session/repos.ts";
import { readAllSessions, towerHubDir } from "../src/protocol/index.ts";
import { loadMachines, machinesFile } from "../src/remote/config.ts";

const TOOL_NAME = "open_session";
const TOOL_DESCRIPTION =
  "Open a new Pi session in another repository or folder in the background (without taking the screen), with an optional first message. Use this tool only when the user explicitly asks you in this conversation to open a session/chat in another repository.";

const Params = Type.Object({
  repository: Type.String({
    description: "Exact repository name (case, spaces, hyphens and underscores ignored) or an absolute / ~ path to an existing folder.",
  }),
  message: Type.Optional(
    Type.String({
      description: "Optional first message to send to the new session (max 4,000 characters).",
    }),
  ),
});

export default function registerOpenSession(pi: ExtensionAPI): void {
  if (process.env.GENTLE_PI_AGENTS_CHILD === "1") {
    return;
  }

  const home = homedir();
  const agentDir = process.env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent");
  const machine = hostname();
  const { machines } = loadMachines(machinesFile(agentDir));
  let customSessionsDir: string | null = null;

  const controller = createOpenSessionController({
    env: process.env,
    home,
    listRepos: async () => {
      const read = readAllSessions({ agentDir, hubDir: towerHubDir(process.env) });
      const sessionsDir = customSessionsDir || join(agentDir, "sessions");
      const herdr = createHerdr(process.env, machines);
      return listKnownRepos({
        machine,
        home,
        sessions: read.sessions,
        listSaved: async () => listSavedSessionDirs(sessionsDir),
        ...(herdr?.workspaceFolders ? { listWorkspaceFolders: () => herdr.workspaceFolders!() } : {}),
      });
    },
    createHerdr: () => createHerdr(process.env, machines),
  });

  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI && typeof pi.getActiveTools === "function" && typeof pi.setActiveTools === "function") {
      pi.setActiveTools(pi.getActiveTools().filter((name) => name !== TOOL_NAME));
    }
  });

  // Any input event (interactive or cc's source "extension") counts as user input.
  // Orchestrator/inter-agent messages use pi.sendMessage(...) and do not fire input.
  pi.on("input", () => {
    controller.onInput();
  });

  pi.registerTool({
    name: TOOL_NAME,
    label: "Open session",
    description: TOOL_DESCRIPTION,
    parameters: Params,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (!ctx.hasUI || process.env.GENTLE_PI_AGENTS_CHILD === "1") {
        throw new Error("open_session is only available in an interactive root session.");
      }
      const sessionDir = ctx.sessionManager?.getSessionDir?.();
      if (sessionDir) customSessionsDir = dirname(sessionDir);

      const result = await controller.execute({
        repository: params.repository,
        message: params.message,
      });
      if (result.isError) {
        throw new Error(result.text);
      }
      return {
        content: [{ type: "text", text: result.text }],
        details: undefined,
      };
    },
  });
}
