// Remote new-session draft persistence and safety (S3): points 1-7.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Input } from "@earendil-works/pi-tui";
import { attachStore, keepDrafts } from "../../src/command-center/launches.ts";
import { carriedOver, newDrafts } from "../../src/command-center/view.ts";
import { KEY, open, session } from "./harness.ts";

const ONLINE_REMOTE = { name: "laptop", local: false, status: "online" as const, since: null, reason: null, startSession: true };
const OTHER_REMOTE = { name: "desktop", local: false, status: "online" as const, since: null, reason: null, startSession: true };

const remoteFolders = async () => ({
  ok: true as const,
  repos: [{ path: "/home/me/api", name: "api", label: "api" }],
  incomplete: false,
  completions: ["/home/me/api/"],
  truncated: false,
});

function tempDir(): { root: string; cleanup: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-remote-draft-")));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("1. remote draft meaning names the machine and differs from local same-path draft", async () => {
  const drafts = newDrafts();
  const h = open([session("s1")], { cols: 80, rows: 24, cwd: "/home/me/api", machines: [ONLINE_REMOTE], remoteFolders });
  h.screen();
  h.press("\x1bw");
  h.screen();
  h.click("New session on laptop, in a folder you choose");
  await new Promise((r) => setImmediate(r));
  h.type("/home/me/api");
  h.press(KEY.enter);
  h.type("for laptop");
  // Bound must include machine, not just "new /home/me/api"
  assert.notEqual(h.center["drafts" as keyof typeof h.center], undefined);
  const bound = (h.center as any).drafts.bound as { to: null; as: string } | null;
  assert.ok(bound && bound.as.startsWith("new-on laptop\0/home/me/api"), `expected remote bound, got ${JSON.stringify(bound)}`);
  assert.equal(bound.as.startsWith("new "), false, "older cc must not parse remote bound as local 'new <path>'");
  void drafts;
});

