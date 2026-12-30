import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { inboxDir, transcriptDir } from "../../src/protocol/wire.ts";
import { REMOTE_LIMITS } from "../../src/remote/wire.ts";
import { fakeInboxOwner, tempDir } from "../protocol/fixtures.ts";
import { type Dirs, machineDirs, publishSession, type Raw, rawHelper, transcript, until } from "./helpers.ts";

const running: Raw[] = [];
after(() => { for (const h of running) h.child.kill("SIGKILL"); });
const start = (dirs: Dirs, serve?: string) => { const h = rawHelper(dirs, serve); running.push(h); return h; };
const data = (h: Raw) => h.lines.filter((l) => l.type === "sessions");
const reply = (h: Raw, id: number) => h.lines.find((l) => l.type === "outcome" && l.id === id);

test("says hello, then the whole read with transcript exchanges", async () => {
  const dirs = machineDirs();
  publishSession(dirs, "s1");
  transcript(dirs, "s1", [{ from: "s2", text: "hola" }]);
  const h = start(dirs);
  const first = await until(() => data(h)[0], 8000, "sessions");
  assert.deepEqual({ ...h.lines[0], now: 0 }, { type: "hello", version: 1, hostname: hostname(), platform: process.platform, stages: true, images: true, now: 0 });
  assert.ok(Math.abs(h.lines[0].now - Date.now()) < 5000);
  assert.equal(first.sessions[0].id, "s1");
  assert.equal(first.sessions[0].messages[0].text, "hola");
  assert.deepEqual(first.skipped, []);
});

test("sends the data again only when it changes, and a heartbeat meanwhile", async () => {
  const dirs = machineDirs();
  publishSession(dirs, "s1");
  const h = start(dirs);
  await until(() => data(h)[0], 8000, "sessions");
  await until(() => h.lines.some((l) => l.type === "heartbeat"), 8000, "heartbeat");
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(data(h).length, 1);
  publishSession(dirs, "s2");
  await until(() => data(h)[1], 8000, "second sessions");
  assert.deepEqual(data(h)[1].sessions.map((s: any) => s.id).sort(), ["s1", "s2"]);
});

test("runs an allowed request with sendAction and replies with its id", async () => {
  const dirs = machineDirs();
  publishSession(dirs, "s1");
  const owner = fakeInboxOwner(dirs.agentDir, "s1", () => ({ ok: true, data: { done: 1 } }));
  const h = start(dirs);
  h.say({ id: 7, sessionId: "s1", request: { kind: "send_prompt", text: "go" } });
  const got = await until(() => reply(h, 7), 8000, "outcome");
  owner.close();
  assert.deepEqual(got.outcome, { status: "accepted", data: { done: 1 } });
  assert.equal(owner.seen.length, 1);
});

test("refuses every other kind, unknown sessions and bad input, writing nothing", async () => {
  const dirs = machineDirs();
  publishSession(dirs, "s1");
  const owner = fakeInboxOwner(dirs.agentDir, "s1");
  const h = start(dirs);
  h.say({ id: 1, sessionId: "s1", request: { kind: "apply_profile", name: "fast" } });
  h.say({ id: 2, sessionId: "s1", request: { kind: "set_permission", mode: "yolo" } });
  h.say({ id: 3, sessionId: "s1", request: { kind: "send_prompt", text: 5 } });
  h.say({ id: 4, sessionId: "nobody", request: { kind: "abort_turn" } });
  h.say("not json");
  h.say("null");
  h.say(`{"id":5,"sessionId":"s1","request":{"kind":"send_prompt","text":"${"x".repeat(200_000)}"}}`);
  h.say({ id: 6, sessionId: "s1", request: { kind: "send_prompt", text: "y".repeat(5000) } });
  await until(() => reply(h, 6), 8000, "last outcome");
  owner.close();
  for (const id of [1, 2, 3, 6]) assert.equal(reply(h, id)?.outcome.status, "rejected", `request ${id}`);
  assert.equal(reply(h, 4)?.outcome.status, "unavailable");
  assert.equal(reply(h, 5), undefined);
  assert.equal(owner.seen.length, 0);
  assert.deepEqual(readdirSync(inboxDir(dirs.agentDir, "s1")).filter((f) => f.endsWith(".json")), []);
});

