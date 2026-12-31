// Regressions for Herdr workspace folders, old remote helper row, failed start message, and away failure notice.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, mock, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import commandCenter from "../../extensions/command-center.ts";
import { lostPanes, formatNewBound } from "../../src/command-center/launches.ts";
import { listPlaces } from "../../src/command-center/places.ts";
import { newDrafts, type Composer } from "../../src/command-center/view.ts";
import { parseWorkspaceFolders } from "../../src/herdr/index.ts";
import { publish, snapshot, tempDir } from "../protocol/fixtures.ts";
import { KEY, open, session } from "./harness.ts";

const opened: Array<() => void> = [];
afterEach(() => { for (const close of opened.splice(0)) close(); });

function makeTempDirs(names: string[]): { root: string; paths: Record<string, string>; cleanup: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-workspace-notices-")));
  const paths: Record<string, string> = {};
  for (const name of names) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    paths[name] = dir;
  }
  return { root, paths, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("parseWorkspaceFolders picks focused pane cwd per workspace, falls back to first non-empty cwd", () => {
  const snap = {
    result: {
      snapshot: {
        panes: [
          { workspace_id: "w1", cwd: "/work/w1-helper", focused: false },
          { workspace_id: "w1", cwd: "/work/w1-main", focused: true },
          { workspace_id: "w2", cwd: "", focused: false },
          { workspace_id: "w2", cwd: "/work/w2-first", focused: false },
          { workspace_id: "w2", cwd: "/work/w2-second", focused: false },
          { workspace_id: "w3", cwd: "", focused: true },
        ],
      },
    },
  };
  assert.deepEqual(parseWorkspaceFolders(snap), ["/work/w1-main", "/work/w2-first"]);
});

test("listPlaces merges Herdr folders, omits missing ones, deduplicates symlinks, and tells apart same names", () => {
  const tmp = makeTempDirs(["repo-a", "parent-x/api", "parent-y/api"]);
  try {
    const link = join(tmp.root, "repo-a-link");
    symlinkSync(tmp.paths["repo-a"]!, link);
    const missing = join(tmp.root, "does-not-exist");
    const places = listPlaces(
      tmp.paths["repo-a"]!,
      [],
      "pc",
      (p) => realpathSync(p),
      null,
      [link, missing, tmp.paths["parent-x/api"]!, tmp.paths["parent-y/api"]!],
    );
    assert.deepEqual(
      places.map((p) => p.name),
      ["repo-a", "api (parent-x/api)", "api (parent-y/api)"],
    );
  } finally {
    tmp.cleanup();
  }
});

test("menu does not shift under the pointer when Herdr workspace folders arrive while open", async () => {
  const tmp = makeTempDirs(["repo-a", "repo-b", "repo-herdr"]);
  try {
    let resolveFolders!: (folders: string[]) => void;
    const h = open([session("b", { project: { cwd: tmp.paths["repo-b"]!, branch: null, dirty: null } })], {
      cwd: tmp.paths["repo-a"]!,
      workspaceFolders: () => new Promise<string[]>((r) => { resolveFolders = r; }),
    });
    h.click("+ New session");
    const before = h.screen();
    assert.doesNotMatch(before, /repo-herdr/);

    // Folders arrive while the menu is open: must NOT shift rows yet.
    resolveFolders([tmp.paths["repo-herdr"]!]);
    await new Promise((r) => setTimeout(r, 10));
    const whileOpen = h.screen();
    assert.doesNotMatch(whileOpen, /repo-herdr/);

    // Close and reopen the menu: now the new folder is listed.
    h.hit(KEY.esc);
    h.click("+ New session");
    assert.match(h.screen(), /New session in repo-herdr/);
  } finally {
    tmp.cleanup();
  }
});

test("online machine with old helper shows a non-selectable update notice readable at 40 columns", () => {
  const tmp = makeTempDirs(["repo-a"]);
  try {
    const h = open([], {
      cwd: tmp.paths["repo-a"]!,
      cols: 40,
      machines: [
        { name: "laptop", local: false, status: "online", since: 0, reason: null },
      ],
    });
    h.click("+ New session");
    const screen = h.screen();
    assert.match(screen, /laptop needs the package updated to/i);
    assert.match(screen, /start sessions there/i);
    // Clicking the disabled row does nothing (does not open a remote folder picker for laptop).
    h.click("laptop needs the package");
    assert.match(h.screen(), /Where to start the new session/);
    assert.doesNotMatch(h.screen(), /Folder:/);
  } finally {
    tmp.cleanup();
  }
});

test("lostPanes names the chosen folder and machine instead of 'this workspace's folder'", async () => {
  const drafts = newDrafts();
  const local: Composer = {
    kind: "new",
    sessionId: "",
    name: "New session",
    input: { getValue: () => "hi" } as never,
    sending: false,
    pane: "p1",
    bound: { to: null, as: formatNewBound("/work/repo-b") },
  };
  const remote: Composer = {
    kind: "new",
    sessionId: "",
    name: "New session",
    machine: "laptop",
    input: { getValue: () => "hi" } as never,
    sending: false,
    pane: "p2",
    bound: { to: null, as: formatNewBound("/home/me/api", "laptop") },
  };
  drafts.composers.set("1", local);
  drafts.composers.set("2", remote);
  const herdr = { pane: async () => "gone" } as never;
  const lost = await lostPanes(drafts, () => [], "pc", herdr);
  // Remote panes are skipped by local lostPanes.
  assert.equal(lost.length, 1);
  assert.doesNotMatch(lost[0]!.why, /this workspace's folder/i);
  assert.match(lost[0]!.why, /\/work\/repo-b/);
});

test("away poll notifies once when a session fails with an HTTP 500 error recorded only in its transcript", () => {
  mock.timers.enable({ apis: ["setInterval", "Date"] });
  const prevPane = process.env.HERDR_PANE_ID;
  delete process.env.HERDR_PANE_ID;
  const agentDir = tempDir();
  const sessionDir = join(agentDir, "sessions", "--tmp-repo-c--");
  mkdirSync(sessionDir, { recursive: true });
  const transcriptFile = join(sessionDir, "2026-12-31T13-35-33-622Z_01a2cc50-22f5-73d0-a5c6-9304c389aeef.jsonl");
  const lines = [
    JSON.stringify({ type: "session", version: 3, id: "01a2cc50-22f5-73d0-a5c6-9304c389aeef", timestamp: "2026-12-31T13:35:33.622Z", cwd: "/tmp/repo-c" }),
    JSON.stringify({ type: "message", id: "u1", timestamp: "2026-12-31T13:35:44.819Z", message: { role: "user", content: [{ type: "text", text: "FAILME" }] } }),
    JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-12-31T13:35:44.881Z", message: { role: "assistant", content: [], stopReason: "error", errorMessage: '500: {"message":"Simulated provider failure for QA","type":"server_error"}' } }),
    JSON.stringify({ type: "context_edit", id: "c1", parentId: "a1", timestamp: "2026-12-31T13:35:44.912Z", targetId: "a1", replacement: null }),
    JSON.stringify({ type: "message", id: "a4", parentId: "c1", timestamp: "2026-12-31T13:35:58.990Z", message: { role: "assistant", content: [], stopReason: "error", errorMessage: '500: {"message":"Simulated provider failure for QA","type":"server_error"}' } }),
  ];
  writeFileSync(transcriptFile, `${lines.join("\n")}\n`);

  process.env.GENTLE_PI_AGENT_HOME = agentDir;
  process.env.GENTLE_TOWER_HOME = join(agentDir, "tower", "sessions");
  const events = new Map<string, (e: unknown, ctx: unknown) => unknown>();
  commandCenter({
    registerCommand: () => {},
    registerShortcut: () => {},
    on: (name: string, handler: (e: unknown, ctx: unknown) => unknown) => events.set(name, handler),
    getCommands: () => [],
    sendUserMessage: () => {},
  } as unknown as ExtensionAPI);

  const notices: Array<{ text: string; level: string }> = [];
  const ctx = {
    mode: "tui",
    cwd: "/work/here",
    isIdle: () => true,
    sessionManager: { getSessionId: () => "mine", getSessionDir: () => "" },
    ui: {
      theme: { fg: (_color: string, text: string) => text },
      setStatus: () => {},
      notify: (text: string, level: string) => notices.push({ text, level }),
    },
  };
  try {
    events.get("session_start")!({}, ctx);
    events.get("input")!({ source: "interactive" }, ctx);

    publish(agentDir, snapshot({
      project: { cwd: "/tmp/repo-c", branch: null, dirty: null },
      activity: { state: "idle", streaming: false, phase: null, phaseLabel: null, blockedLabel: null, agents: 0, jobs: 0, label: "" },
    } as never, "01a2cc50-22f5-73d0-a5c6-9304c389aeef"));

    mock.timers.tick(10_000);
    assert.equal(notices.length, 1);
    assert.match(notices[0]!.text, /failed/i);
    assert.match(notices[0]!.text, /\/cc/);

    // Same failure on the next tick -> no duplicate notice.
    mock.timers.tick(10_000);
    assert.equal(notices.length, 1);
  } finally {
    events.get("session_shutdown")!({}, ctx);
    if (prevPane !== undefined) process.env.HERDR_PANE_ID = prevPane;
    mock.timers.reset();
  }
});