test("2. remote draft restored from disk after closing Pi (child process) names machine and folder and never starts locally", () => {
  const tmp = tempDir();
  try {
    const file = tmp.root;
    const writer = `
      import { attachStore, keepDrafts } from "./src/command-center/launches.ts";
      import { newDrafts } from "./src/command-center/view.ts";
      const d = newDrafts();
      attachStore(d, ${JSON.stringify(file)}, "pc");
      d.machine = "laptop";
      d.folder = "/home/me/api";
      d.field.setText("run on laptop");
      d.bound = { to: null, as: "new-on laptop\\0/home/me/api" };
      keepDrafts(d, "pc", true);
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", writer], { cwd: process.cwd() });

    const restored = newDrafts();
    attachStore(restored, file, "pc");
    assert.equal(restored.destination?.machine ?? null, "laptop");
    assert.equal(restored.destination?.folder, "/home/me/api");
    assert.equal(restored.field.getValue(), "run on laptop");

    const h = open([session("s1")], {
      cols: 80,
      rows: 24,
      cwd: "/other/folder",
      drafts: restored,
      machines: [ONLINE_REMOTE],
      startRemoteSession: async () => ({ ok: true as const, tabId: "t1", paneId: "p1" }),
    });
    const screen = h.screen();
    assert.match(screen, /New session on laptop, in api/);
    assert.match(screen, /run on laptop/);
    assert.equal(h.started.length, 0);
  } finally {
    tmp.cleanup();
  }
});

test("3. carriedOver restores both machine and folder from a single remote composer", () => {
  const input = new Input({ prompt: "" });
  input.setValue("after reload");
  const prev = newDrafts();
  prev.composers.set("r1", {
    kind: "new",
    sessionId: "",
    machine: "laptop",
    name: "a new session in api",
    input,
    sending: false,
    bound: { to: null, as: "new-on laptop\0/home/me/api" },
  } as any);
  const next = carriedOver(prev, "pc");
  assert.equal(next.destination?.machine ?? null, "laptop");
  assert.equal(next.destination?.folder, "/home/me/api");
  assert.equal(next.field.getValue(), "after reload");
});

test("4. bringBack refuses to enter box for wrong machine; alt+i restores both machine and folder", async () => {
  const drafts = newDrafts();
  const h = open([session("s1")], {
    cols: 80,
    rows: 24,
    cwd: "/home/me/api",
    drafts,
    machines: [ONLINE_REMOTE, OTHER_REMOTE],
    remoteFolders,
    startRemoteSession: async () => ({ ok: false as const, unknown: false, code: "refused", message: "no space" }),
  });
  h.screen();
  h.press("\x1bw");
  h.screen();
  h.click("New session on laptop, in a folder you choose");
  await new Promise((r) => setImmediate(r));
  h.type("/home/me/api");
  h.press(KEY.enter);
  h.type("failed remote");
  // Move to local folder before the start fails
  const entry = (h.center as any).take("failed remote", { machine: "laptop" });
  (h.center as any).chooseFolder("/home/me/api", true);
  assert.equal(drafts.destination?.machine ?? null, null);
  (h.center as any).bringBack(entry);
  // Must NOT enter the local box
  assert.equal(drafts.field.getValue(), "");
  assert.equal(drafts.composers.size, 1);
  // alt+i brings back both machine and folder
  h.press("\x1bi");
  assert.equal(drafts.destination?.machine ?? null, "laptop");
  assert.equal(drafts.destination?.folder, "/home/me/api");
  assert.equal(drafts.field.getValue(), "failed remote");
});

test("5. choosing a session then New session again clears remote machine", async () => {
  const drafts = newDrafts();
  const h = open([session("s1")], { cols: 80, rows: 24, drafts, machines: [ONLINE_REMOTE], remoteFolders });
  h.screen();
  h.press("\x1bw");
  h.screen();
  h.click("New session on laptop, in a folder you choose");
  await new Promise((r) => setImmediate(r));
  h.type("/home/me/api");
  h.press(KEY.enter);
  assert.equal(drafts.destination?.machine ?? null, "laptop");
  // Choose local place
  h.press("\x1bw");
  h.screen();
  h.click("New session in here");
  assert.equal(drafts.destination?.machine ?? null, null);
});

test("6. unconfigured remote machine sends nothing, keeps text, says so, no local fallback", () => {
  const drafts = newDrafts();
  drafts.destination = { machine: "gone-machine", folder: "/home/me/api" };
  drafts.field.setText("stay safe");
  drafts.bound = { to: null, as: "new-on gone-machine\0/home/me/api" };
  const h = open([session("s1")], { cols: 80, rows: 24, cwd: "/home/me/api", drafts, machines: [] });
  h.screen();
  h.press(KEY.enter);
  assert.equal(h.started.length, 0);
  assert.equal(drafts.field.getValue(), "stay safe");
  assert.match(h.screen().replace(/\s+/g, " "), /gone-machine is not connected/);
});

test("7. strip line of a text waiting for a remote place names the machine", () => {
  const drafts = newDrafts();
  const input = new Input({ prompt: "" });
  input.setValue("booting there");
  drafts.composers.set("r1", {
    kind: "new",
    sessionId: "",
    machine: "laptop",
    name: "a new session in api",
    input,
    pane: "w1:p5",
    sending: false,
    bound: { to: null, as: "new-on laptop\0/home/me/api" },
  } as any);
  const h = open([session("s1")], { cols: 80, rows: 24, drafts, machines: [ONLINE_REMOTE] });
  assert.match(h.screen(), /Starting a session on laptop in api: “booting there”/);
});

test("8. kept or returned lines for another machine name the machine, readable at 40 cols", () => {
  const make = (extra: Record<string, unknown>) => {
    const drafts = newDrafts();
    const input = new Input({ prompt: "" });
    input.setValue("deploy there");
    drafts.composers.set("r1", {
      kind: "new",
      sessionId: "",
      machine: "laptop",
      name: "a new session in api",
      input,
      sending: false,
      bound: { to: null, as: "new-on laptop\0/home/me/api" },
      ...extra,
    } as any);
    return open([session("s1")], { cols: 40, rows: 24, drafts, machines: [ONLINE_REMOTE] }).screen();
  };
  assert.match(make({ maybe: true }).replace(/\s+/g, " "), /May have arrived at a new session on laptop in api: “deploy there”/);
  assert.match(make({ returned: true }).replace(/\s+/g, " "), /Not sent to a new session on laptop in api: “deploy there”/);
  assert.match(make({ failed: "no space" }).replace(/\s+/g, " "), /a new session on laptop in api: no space/);
});
