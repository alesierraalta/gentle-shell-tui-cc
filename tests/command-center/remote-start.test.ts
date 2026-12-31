import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { lostPanes, proven } from "../../src/command-center/launches.ts";
import { newDrafts } from "../../src/command-center/view.ts";
import { Input } from "@earendil-works/pi-tui";
import { KEY, open, session } from "./harness.ts";

const ONLINE_REMOTE = { name: "laptop", local: false, status: "online" as const, since: null, reason: null, startSession: true };
const OLD_REMOTE = { name: "oldbox", local: false, status: "online" as const, since: null, reason: null, startSession: false };
const OFF_REMOTE = { name: "offbox", local: false, status: "offline" as const, since: 100, reason: "down", startSession: true };

test("menu offers only online remote machines with startSession and keeps Another folder…", () => {
  const h = open([session("s1")], { cols: 80, rows: 24, machines: [ONLINE_REMOTE, OLD_REMOTE, OFF_REMOTE] });
  h.screen();
  h.press("\x1bw"); // alt+w opens targets menu
  const screen = h.screen();
  assert.match(screen, /New session on laptop, in a folder you choose/);
  assert.match(screen, /Another folder…/);
  assert.doesNotMatch(screen, /Another folder or machine…/);
  assert.doesNotMatch(screen, /New session on oldbox/);
  assert.doesNotMatch(screen, /New session on offbox/);
});

test("last row stays Another folder… when no remote machine can start sessions", () => {
  const h = open([session("s1")], { cols: 80, rows: 24, machines: [OLD_REMOTE, OFF_REMOTE] });
  h.screen();
  h.press("\x1bw");
  const screen = h.screen();
  assert.match(screen, /Another folder…/);
  assert.doesNotMatch(screen, /Another folder or machine…/);
});

test("choosing a remote machine fetches folders asynchronously and names both in the box", async () => {
  let called: Array<{ machine: string; prefix?: string }> = [];
  const h = open([session("s1")], {
    cols: 80,
    rows: 24,
    machines: [ONLINE_REMOTE],
    remoteFolders: async (machine: string, prefix?: string) => {
      called.push({ machine, prefix });
      return {
        ok: true as const,
        repos: [{ path: "/home/me/api", name: "api", label: "api" }],
        incomplete: false,
        completions: ["/home/me/api/"],
        truncated: false,
      };
    },
  } as any);
  h.screen();
  h.press("\x1bw");
  h.screen();
  h.click("New session on laptop, in a folder you choose");
  await new Promise((r) => setImmediate(r));
  const pickerScreen = h.screen();
  assert.equal(called[0]?.machine, "laptop");
  assert.match(pickerScreen, /\/home\/me\/api/);
  h.type("/home/me/api");
  h.press(KEY.enter);
  const boxScreen = h.screen();
  assert.match(boxScreen, /New session on laptop, in api/);
});

test("sending to a remote machine that went offline sends nothing and keeps the draft", async () => {
  let started = 0;
  const h = open([session("s1")], {
    cols: 80,
    rows: 24,
    machines: [ONLINE_REMOTE],
    remoteFolders: async () => ({
      ok: true as const,
      repos: [{ path: "/home/me/api", name: "api", label: "api" }],
      incomplete: false,
      completions: [],
      truncated: false,
    }),
    startRemoteSession: async () => {
      started++;
      return { ok: true as const, tabId: "t1", paneId: "p1" };
    },
  } as any);
  h.screen();
  h.press("\x1bw");
  h.screen();
  h.click("New session on laptop, in a folder you choose");
  await new Promise((r) => setImmediate(r));
  h.type("/home/me/api");
  h.press(KEY.enter);
  h.type("hello remote");
  // Machine goes offline before send
  h.update([session("s1")], [{ ...ONLINE_REMOTE, status: "offline" as const, since: 1, reason: "lost" }]);
  h.press(KEY.enter);
  await new Promise((r) => setImmediate(r));
  assert.equal(started, 0);
  assert.match(h.screen(), /hello remote/);
});

test("unknown remote start outcome says may have started and never retries", async () => {
  let started = 0;
  const h = open([session("s1")], {
    cols: 80,
    rows: 24,
    machines: [ONLINE_REMOTE],
    remoteFolders: async () => ({
      ok: true as const,
      repos: [{ path: "/home/me/api", name: "api", label: "api" }],
      incomplete: false,
      completions: [],
      truncated: false,
    }),
    startRemoteSession: async () => {
      started++;
      return { ok: false as const, unknown: true, code: "timeout", message: "timed out" };
    },
  } as any);
  h.screen();
  h.press("\x1bw");
  h.screen();
  h.click("New session on laptop, in a folder you choose");
  await new Promise((r) => setImmediate(r));
  h.type("/home/me/api");
  h.press(KEY.enter);
  h.type("hello unknown");
  h.press(KEY.enter);
  await new Promise((r) => setImmediate(r));
  assert.equal(started, 1);
  const screen = h.screen().replace(/\s+/g, " ");
  assert.match(screen, /may have started/i);
  assert.doesNotMatch(screen, /Your message is still here/i);
  assert.match(screen, /kept below/i);
});

