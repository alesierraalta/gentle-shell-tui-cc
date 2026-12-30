// Fixtures typed after gentle-pi's lib/desktop-feed.ts (schema gentle-shell.desktop-feed/v1).
// Every directory lives under a throwaway temp folder; nothing here touches a real agent dir.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { feedName } from "../../src/protocol/wire.ts";

export interface FixtureQuestion {
  kind: "choice" | "questionnaire" | "prompt" | "consent";
  tool: string | null;
  toolCallId: string | null;
  question: string;
  header: string | null;
  options: Array<{ label: string; description: string | null }>;
  multi: boolean;
  custom: boolean;
  context: null;
  questions: Array<{ question: string; header: string | null; options: Array<{ label: string; description: string | null }>; multi: boolean; custom: boolean; context: null }>;
  promptKind: string | null;
  terminalOnly: boolean;
  openedAt: string;
}

export interface FixtureSnapshot {
  schema: string;
  updatedAt: string;
  identity: { sessionId: string; sessionFile: string | null; sessionName: string | null; cwd: string; realCwd: string | null; pid: number; ppid: number; ancestors: number[]; mode: string; agentDir: string; herdr: null };
  project: { cwd: string; branch: string | null; dirty: number | null };
  model: { id: string | null; provider: string | null; effort: string | null; profile: { name: string | null; tier: null } };
  context: { percent: number | null; tokens: number | null; window: number | null } | null;
  cost: { total: number; subscription: boolean };
  permission: { mode: string; defaultMode: string | null; yolo: boolean; detail: string | null } | null;
  todo: { items: Array<{ id: number; title: string; state: string; note: string | null }>; progress: { done: number; total: number; open: number }; current: string | null; truncated: boolean };
  agents: { items: Array<{ id: string; name: string; role: null; state: string; step: string; model: string; thinking: string | null; spend: { tokens: number; cost: number } }>; active: number; spend: { runs: number; tokens: number; cost: number } } | null;
  jobs: { running: Array<{ id: string; label: string; startedAt: number; elapsedMs: number }>; recent: Array<{ id: string; label: string; status: string; startedAt: number; endedAt: number | null; exitCode: number | null; elapsedMs: number }> } | null;
  activity: { state: string; streaming: boolean; phase: string | null; phaseLabel: string | null; blockedLabel: string | null; agents: number; jobs: number; label: string };
  pendingQuestion: FixtureQuestion | null;
}

export function tempDir(prefix = "pcc-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function snapshot(overrides: Partial<FixtureSnapshot> = {}, sessionId = "sess-1"): FixtureSnapshot {
  return {
    schema: "gentle-shell.desktop-feed/v1",
    updatedAt: new Date().toISOString(),
    identity: { sessionId, sessionFile: null, sessionName: "Main", cwd: "/work/app", realCwd: null, pid: process.pid, ppid: 1, ancestors: [], mode: "interactive", agentDir: "/ignored", herdr: null },
    project: { cwd: "/work/app", branch: "main", dirty: 3 },
    model: { id: "gpt-x", provider: "openai", effort: "high", profile: { name: null, tier: null } },
    context: { percent: 42, tokens: 1000, window: 200000 },
    cost: { total: 1.25, subscription: false },
    permission: { mode: "normal", defaultMode: null, yolo: false, detail: null },
    todo: { items: [{ id: 1, title: "Write reader", state: "in_progress", note: null }, { id: 2, title: "Write client", state: "pending", note: "later" }], progress: { done: 0, total: 2, open: 2 }, current: "Write reader", truncated: false },
    agents: { items: [{ id: "a1", name: "worker", role: null, state: "running", step: "editing", model: "m", thinking: null, spend: { tokens: 10, cost: 0.1 } }, { id: "a2", name: "explore", role: null, state: "completed", step: "done", model: "m", thinking: "low", spend: { tokens: 5, cost: 0.05 } }], active: 1, spend: { runs: 2, tokens: 15, cost: 0.15 } },
    jobs: { running: [{ id: "j1", label: "npm test", startedAt: 1000, elapsedMs: 50 }], recent: [{ id: "j0", label: "build", status: "completed", startedAt: 10, endedAt: 20, exitCode: 0, elapsedMs: 10 }] },
    activity: { state: "working", streaming: true, phase: null, phaseLabel: null, blockedLabel: null, agents: 1, jobs: 1, label: "Working · 1 agent · 1 job" },
    pendingQuestion: null,
    ...overrides,
  };
}

export function choiceQuestion(overrides: Partial<FixtureQuestion> = {}): FixtureQuestion {
  const options = [{ label: "Yes", description: null }, { label: "No", description: "stop" }];
  const q: FixtureQuestion = {
    kind: "choice", tool: "ask_user_choice", toolCallId: "call-1", question: "Proceed?", header: null, options, multi: false, custom: true, context: null,
    questions: [], promptKind: null, terminalOnly: false, openedAt: new Date().toISOString(), ...overrides,
  };
  // As the source publishes it: the top-level fields are the first question, flattened.
  if (!overrides.questions) q.questions = [{ question: q.question, header: q.header, options: q.options, multi: q.multi, custom: q.custom, context: null }];
  return q;
}

