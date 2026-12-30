// Temporary media-recording fixture extension.
// Loaded only inside an isolated private Pi session by tools/media/record.mjs.
// Uses the real CommandCenter and DiagramView from MEDIA_CHECKOUT with fictitious data.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey } from "@earendil-works/pi-tui";

const checkout = process.env.MEDIA_CHECKOUT || process.cwd();
const ctrlFile = process.env.MEDIA_CTRL_FILE || "";

const load = (rel: string) => import(pathToFileURL(join(checkout, rel)).href);

const now = () => Date.now();

function withDefaults(s: any) {
  const subs = (s.subagents || []).map((a: any) => ({
    id: a.id,
    name: a.name,
    state: a.state ?? (a.running ? "running" : "done"),
    step: a.step ?? a.activity ?? "",
    model: a.model ?? "north-1",
    thinking: null,
    tokens: a.tokens ?? 1200,
    cost: a.cost ?? 0.01,
    running: Boolean(a.running),
  }));
  const todos = s.todos || [];
  const taskItems = todos.map((t: any, idx: number) => ({
    id: idx + 1,
    title: t.content ?? t.title ?? "Task",
    state: t.status ?? "open",
    note: null,
  }));
  const doneCount = taskItems.filter((t: any) => t.state === "done").length;
  const openCount = taskItems.length - doneCount;
  const opts = s.question
    ? (s.question.options || []).map((o: any) => ({
        label: o.label,
        description: o.description ?? null,
      }))
    : [];
  const q = s.question
    ? {
        kind: "choice" as const,
        toolCallId: s.question.toolCallId ?? "call-retry-1",
        question: s.question.question ?? s.question.text ?? "Continue?",
        header: s.question.header ?? "Retry policy",
        options: opts,
        multi: false,
        custom: true,
        promptKind: null,
        parts: [
          {
            question: s.question.question ?? s.question.text ?? "Continue?",
            header: s.question.header ?? "Retry policy",
            options: opts,
            multi: false,
            custom: true,
          },
        ],
        answerable: true,
        openedAt: s.updatedAt ?? now(),
      }
    : null;
  const modelObj = typeof s.model === "string"
    ? { id: s.model, provider: "acme", effort: null }
    : (s.model ?? { id: "north-1", provider: "acme", effort: null });
  const projObj = s.project
    ? { cwd: s.project.cwd, branch: s.project.branch ?? "main", dirty: s.project.dirty ?? 0 }
    : { cwd: "/srv/acme/app", branch: "main", dirty: 0 };
  const costNum = typeof s.cost === "number" ? s.cost : (s.cost?.total ?? 0);
  const ctxPct = s.contextPercent ?? s.context?.percent ?? null;

  return {
    source: s.source ?? "tower",
    mode: "interactive",
    permission: null,
    activityLabel: s.state === "blocked" ? "Waiting for answer" : s.state === "working" ? "Editing" : "Idle",
    phase: null,
    blockedLabel: s.state === "blocked" ? "Question" : null,
    tasks: { items: taskItems, done: doneCount, total: taskItems.length, open: openCount, current: taskItems[0]?.title ?? null },
    jobs: { running: [], recent: [] },
    activeSubagents: subs.filter((a: any) => a.running).length,
    errors: [],
    unreachable: false,
    said: s.said ?? null,
    ...s,
    model: modelObj,
    project: projObj,
    cost: costNum,
    contextPercent: ctxPct,
    subagents: subs,
    question: q,
    capabilities: {
      sendMessage: true,
      answerQuestion: Boolean(q),
      focus: false,
      kill: false,
      ...(s.capabilities || {}),
    },
  };
}