for (const [name, stop] of [
  ["stdin closes", (h: Raw) => h.child.stdin!.end()],
  ["SIGTERM", (h: Raw) => h.child.kill("SIGTERM")],
  ["SIGHUP", (h: Raw) => h.child.kill("SIGHUP")],
  ["stdout breaks", (h: Raw) => h.child.stdout!.destroy()],
] as const) {
  test(`exits cleanly when ${name}, also with an action waiting`, async () => {
    const dirs = machineDirs();
    publishSession(dirs, "s1");
    const owner = fakeInboxOwner(dirs.agentDir, "s1");
    const h = start(dirs);
    await until(() => data(h)[0], 8000, "sessions");
    h.say({ id: 1, sessionId: "s1", request: { kind: "abort_turn" } });
    await until(() => owner.seen.length === 1, 8000, "action");
    owner.close();
    stop(h);
    if (name === "stdout breaks") publishSession(dirs, "s2");
    await until(h.exited, 9000, "exit");
    assert.equal(h.child.exitCode, 0);
  });
}

test("needs no node_modules", async () => {
  const bare = tempDir("pcc-bare-");
  cpSync(fileURLToPath(new URL("../../src", import.meta.url)), join(bare, "src"), { recursive: true });
  cpSync(fileURLToPath(new URL("../../package.json", import.meta.url)), join(bare, "package.json"));
  const dirs = machineDirs();
  publishSession(dirs, "s1");
  const h = start(dirs, join(bare, "src", "remote", "serve.ts"));
  assert.equal((await until(() => data(h)[0], 8000, "sessions")).sessions[0].id, "s1");
});

test("compiled dist/remote/serve.js serves hello, sessions and synthetic requests without node_modules", async () => {
  const bare = tempDir("pcc-dist-");
  const outDir = join(bare, "dist");
  writeFileSync(join(bare, "package.json"), JSON.stringify({ type: "module" }));
  execFileSync("npm", ["run", "build:remote", "--", "--outDir", outDir], { stdio: "pipe" });
  const dirs = machineDirs();
  publishSession(dirs, "s1");
  const owner = fakeInboxOwner(dirs.agentDir, "s1", () => ({ ok: true, data: { via: "dist" } }));
  const distServe = join(outDir, "remote", "serve.js");
  const h = start(dirs, distServe);
  let stderr = "";
  h.child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  const wait = <T>(probe: () => T | undefined | false, what: string) => until(() => {
    if (h.exited()) throw new Error(`helper exited early (${h.child.exitCode}) waiting for ${what}: ${stderr.trim()}`);
    return probe();
  }, 8000, what);
  try {
    const first = await wait(() => data(h)[0], "sessions");
    assert.equal(h.lines[0].type, "hello");
    assert.equal(first.sessions[0].id, "s1");
    h.say({ id: 42, sessionId: "s1", request: { kind: "send_prompt", text: "from dist" } });
    const got = await wait(() => reply(h, 42), "outcome");
    assert.deepEqual(got.outcome, { status: "accepted", data: { via: "dist" } });
    assert.equal(owner.seen.length, 1);
  } finally {
    owner.close();
    h.child.kill("SIGKILL");
  }
});

test("never writes a line the client would refuse as too long", async () => {
  const dirs = machineDirs();
  for (let i = 0; i < 100; i++) {
    publishSession(dirs, `s${i}`);
    transcript(dirs, `s${i}`, Array.from({ length: 50 }, () => ({ from: "x", text: "w".repeat(2000) })));
  }
  const h = start(dirs);
  await until(() => data(h)[0], 15_000, "sessions");
  assert.ok(Buffer.byteLength(h.stdout().split("\n")[1]!) <= REMOTE_LIMITS.line);
  assert.equal(data(h)[0].sessions.length, 100);
});

test("long notices give way before any session is left out", async () => {
  const dirs = machineDirs();
  const ids = Array.from({ length: 24 }, (_, i) => `s${i}`);
  const at = new Date().toISOString();
  const dir = transcriptDir(dirs.agentDir, "/work/app");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const id of ids) {
    publishSession(dirs, id);
    const entries: object[] = [{ type: "message", id: "u", timestamp: at, message: { role: "user", content: "tell them" } }];
    for (let n = 0; n < 50; n++) {
      const args = { recipient_session_id: `r${n}`, message: "w".repeat(7900), reason: "x" };
      entries.push({ type: "message", id: `c${n}`, timestamp: at, message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: `t${n}`, name: "orchestrator_send_message", arguments: args }] } });
      entries.push({ type: "message", id: `r${n}`, timestamp: at, message: { role: "toolResult", toolCallId: `t${n}`, toolName: "orchestrator_send_message", content: [], details: { error: "not accepted" } } });
    }
    writeFileSync(join(dir, `2026-01-01T00-00-00-000Z_${id}.jsonl`), entries.map((e) => `${JSON.stringify(e)}\n`).join(""), { mode: 0o600 });
  }
  const h = start(dirs);
  await until(() => data(h).at(-1)?.sessions.every((s: { recent?: { asked?: string } }) => s.recent?.asked), 20_000, "every transcript read");
  assert.equal(data(h).at(-1).sessions.length, ids.length);
  assert.ok(h.stdout().split("\n").every((line) => Buffer.byteLength(line) <= REMOTE_LIMITS.line));
});

