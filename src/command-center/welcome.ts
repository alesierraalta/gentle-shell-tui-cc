// GPUI main welcome screen (welcome.rs): question, placeholder, place chip, and three starter ideas.
import type { SessionView } from "../protocol/index.ts";
import { fit } from "./text.ts";

export const WELCOME_CONNECT_WAIT_MS = 3_000;

export function isWelcomeBare(
  sessions: readonly SessionView[],
  to: unknown,
  currentSessionId: string | null,
  machine: string,
  waitingForMachines = false,
): boolean {
  if (to || waitingForMachines) return false;
  for (const s of sessions) {
    if (s.unreachable) return false;
    const isOwn = currentSessionId !== null && s.id === currentSessionId && (s.machine ?? machine) === machine;
    if (!isOwn) return false;
    if (
      (s.turns ?? 0) > 0 ||
      s.state !== "idle" ||
      s.question !== null ||
      s.activeSubagents > 0 ||
      s.subagents.length > 0 ||
      s.jobs.running.length > 0 ||
      s.jobs.recent.length > 0 ||
      s.messages.length > 0
    ) {
      return false;
    }
  }
  return true;
}

export const WELCOME_QUESTION = "What do you want to get done?";
export const WELCOME_PLACEHOLDER = "Fix the login test that fails since yesterday";
export const WELCOME_IDEAS_TITLE = "Or start with one of these";
export const WELCOME_IDEAS = [
  "Explain how this project works",
  "Review what I changed today",
  "Run the tests and fix what fails",
] as const;

export function welcomePlaceLabel(folder: string | null | undefined, machine?: string): string {
  if (machine) return folder ? `on ${machine} in ${folder}` : `on ${machine}, in a folder you choose`;
  return folder ? `in ${folder}` : "in a folder you choose";
}

export function takeWelcomeIdea(idea: string, current: string): string {
  if (current === "" || (WELCOME_IDEAS as readonly string[]).includes(current)) return idea;
  return current;
}

export interface WelcomeIdeaHit {
  x: number;
  y: number;
  width: number;
  id: string;
  tab: true;
  run: () => void;
}

export function renderWelcomeIdeas(opts: {
  cols: number;
  top: number;
  framed: boolean;
  edge: (text: string) => string;
  hint: (text: string) => string;
  onPick: (idea: string) => void;
}): { lines: string[]; hits: WelcomeIdeaHit[] } {
  const { cols, top, framed, edge, hint, onPick } = opts;
  const width = framed ? Math.max(1, cols - 4) : cols;
  const left = framed ? 2 : 0;
  const rowOffset = framed ? 1 : 0;
  const inner: string[] = [hint(fit(WELCOME_IDEAS_TITLE, width).trimEnd())];
  const hits: WelcomeIdeaHit[] = [];
  WELCOME_IDEAS.forEach((idea, i) => {
    const label = fit(idea, width).trimEnd();
    inner.push(label);
    hits.push({
      x: left,
      y: top + rowOffset + 1 + i,
      width,
      id: `welcome-idea:${i}`,
      tab: true,
      run: () => onPick(idea),
    });
  });
  if (!framed) return { lines: inner, hits };
  const lines = [
    edge(`╭${"─".repeat(Math.max(0, cols - 2))}╮`),
    ...inner.map((line) => `${edge("│")} ${fit(line, width)} ${edge("│")}`),
    edge(`╰${"─".repeat(Math.max(0, cols - 2))}╯`),
  ];
  return { lines, hits };
}