function makeBaseSessions(t0: number) {
  return [
    {
      id: "sess-api",
      machine: "studio",
      name: "retry-headers",
      source: "both",
      project: { cwd: "/srv/acme/api-gateway", name: "api-gateway" },
      state: "working",
      model: "north-1",
      context: { percent: 34, window: 200000 },
      cost: { total: 0.42, input: 18400, output: 3200 },
      updatedAt: t0 - 1500,
      startedAt: t0 - 420000,
      pid: 41001,
      question: null,
      notice: null,
      recent: {
        asked: "Add idempotency keys to POST /v2/orders and verify the retry contract with nightly-export.",
        steps: [
          { id: "st-1", text: "Updated orders router with Idempotency-Key header check", state: "done" },
          { id: "st-2", text: "Checked retry headers against nightly-export batch 42", state: "running" },
        ],
        said: "Added the idempotency check and verified that batch 42 flushed cleanly with 0 retries left.",
      },
      todos: [
        { content: "Wire rate-limit middleware", status: "done" },
        { content: "Verify retry headers on 429", status: "in_progress" },
      ],
      subagents: [
        { id: "sub-routes", name: "route-mapper", role: "explore", status: "running", running: true, startedAt: t0 - 18000, activity: "mapping /v2/orders" },
        { id: "sub-schema", name: "schema-check", role: "verify", status: "done", running: false, startedAt: t0 - 65000, activity: "schemas valid" },
      ],
      messages: [],
      chat: [],
      capabilities: { sendMessage: true, answerQuestion: false, focus: true, kill: true },
    },
    {
      id: "sess-billing",
      machine: "studio",
      name: "invoice-banner",
      source: "both",
      project: { cwd: "/srv/acme/billing-ui", name: "billing-ui" },
      state: "blocked",
      model: "north-1",
      context: { percent: 51, window: 200000 },
      cost: { total: 0.68, input: 26100, output: 4900 },
      updatedAt: t0 - 800,
      startedAt: t0 - 600000,
      pid: 41002,
      recent: {
        asked: "Improve the retry UX on failed invoice payments.",
        steps: [
          { id: "ib-1", text: "Added attempt counter and next retry timestamp to invoice card", state: "done" },
          { id: "ib-2", text: "Paused before finalizing backoff policy to ask user", state: "running" },
        ],
        said: "The invoice card shows retry state. Please pick a backoff policy to finish.",
      },
      question: {
        kind: "ask",
        toolCallId: "tc-retry-1",
        text: "Should invoice retries use exponential backoff with jitter?",
        options: [
          { label: "Yes, cap at 60s", description: "Backoff 2s, 4s, 8s up to 60s with jitter" },
          { label: "Fixed 10s delay", description: "Simple fixed interval between attempts" },
        ],
      },
      notice: null,
      todos: [
        { content: "Update invoice retry banner", status: "in_progress" },
      ],
      subagents: [],
      messages: [],
      chat: [],
      capabilities: { sendMessage: true, answerQuestion: true, focus: true, kill: true },
    },
    {
      id: "sess-docs",
      machine: "studio",
      name: "webhook-guide",
      source: "both",
      project: { cwd: "/srv/acme/docs-site", name: "docs-site" },
      state: "idle",
      model: "north-mini",
      context: { percent: 18, window: 200000 },
      cost: { total: 0.11, input: 6200, output: 950 },
      updatedAt: t0 - 45000,
      startedAt: t0 - 900000,
      pid: 41003,
      question: null,
      notice: null,
      todos: [],
      subagents: [],
      messages: [],
      chat: [],
      capabilities: { sendMessage: true, answerQuestion: false, focus: true, kill: true },
    },
    {
      id: "sess-worker",
      machine: "laptop",
      name: "nightly-export",
      source: "tower",
      project: { cwd: "/srv/acme/worker-jobs", name: "worker-jobs" },
      state: "working",
      model: "sonnet-4",
      context: { percent: 42, window: 200000 },
      cost: { total: 0.54, input: 22000, output: 4100 },
      updatedAt: t0 - 1200,
      startedAt: t0 - 300000,
      pid: 51001,
      question: null,
      notice: null,
      todos: [],
      subagents: [
        { id: "sub-queue", name: "queue-probe", role: "explore", status: "running", running: true, startedAt: t0 - 12000, activity: "inspecting dead-letter" },
      ],
      messages: [],
      chat: [],
      capabilities: { sendMessage: true, answerQuestion: false, focus: false, kill: false },
    },
    {
      id: "sess-search",
      machine: "laptop",
      name: "prefix-bench",
      source: "tower",
      project: { cwd: "/srv/acme/search-index", name: "search-index" },
      state: "idle",
      model: "north-mini",
      context: { percent: 22, window: 200000 },
      cost: { total: 0.16, input: 8800, output: 1100 },
      updatedAt: t0 - 60000,
      startedAt: t0 - 720000,
      pid: 51002,
      question: null,
      notice: null,
      todos: [],
      subagents: [],
      messages: [],
      chat: [],
      capabilities: { sendMessage: true, answerQuestion: false, focus: false, kill: false },
    },
  ];
}