test("proven recognizes a delivered remote session by turns or recent.asked only when matched by pane, never by folder+prompt without pane", () => {
  const drafts = newDrafts();
  const input = new Input({ prompt: "" });
  input.setValue("LAPTOP-DRAFT-CHECK");
  drafts.composers.set("r-turns", {
    kind: "new",
    sessionId: "",
    machine: "laptop",
    name: "laptop",
    input,
    pane: "w1:p2",
    sending: false,
    bound: { to: null, as: "new-on laptop\0/home/me/api" },
  } as any);
  const remoteWithTurns = session("remote-turns", {
    machine: "laptop",
    herdr: { paneId: "w1:p2" },
    project: { cwd: "/home/me/api", branch: null, dirty: null },
    turns: 1,
    messages: [],
    said: null,
  });
  assert.equal(proven(drafts, [remoteWithTurns], "pc", undefined), true);
  assert.equal(drafts.composers.has("r-turns"), false);

  const input2 = new Input({ prompt: "" });
  input2.setValue("hello");
  const remoteLaunch = {
    kind: "new",
    sessionId: "",
    machine: "laptop",
    name: "laptop",
    input: input2,
    pane: "w1:p9",
    sending: false,
    bound: { to: null, as: "new-on laptop\0/home/me/api" },
  } as any;
  drafts.composers.set("r-nopane", remoteLaunch);
  const olderRemoteNoPane = session("remote-older", {
    machine: "laptop",
    herdr: null,
    project: { cwd: "/home/me/api", branch: null, dirty: null },
    turns: 1,
    recent: { asked: "hello", askedAt: 100, steps: [] },
    messages: [],
    said: null,
  });
  assert.equal(proven(drafts, [olderRemoteNoPane], "pc", undefined), false);
  assert.equal(drafts.composers.has("r-nopane"), true);

  const input3 = new Input({ prompt: "" });
  input3.setValue("hello");
  const localLaunch = {
    kind: "new",
    sessionId: "",
    machine: null,
    name: "api",
    input: input3,
    pane: "w1:p10",
    sending: false,
    bound: { to: null, as: "new /home/me/api" },
  } as any;
  drafts.composers.set("l-nopane", localLaunch);
  const olderLocalNoPane = session("local-older", {
    machine: "pc",
    herdr: null,
    project: { cwd: "/home/me/api", branch: null, dirty: null },
    turns: 2,
    recent: { asked: "hello", askedAt: 50, steps: [] },
    messages: [],
    said: null,
  });
  assert.equal(proven(drafts, [olderLocalNoPane], "pc", undefined), false);
  assert.equal(drafts.composers.has("l-nopane"), true);
});

test("proven matches entry.machine and not a local pane with the same id, and lostPanes skips remote", async () => {
  const drafts = newDrafts();
  const input = new Input({ prompt: "" });
  input.setValue("hello");
  drafts.composers.set("r1", {
    kind: "new",
    sessionId: "",
    machine: "laptop",
    name: "laptop",
    input,
    pane: "w1:p2",
    sending: false,
    bound: { to: null, as: "new /home/me/api" },
  } as any);
  const localSamePane = session("local-s", { machine: "pc", herdr: { paneId: "w1:p2" }, said: { text: "hello", at: null } });
  assert.equal(proven(drafts, [localSamePane], "pc", undefined), false);
  assert.equal(drafts.composers.has("r1"), true);

  let paneChecked = 0;
  const lost = await lostPanes(drafts, () => [], "pc", {
    pane: async () => { paneChecked++; return "gone"; },
  } as any);
  assert.equal(paneChecked, 0);
  assert.equal(lost.length, 0);

  const remoteSamePane = session("remote-s", { machine: "laptop", herdr: { paneId: "w1:p2" }, said: { text: "hello", at: null } });
  assert.equal(proven(drafts, [localSamePane, remoteSamePane], "pc", undefined), true);
  assert.equal(drafts.composers.has("r1"), false);
});

test("at 40x24 two remote machines with long names fit the width", () => {
  const m1 = { name: "very-long-workstation-alpha", local: false, status: "online" as const, since: null, reason: null, startSession: true };
  const m2 = { name: "very-long-workstation-bravo", local: false, status: "online" as const, since: null, reason: null, startSession: true };
  const h = open([session("s1")], { cols: 40, rows: 24, machines: [m1, m2] });
  h.screen();
  h.press("\x1bw");
  const lines = h.lines();
  assert.equal(lines.length, 24);
  for (const line of lines) assert.ok(visibleWidth(line) <= 40, `overflow: ${line}`);
});