export function feedDirOf(agentDir: string): string {
  return join(agentDir, "desktop", "sessions");
}

/** Writes `<name>.json` into the sessions folder the way the source store does (0700 folders, 0600 file). */
export function writeFeedFile(agentDir: string, name: string, body: string | object): string {
  const dir = feedDirOf(agentDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, name);
  writeFileSync(path, typeof body === "string" ? body : `${JSON.stringify(body)}\n`, { mode: 0o600 });
  return path;
}

export function publish(agentDir: string, snap: FixtureSnapshot): string {
  return writeFeedFile(agentDir, `${feedName(snap.identity.sessionId)}.json`, snap);
}

// ---- Tower hub fixtures typed after gentle-pi's lib/tower-snapshot.ts (TowerSnapshot, version 1) ----

export interface FixtureTowerSnapshot {
  version: number;
  sessionId: string;
  name: string;
  project: { cwd: string; name: string };
  model: string;
  effort?: string;
  context: { percent: number | null; window: number };
  cost: { total: number; input: number; output: number };
  todos: Array<{ id: number; title: string; status: string; note?: string }>;
  subagents: Array<{ id: string; role: string; name: string; status: string; lastStep?: string; cost: number; tokens: number }>;
  phase?: string;
  permission?: string;
  waiting?: true;
  notice?: { text: string; ok: boolean; at: number };
  said?: string;
  chat?: Array<{ role: string; text: string; at: number }>;
  pid?: number;
  updatedAt: number;
}

export function towerSnapshot(overrides: Partial<FixtureTowerSnapshot> = {}, sessionId = "sess-1"): FixtureTowerSnapshot {
  return {
    version: 1,
    sessionId,
    name: "app",
    project: { cwd: "/work/app", name: "app" },
    model: "gpt-x",
    context: { percent: 10, window: 200000 },
    cost: { total: 0.5, input: 1, output: 2 },
    todos: [{ id: 1, title: "Read hub", status: "done" }, { id: 2, title: "Merge", status: "in_progress", note: "now" }, { id: 3, title: "Ship", status: "pending" }],
    subagents: [{ id: "h1", role: "worker", name: "worker", status: "running", lastStep: "editing", cost: 0.1, tokens: 10 }],
    chat: [{ role: "you", text: "hi", at: 1000 }, { role: "agent", text: "hello", at: 0 }],
    pid: process.pid,
    updatedAt: Date.now(),
    ...overrides,
  };
}

/** The hub as gentle-pi's towerHubDir lays it out: `<root>/tower/sessions`, inbox beside it. */
export function hubDirOf(root: string): string {
  return join(root, "tower", "sessions");
}

export function writeTowerFile(hubDir: string, name: string, body: string | object): string {
  mkdirSync(hubDir, { recursive: true, mode: 0o700 });
  const path = join(hubDir, name);
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body), { mode: 0o600 });
  return path;
}

export function publishTower(hubDir: string, snap: FixtureTowerSnapshot): string {
  return writeTowerFile(hubDir, `${snap.sessionId}.json`, snap);
}

// ---- A fake inbox owner that follows lib/desktop-feed-actions.ts ----

export interface FakeAction { schema: string; id: string; sessionId: string; kind: string; args: Record<string, unknown>; createdAt: string }
export type FakeReply = { ok: true; data: Record<string, unknown> } | { ok: false; error: { code: string; message: string } };

/**
 * Creates the inbox/outbox folders and the `.owner` marker like the source's `start()`, then answers each
 * action file with `respond` (no `respond`: the owner never answers). Returns every raw action file it saw.
 */
export function fakeInboxOwner(agentDir: string, sessionId: string, respond?: (action: FakeAction) => FakeReply | undefined): { seen: string[]; close(): void } {
  const name = feedName(sessionId);
  const inbox = join(agentDir, "desktop", "inbox", name);
  const outbox = join(agentDir, "desktop", "outbox", name);
  for (const dir of [join(agentDir, "desktop"), join(agentDir, "desktop", "inbox"), join(agentDir, "desktop", "outbox"), inbox, outbox]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(inbox, ".owner"), `${JSON.stringify({ pid: process.pid })}\n`, { mode: 0o600 });
  const seen: string[] = [];
  const timer = setInterval(() => {
    for (const file of readdirSync(inbox).filter((f) => f.endsWith(".json") && !f.startsWith(".")).sort()) {
      const raw = readFileSync(join(inbox, file), "utf8");
      rmSync(join(inbox, file), { force: true });
      seen.push(raw);
      const action = JSON.parse(raw) as FakeAction;
      const reply = respond?.(action);
      if (!reply) continue;
      const body = { schema: "gentle-shell.desktop-action-result/v1", id: action.id, sessionId, kind: action.kind, ...reply, finishedAt: new Date().toISOString() };
      const temp = join(outbox, `.${action.id}.tmp`);
      writeFileSync(temp, `${JSON.stringify(body)}\n`, { mode: 0o600 });
      renameSync(temp, join(outbox, `${action.id}.json`));
    }
  }, 5);
  return { seen, close: () => clearInterval(timer) };
}