const SAMPLE_DIAGRAM = {
  action: "show",
  id: "checkout-flow",
  title: "Checkout architecture",
  spec: {
    direction: "LR",
    groups: [
      { id: "edge", label: "Edge" },
      { id: "core", label: "Core" },
    ],
    nodes: [
      { id: "web", label: "Web app", kind: "client", group: "edge", tech: "React", description: "Cart UI" },
      { id: "gateway", label: "Gateway", group: "edge", tech: "Node", description: "Auth & routing" },
      { id: "orders", label: "Orders API", group: "core", tech: "Rust", description: "Creates orders" },
      { id: "db", label: "Orders DB", kind: "database", group: "core", tech: "Postgres", description: "Order store" },
      { id: "queue", label: "Queue", kind: "queue", group: "core", tech: "Redis", description: "Async jobs" },
    ],
    edges: [
      { from: "web", to: "gateway", label: "HTTPS" },
      { from: "gateway", to: "orders", label: "Places order" },
      { from: "orders", to: "db", label: "Writes", style: "data" },
      { from: "orders", to: "queue", label: "Publishes", style: "async" },
    ],
  },
};

export default function mediaFixtureExt(pi: ExtensionAPI) {
  let sessions: any[] = [];
  let minimal = false;
  let listeners = new Set<() => void>();
  let lastCtrl = "";
  let ccInstance: any = null;

  const notify = () => {
    for (const fn of listeners) fn();
  };

  const applyCtrl = (line: string) => {
    const cmd = line.trim();
    if (!cmd) return;
    const t = now();
    if (cmd === "reset") {
      sessions = makeBaseSessions(t);
      minimal = false;
      notify();
    } else if (cmd === "traffic-1") {
      const api = sessions.find((s) => s.id === "sess-api");
      if (api) {
        api.messages = [...(api.messages || []), {
          id: "msg-1",
          from: { sessionId: "sess-api", name: "api-gateway", machine: "studio" },
          to: { sessionId: "sess-worker", name: "worker-jobs", machine: "laptop" },
          text: "Need export status for order batch 42",
          at: t,
        }];
        api.updatedAt = t;
      }
      notify();
    } else if (cmd === "traffic-2") {
      const worker = sessions.find((s) => s.id === "sess-worker");
      if (worker) {
        worker.messages = [...(worker.messages || []), {
          id: "msg-2",
          from: { sessionId: "sess-worker", name: "worker-jobs", machine: "laptop" },
          to: { sessionId: "sess-api", name: "api-gateway", machine: "studio" },
          text: "Batch 42 flushed cleanly, 0 retries left",
          at: t,
        }];
        worker.updatedAt = t;
      }
      notify();
    } else if (cmd === "traffic-spawn") {
      if (!sessions.some((s) => s.id === "sess-metrics")) {
        sessions.push({
          id: "sess-metrics",
          machine: "studio",
          name: "latency-chart",
          source: "both",
          project: { cwd: "/srv/acme/metrics-ui", name: "metrics-ui" },
          state: "working",
          model: "sonnet-4",
          context: { percent: 8, window: 200000 },
          cost: { total: 0.04, input: 1800, output: 300 },
          updatedAt: t,
          startedAt: t,
          pid: 41009,
          question: null,
          notice: null,
          todos: [],
          subagents: [
            { id: "sub-chart", name: "chart-build", role: "build", status: "running", running: true, startedAt: t, activity: "generating sparkline" },
          ],
          messages: [],
          chat: [],
          capabilities: { sendMessage: true, answerQuestion: false, focus: true, kill: true },
        });
      }
      notify();
    } else if (cmd === "minimal-on") {
      minimal = true;
      if (ccInstance && typeof ccInstance.setMinimal === "function") ccInstance.setMinimal(true);
      notify();
    } else if (cmd === "minimal-off") {
      minimal = false;
      if (ccInstance && typeof ccInstance.setMinimal === "function") ccInstance.setMinimal(false);
      notify();
    }
  };

  let timer: ReturnType<typeof setInterval> | undefined;
  const startWatcher = () => {
    if (!ctrlFile || timer) return;
    timer = setInterval(() => {
      if (!existsSync(ctrlFile)) return;
      try {
        const content = readFileSync(ctrlFile, "utf8");
        if (content !== lastCtrl) {
          lastCtrl = content;
          applyCtrl(content);
        }
      } catch {
        // ignore transient read errors
      }
    }, 150);
  };

  const openCC = async (ctx: ExtensionContext) => {
    const { CommandCenter, newDrafts } = await load("src/command-center/view.ts");
    sessions = makeBaseSessions(now());
    startWatcher();

    await ctx.ui.custom(
      (tui: any, theme: any, keybindings: any, done: (v: undefined) => void) => {
        const cc = new CommandCenter({
          theme,
          keybindings,
          rows: () => tui.terminal.rows,
          requestRender: () => tui.requestRender(),
          close: () => done(undefined),
          drafts: newDrafts(),
          machine: "studio",
          currentSessionId: "sess-api",
          cwd: "/srv/acme/api-gateway",
          herdr: null,
          minimal,
          saveMinimal: (on: boolean) => { minimal = on; },
          read: () => ({
            sessions: sessions.map((s) => withDefaults({ ...s })),
            skipped: [],
            machines: [
              { name: "studio", local: true, status: "online", since: null, reason: null },
              { name: "laptop", local: false, status: "online", since: null, reason: null },
            ],
          }),
          watch: (onChange: () => void) => {
            listeners.add(onChange);
            return () => listeners.delete(onChange);
          },
          send: async (_target: any, req: any) => {
            if (req?.kind === "answer" || req?.kind === "answer_question" || req?.kind === "answer_questions") {
              const b = sessions.find((s) => s.id === "sess-billing");
              if (b) {
                // Follow real order: return accepted reply BEFORE publishing the session without its question.
                setTimeout(() => {
                  b.question = null;
                  b.state = "working";
                  b.updatedAt = now();
                  notify();
                }, 300);
              }
            }
            return { status: "accepted", data: { queued: false } };
          },
        });
        ccInstance = cc;
        return cc;
      },
      { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", anchor: "center", margin: 0 } },
    );
    ccInstance = null;
  };

  pi.registerCommand("media-cc", {
    description: "Open Command Center with media fixtures",
    handler: async (_args: string, ctx: ExtensionContext) => openCC(ctx),
  });

  const openDiagram = async (ctx: ExtensionContext) => {
    const { DiagramView } = await load("src/diagram/view.ts");
    const { parseDiagram } = await load("src/diagram/spec.ts");
    const parsed = parseDiagram(SAMPLE_DIAGRAM.spec);
    if (!parsed.ok) throw new Error(parsed.error);

    await ctx.ui.custom(
      (tui: any, theme: any, keybindings: any, done: (v: undefined) => void) => {
        let current = {
          id: SAMPLE_DIAGRAM.id,
          title: SAMPLE_DIAGRAM.title,
          version: 1,
          spec: parsed.diagram,
        };
        return new DiagramView({
          surface: current,
          theme,
          keybindings: {
            matches: (data: string, id: string) => {
              if (id === "tui.select.up") return matchesKey(data, Key.up);
              if (id === "tui.select.down") return matchesKey(data, Key.down);
              if (id === "tui.editor.cursorLeft") return matchesKey(data, Key.left);
              if (id === "tui.editor.cursorRight") return matchesKey(data, Key.right);
              return keybindings?.matches?.(data, id) ?? false;
            },
          },
          mouse: true,
          rows: () => tui.terminal.rows,
          requestRender: () => tui.requestRender(),
          done: () => done(undefined),
          send: (sent: any) => {
            // Match extensions/diagrams.ts:489: return the new version with sent.spec
            current = { ...current, version: current.version + 1, spec: sent.spec };
            return { ok: true, surface: current };
          },
          still: true,
        });
      },
      { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", anchor: "center", margin: 0 } },
    );
  };

  pi.registerCommand("media-diagram", {
    description: "Open DiagramView with media fixture",
    handler: async (_args: string, ctx: ExtensionContext) => openDiagram(ctx),
  });

  pi.on("session_shutdown", () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  });
}