test("holds a bounded number of waiting actions", async () => {
  const dirs = machineDirs();
  publishSession(dirs, "s1");
  const owner = fakeInboxOwner(dirs.agentDir, "s1");
  const h = start(dirs);
  for (let id = 1; id <= 17; id++) h.say({ id, sessionId: "s1", request: { kind: "abort_turn" } });
  const got = await until(() => reply(h, 17), 8000, "outcome");
  owner.close();
  assert.equal(got.outcome.code, "busy");
});

test("long subagent texts give way before any session is left out", async () => {
  const dirs = machineDirs();
  const ids = Array.from({ length: 60 }, (_, i) => `s${i}`);
  const at = new Date().toISOString();
  const dir = transcriptDir(dirs.agentDir, "/work/app");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tasks = Array.from({ length: 24 }, (_, n) => `t${n}`);
  for (const id of ids) {
    const items = tasks.map((task) => ({ id: task, name: "worker", role: null, state: "completed", step: "done", model: "m", thinking: null, spend: { tokens: 1, cost: 0 } }));
    publishSession(dirs, id, { agents: { items, active: 0, spend: { runs: tasks.length, tokens: 1, cost: 0 } } });
    const entries: object[] = [{ type: "message", id: "u", timestamp: at, message: { role: "user", content: "go" } }];
    for (const task of tasks) {
      entries.push({ type: "custom_message", id: task, timestamp: at, customType: "gentle-agents.result", content: "€".repeat(2100), details: { gentleAgents: { taskId: task, agent: "worker", status: "completed" } } });
    }
    writeFileSync(join(dir, `2026-01-01T00-00-00-000Z_${id}.jsonl`), entries.map((e) => `${JSON.stringify(e)}\n`).join(""), { mode: 0o600 });
  }
  const h = start(dirs);
  await until(() => data(h).at(-1)?.sessions.every((s: { recent?: { asked?: string } }) => s.recent?.asked), 20_000, "every transcript read");
  const { sessions } = data(h).at(-1);
  assert.equal(sessions.length, ids.length);
  assert.equal(sessions[0].subagents.length, tasks.length);
  assert.ok(h.stdout().split("\n").every((line) => Buffer.byteLength(line) <= REMOTE_LIMITS.line));
});

test("T41a forwards digest for dialog- tool_permission and rejects dialog- without digest", async () => {
  const dirs = machineDirs();
  publishSession(dirs, "s1", {
    pendingQuestion: {
      kind: "prompt",
      toolCallId: "dialog-4",
      remoteKind: "tool_permission",
      actionText: "echo hello",
      digest: "sha256:serve-digest",
      allowedOptions: [0, 2],
      terminalOnly: false,
      questions: [{
        question: "Allow bash?",
        header: "Permission",
        options: [{ label: "Allow once" }, { label: "Always allow" }, { label: "Deny" }],
        multi: false,
        custom: false,
      }],
    },
  });
  const owner = fakeInboxOwner(dirs.agentDir, "s1", () => ({ ok: true, data: {} }));
  const h = start(dirs);
  await until(() => data(h)[0], 8000, "sessions");

  h.say({ id: 10, sessionId: "s1", request: { kind: "answer_question", toolCallId: "dialog-4", option: 0 } });
  h.say({ id: 11, sessionId: "s1", request: { kind: "answer_question", toolCallId: "dialog-4", option: 0, digest: 123 } });
  h.say({ id: 12, sessionId: "s1", request: { kind: "answer_question", toolCallId: "dialog-4", option: 0, digest: "sha256:serve-digest" } });
  await until(() => reply(h, 12), 8000, "accepted outcome");
  owner.close();

  assert.equal(reply(h, 10)?.outcome.status, "rejected");
  assert.equal(reply(h, 11)?.outcome.status, "rejected");
  assert.equal(reply(h, 12)?.outcome.status, "accepted");
  assert.equal(owner.seen.length, 1);
  assert.deepEqual(JSON.parse(owner.seen[0]!).args, {
    toolCallId: "dialog-4",
    option: 0,
    via: "session",
    digest: "sha256:serve-digest",
  });
});
