// T1-T2 (S3): destination stays bound across images, close/undo, lost panes, too_large rejection, restarts, and relative attachments.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { attachStore, keepDrafts } from "../../src/command-center/launches.ts";
import { newDrafts } from "../../src/command-center/view.ts";
import { PNG } from "../attach/pictures.ts";
import { KEY, open, session } from "./harness.ts";

const proj = (cwd: string) => ({ cwd, branch: null, dirty: null });
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
const can = { sendMessage: true, answerQuestion: false, cancelSubagent: false, abortTurn: true, sendImages: true };
const STARTED = { ok: true, tabId: "w1:t2", paneId: "w1:p2" } as const;

type Ui = ReturnType<typeof open>;
const words = (ui: Ui) => ui.screen().replace(/\s+/g, " ");
const request = (ui: Ui, at = 0) => ui.sent[at]!.request as { kind: string; text: string; images?: Array<{ path: string }> };
const settled = async (ui: Ui) => { await ui.tick(); await new Promise((r) => setImmediate(r)); ui.screen(); };
const clock = (t: TestContext) => t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_800_000_000_000 });

function makeTempDirs(names: string[]): { root: string; paths: Record<string, string>; cleanup: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-dest-kept-")));
  const paths: Record<string, string> = {};
  for (const name of names) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    paths[name] = dir;
  }
  return { root, paths, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function chooseOther(ui: Ui): void {
  ui.click("+ New session");
  ui.hit(KEY.down, KEY.enter);
}

const bornIn = (cwd: string, id = "fresh", over: Parameters<typeof session>[1] = {}) =>
  session(id, { pid: 50, herdr: { paneId: "w1:p2" } as never, project: proj(cwd), capabilities: can, state: "idle", ...over });

test("1a. new session with images in a non-cwd folder launches there without a message and sends images and text only to that session", async () => {
  const tmp = makeTempDirs(["repo-a", "repo-b", "img"]);
  try {
    const shot = join(tmp.paths["img"]!, "shot.png");
    writeFileSync(shot, PNG);
    const ui = open([session("b", { project: proj(tmp.paths["repo-b"]!) })], { cwd: tmp.paths["repo-a"]!, inspect: ({ pid }) => pid === 50 ? "session" : "not-that-session" });
    chooseOther(ui);
    assert.match(ui.screen(), /New session in repo-b/);
    ui.type("see ");
    ui.press(paste(shot));
    await settled(ui);
    ui.hit(KEY.enter);
    await ui.finishStart(STARTED);

    assert.equal(ui.started.length, 1);
    assert.equal(ui.started[0]!.cwd, tmp.paths["repo-b"]!);
    assert.equal(ui.started[0]!.text, null);
    assert.equal(ui.sent.length, 0);

    // Another session in the wrong pane or folder does not receive it.
    const wrongPane = bornIn(tmp.paths["repo-b"]!, "wrong-pane", { herdr: { paneId: "w1:p9" } as never });
    const otherPid = bornIn(tmp.paths["repo-b"]!, "other-pid", { pid: 99 });
    ui.update([wrongPane, otherPid]);
    await settled(ui);
    assert.equal(ui.sent.length, 0);

    const target = bornIn(tmp.paths["repo-b"]!);
    ui.update([wrongPane, otherPid, target]);
    await settled(ui);
    assert.equal(ui.sent.length, 1);
    assert.equal(ui.sent[0]!.target.id, "fresh");
    assert.equal(request(ui).kind, "send_prompt");
    assert.equal(request(ui).text, "see [Image #1]");
    assert.deepEqual(readFileSync(request(ui).images![0]!.path), PNG);
    await ui.settle({ status: "accepted", data: {} });
    assert.match(words(ui), /Sent to “fresh”/);
  } finally {
    tmp.cleanup();
  }
});

test("1b. new session with images that never comes up in time returns all to the box with that folder", async (t) => {
  clock(t);
  const tmp = makeTempDirs(["repo-a", "repo-b", "img"]);
  try {
    const shot = join(tmp.paths["img"]!, "shot.png");
    writeFileSync(shot, PNG);
    const ui = open([session("b", { project: proj(tmp.paths["repo-b"]!) })], { cwd: tmp.paths["repo-a"]!, inspect: ({ pid }) => pid === 50 ? "session" : "not-that-session" });
    chooseOther(ui);
    ui.type("wait for me ");
    ui.press(paste(shot));
    await settled(ui);
    ui.hit(KEY.enter);
    await ui.finishStart(STARTED);

    t.mock.timers.tick(62_000);
    await settled(ui);
    assert.match(words(ui), /The new session in repo-b didn't show up in 60 seconds/);
    assert.match(ui.screen(), /New session in repo-b/);
    assert.match(ui.screen(), /\[Image #1\] shot\.png/);
    assert.match(ui.screen(), /wait for me/);
  } finally {
    tmp.cleanup();
  }
});

test("2. closing a session started in a non-cwd folder and Undo; Open session after starting", async (t) => {
  clock(t);
  const tmp = makeTempDirs(["repo-a", "repo-b"]);
  try {
    const inB = session("beta", { state: "idle", herdr: { paneId: "w1:p2" }, pid: 42, project: proj(tmp.paths["repo-b"]!) });
    const ui = open([inB], { cols: 150, rows: 50, cwd: tmp.paths["repo-a"]! });
    ui.screen();
    ui.card("repo-b");
    t.mock.timers.tick(1000);
    ui.click("Close session");
    await settled(ui);
    assert.match(ui.screen(), /Closed “beta” +Undo/);
    ui.click("Undo");
    assert.match(ui.screen(), /repo-b/);
    t.mock.timers.tick(6 * 60_000);
    await settled(ui);
    assert.equal(ui.closed.length, 0);

    // Now start a new session in repo-b and use Open session.
    chooseOther(ui);
    ui.type("hi b");
    ui.hit(KEY.enter);
    await ui.finishStart(STARTED);
    assert.match(ui.screen(), /Sent to a new session in repo-b/);
    ui.click("Open session");
    await settled(ui);
    assert.deepEqual(ui.asked, ["show w1:t2"]);
  } finally {
    tmp.cleanup();
  }
});

test("3. a lost pane returns the draft naming that non-cwd folder", async (t) => {
  clock(t);
  const tmp = makeTempDirs(["repo-a", "repo-b"]);
  try {
    let pane: "there" | "gone" = "there";
    const ui = open([session("b", { project: proj(tmp.paths["repo-b"]!) })], { cwd: tmp.paths["repo-a"]!, pane: () => pane });
    chooseOther(ui);
    ui.type("lost pane msg");
    ui.hit(KEY.enter);
    await ui.finishStart(STARTED);

    pane = "gone";
    t.mock.timers.tick(2000);
    await settled(ui);
    assert.match(ui.screen(), /New session in repo-b/);
    assert.match(ui.screen(), /lost pane msg/);
    assert.match(words(ui), /Your message is still here/);
  } finally {
    tmp.cleanup();
  }
});

test("4. a machine that refuses with {status:'rejected',code:'too_large'} keeps text and images in the box", async () => {
  const tmp = makeTempDirs(["repo-a", "repo-b", "img"]);
  try {
    const shot = join(tmp.paths["img"]!, "shot.png");
    writeFileSync(shot, PNG);
    const ui = open([session("b", { project: proj(tmp.paths["repo-b"]!) })], { cwd: tmp.paths["repo-a"]!, inspect: ({ pid }) => pid === 50 ? "session" : "not-that-session" });
    chooseOther(ui);
    ui.type("too big ");
    ui.press(paste(shot));
    await settled(ui);
    ui.hit(KEY.enter);
    await ui.finishStart(STARTED);
    ui.update([bornIn(tmp.paths["repo-b"]!)]);
    await settled(ui);
    await ui.settle({ status: "rejected", code: "too_large", message: "Message too large." } as never);
    assert.match(words(ui), /Message too large\.|too large/i);
    ui.hit("\x1bi");
    assert.match(ui.screen(), /too big/);
    assert.match(ui.screen(), /\[Image #1\] shot\.png/);
  } finally {
    tmp.cleanup();
  }
});

test("5. closing cc while the launch is unanswered and opening it again from another folder keeps the bound folder", async () => {
  const tmp = makeTempDirs(["repo-a", "repo-b", "repo-c"]);
  try {
    const drafts = newDrafts();
    const first = open([session("b", { project: proj(tmp.paths["repo-b"]!) })], { drafts, cwd: tmp.paths["repo-a"]! });
    chooseOther(first);
    first.type("unanswered launch");
    first.hit(KEY.enter);
    // Do not call finishStart; dispose while unanswered.
    first.center.dispose();

    const second = open([session("a", { project: proj(tmp.paths["repo-a"]!) })], { drafts, cwd: tmp.paths["repo-c"]! });
    await settled(second);
    assert.match(words(second), /unanswered launch/);
    assert.match(words(second), /repo-b/);
    assert.equal(second.started.length, 0);
  } finally {
    tmp.cleanup();
  }
});

test("6. attached file with a relative path resolves against the chosen destination folder, not cc's cwd", async () => {
  const tmp = makeTempDirs(["repo-a", "repo-b"]);
  try {
    writeFileSync(join(tmp.paths["repo-b"]!, "notes.txt"), "from repo-b");
    const ui = open([session("b", { project: proj(tmp.paths["repo-b"]!) })], { cwd: tmp.paths["repo-a"]!, inspect: ({ pid }) => pid === 50 ? "session" : "not-that-session" });
    chooseOther(ui);
    assert.match(ui.screen(), /New session in repo-b/);
    ui.press(paste("./notes.txt"));
    await settled(ui);
    assert.match(ui.screen(), /notes\.txt/);
    assert.doesNotMatch(ui.screen(), /couldn't find|not found|does not exist/i);
  } finally {
    tmp.cleanup();
  }
});

test("mutation-a guard: attachStore restores the bound folder from disk when reopening cc from another cwd", () => {
  const tmp = makeTempDirs(["repo-a", "repo-b", "repo-c", "store"]);
  try {
    // Run the first session in a child process so pid and globalThis draft token differ when adopting.
    const script = `
      import { attachStore, keepDrafts } from "./src/command-center/launches.ts";
      import { newDrafts } from "./src/command-center/view.ts";
      import { KEY, open, session } from "./tests/command-center/harness.ts";
      const [store, repoA, repoB] = process.argv.slice(1);
      const drafts = newDrafts();
      attachStore(drafts, store, "pc");
      const first = open([session("b", { project: { cwd: repoB, branch: null, dirty: null } })], { drafts, cwd: repoA });
      first.click("+ New session");
      first.hit(KEY.down, KEY.enter);
      first.type("saved to disk for b");
      keepDrafts(drafts, "pc", true);
      first.center.dispose();
    `;
    execFileSync(process.execPath, ["--input-type=module", "-e", script, tmp.paths["store"]!, tmp.paths["repo-a"]!, tmp.paths["repo-b"]!], {
      cwd: process.cwd(),
      stdio: "pipe",
      timeout: 20_000,
    });

    const drafts2 = newDrafts();
    attachStore(drafts2, tmp.paths["store"]!, "pc");
    const second = open([session("a", { project: { cwd: tmp.paths["repo-a"]!, branch: null, dirty: null } })], { drafts: drafts2, cwd: tmp.paths["repo-c"]! });
    assert.match(second.screen(), /New session in repo-b/);
    assert.match(second.screen(), /saved to disk for b/);
    second.hit(KEY.enter);
    assert.deepEqual(second.started, [{ cwd: tmp.paths["repo-b"]!, text: "saved to disk for b" }]);
  } finally {
    tmp.cleanup();
  }
});
