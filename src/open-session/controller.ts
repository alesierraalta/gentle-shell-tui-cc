// Guardrails and execution logic for the open_session tool.
import { realPathOf } from "../command-center/places.ts";
import type { Started } from "../herdr/index.ts";
import { matchRepo } from "./match.ts";
import type { ListReposResult } from "./repos.ts";

export const OPENED_BY_TOOL_ENV = "PCC_OPENED_BY_TOOL";
export const MAX_OPENS_PER_TURN = 3;
export const MAX_MESSAGE_CHARS = 4_000;

export interface OpenSessionInput {
  repository: string;
  message?: string;
}

export interface OpenSessionOutput {
  isError: boolean;
  text: string;
}

export interface HerdrStarter {
  start(cwd: string, text: string | null, extraEnv?: Record<string, string>): Promise<Started>;
}

export interface ControllerOptions {
  env: NodeJS.ProcessEnv;
  home: string;
  listRepos: () => Promise<ListReposResult>;
  createHerdr: () => HerdrStarter | null;
}

export interface OpenSessionController {
  onInput(): void;
  execute(input: OpenSessionInput): Promise<OpenSessionOutput>;
}

export function createOpenSessionController(options: ControllerOptions): OpenSessionController {
  const mark = options.env[OPENED_BY_TOOL_ENV];
  let humanWrote = mark !== "message" && mark !== "empty" && mark !== "1";
  let skipInitialInput = mark === "message";
  let turnId = 0;
  let openedInTurn = 0;
  const seenInTurn = new Map<string, Promise<OpenSessionOutput>>();

  return {
    onInput() {
      if (skipInitialInput) {
        // The launch message sent by open_session goes through session.prompt() with default source "interactive".
        skipInitialInput = false;
        return;
      }
      humanWrote = true;
      turnId++;
      openedInTurn = 0;
      seenInTurn.clear();
    },

    async execute(input) {
      if (!humanWrote) {
        return {
          isError: true,
          text: "This session was opened by open_session and cannot open other sessions until a person writes in it.",
        };
      }

      const rawMessage = input.message ?? "";
      if (rawMessage.length > MAX_MESSAGE_CHARS) {
        return {
          isError: true,
          text: `Message is too long (${rawMessage.length} characters, max ${MAX_MESSAGE_CHARS} characters). Shorten it or save the full text to a file and reference it.`,
        };
      }
      if (rawMessage.includes("\0")) {
        return {
          isError: true,
          text: "Message must not contain null bytes.",
        };
      }

      const { repos, incomplete } = await options.listRepos();
      const match = matchRepo(input.repository, repos, options.home);
      if (!match.ok) {
        if (match.reason === "ambiguous") {
          return {
            isError: true,
            text: `Multiple repositories match "${input.repository}": ${match.candidates.join(", ")}. Ask the user which one to open.`,
          };
        }
        const moreSuffix = match.more && match.more > 0 ? ` (and ${match.more} more)` : "";
        const hint =
          match.candidates.length > 0
            ? ` Closest known names: ${match.candidates.join(", ")}${moreSuffix}.`
            : "";
        const partial = incomplete ? " The repository list may be incomplete." : "";
        return {
          isError: true,
          text: `No matching repository found for "${input.repository}".${hint}${partial} Ask the user which repository or path to open.`,
        };
      }

      const message = rawMessage.length > 0 ? rawMessage : null;
      const dedupeKey = `${realPathOf(match.repo.path)}\0${message ?? ""}`;
      const previous = seenInTurn.get(dedupeKey);
      if (previous !== undefined) {
        return await previous;
      }

      if (openedInTurn >= MAX_OPENS_PER_TURN) {
        return {
          isError: true,
          text: `Limit reached: at most ${MAX_OPENS_PER_TURN} sessions can be opened per user turn.`,
        };
      }

      const herdr = options.createHerdr();
      if (!herdr) {
        return {
          isError: true,
          text: "Cannot open a session: Herdr is not available in this environment.",
        };
      }

      const myTurn = turnId;
      openedInTurn++;
      let task!: Promise<OpenSessionOutput>;
      task = (async () => {
        const started = await herdr.start(match.repo.path, message, {
          [OPENED_BY_TOOL_ENV]: message !== null ? "message" : "empty",
        });
        if (started.ok) {
          return {
            isError: false,
            text: `Opened a new session in ${match.repo.label} (${match.repo.path}, tab ${started.tabId}).`,
          };
        }

        if (started.unknown) {
          return {
            isError: true,
            text: `Uncertain whether a session started in ${match.repo.label} (${match.repo.path}): ${started.why}. Do not retry automatically.`,
          };
        }

        if (myTurn === turnId) {
          openedInTurn = Math.max(0, openedInTurn - 1);
          if (seenInTurn.get(dedupeKey) === task) {
            seenInTurn.delete(dedupeKey);
          }
        }
        return {
          isError: true,
          text: `Could not open a session in ${match.repo.label} (${match.repo.path}): ${started.why}.`,
        };
      })();

      seenInTurn.set(dedupeKey, task);
      return await task;
    },
  };
}
