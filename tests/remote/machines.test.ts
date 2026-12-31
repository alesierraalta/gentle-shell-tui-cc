import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadMachines } from "../../src/remote/config.ts";
import { receivedRead } from "../../src/protocol/received.ts";
import { createMachines, type Machines, type MachineConfig, type MachinesOptions, mergeMachines, sessionKey } from "../../src/remote/machines.ts";
import { isCleanFolderPath, MAX_REMOTE_PATH } from "../../src/remote/wire.ts";
import { choiceQuestion, fakeInboxOwner, tempDir } from "../protocol/fixtures.ts";
import { fake, HELLO, helperCommand, machineDirs, publishSession, transcript, until } from "./helpers.ts";

const open: Machines[] = [];
after(() => { for (const m of open) m.close(); });
function start(configs: MachineConfig[], options: MachinesOptions = {}) {
  const m = createMachines(configs, { hostname: "this-one", ...options });
  open.push(m);
  return m;
}
const state = (m: Machines, name: string) => m.read().find((s) => s.name === name);
const online = (m: Machines, name: string, sessions = 1) => until(() => { const s = state(m, name); return s?.status === "online" && s.sessions.length >= sessions && s; }, 8000, `${name} online`);
const offline = (m: Machines, name: string) => until(() => { const s = state(m, name); return s?.status === "offline" && s; }, 8000, `${name} offline`);
const EMPTY = { sessions: [], skipped: [] };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const session = (id: string, extra = {}) => ({
  id, name: "n", source: "desktop", updatedAt: Date.now(), state: "idle", messages: [], subagents: [], question: null,
  capabilities: { sendMessage: true, answerQuestion: false, cancelSubagent: false, abortTurn: true }, ...extra,
});
const sends = (sessions: unknown[]) => `${HELLO} say({ type: "sessions", now: Date.now(), sessions: ${JSON.stringify(sessions)}, skipped: [] });`;
const STAY = "setInterval(() => {}, 1000);";

test("the same session id on two machines stays two sessions, links included", async () => {
  const a = machineDirs();
  const b = machineDirs();
  for (const [dirs, text] of [[a, "from a"], [b, "from b"]] as const) {
    publishSession(dirs, "same");
    transcript(dirs, "same", [{ from: "peer", text }]);
  }
  const m = start([{ name: "a", command: helperCommand(a) }, { name: "b", command: helperCommand(b) }]);
  await online(m, "a");
  await online(m, "b");
  const local = { sessions: state(m, "a")!.sessions.map((s) => ({ ...s, machine: null, messages: [] })), skipped: [] };
  const merged = mergeMachines(local, "this-one", m.read());
  assert.equal(new Set(merged.sessions.map(sessionKey)).size, 3);
  for (const name of ["a", "b"]) {
    const s = merged.sessions.find((x) => x.machine === name)!;
    const [message] = s.messages as any[];
    assert.equal(message.text, `from ${name}`);
    assert.equal(sessionKey({ machine: message.from.machine, id: message.from.sessionId }), sessionKey({ machine: name, id: "peer" }));
    assert.equal(sessionKey({ machine: message.to.machine, id: message.to.sessionId }), sessionKey(s));
    assert.deepEqual([s.agentDir, s.hubDir, s.profiles], [null, null, null]);
    assert.equal(s.pid, process.pid);
  }
});

test("a request reaches only the machine it names", async () => {
  const a = machineDirs();
  const b = machineDirs();
  publishSession(a, "same");
  publishSession(b, "same");
  const ownerA = fakeInboxOwner(a.agentDir, "same", () => ({ ok: true, data: {} }));
  const ownerB = fakeInboxOwner(b.agentDir, "same", () => ({ ok: true, data: {} }));
  const m = start([{ name: "a", command: helperCommand(a) }, { name: "b", command: helperCommand(b) }]);
  const s = (await online(m, "b")).sessions[0]!;
  await online(m, "a");
  assert.equal(s.capabilities.sendMessage, true);
  assert.deepEqual(await m.send(s, { kind: "send_prompt", text: "for b" }), { status: "accepted", data: {} });
  ownerA.close();
  ownerB.close();
  assert.equal(ownerA.seen.length, 0);
  assert.equal(ownerB.seen.length, 1);
  assert.equal((await m.send({ machine: "c", id: "same" }, { kind: "abort_turn" })).status, "unavailable");
});

test("answers a question of a remote session", async () => {
  const a = machineDirs();
  publishSession(a, "q", { pendingQuestion: choiceQuestion() });
  const owner = fakeInboxOwner(a.agentDir, "q", () => ({ ok: true, data: {} }));
  const m = start([{ name: "a", command: helperCommand(a) }]);
  const s = (await online(m, "a")).sessions[0]!;
  assert.equal(s.question?.answerable, true);
  assert.equal(s.capabilities.answerQuestion, true);
  assert.equal((await m.send(s, { kind: "answer_question", toolCallId: "call-1", option: 1 })).status, "accepted");
  owner.close();
});

test("profiles are off and refused here, without reaching the helper", async () => {
  const log = join(tempDir(), "stdin");
  const code = `${sends([session("s", { capabilities: { sendMessage: true, applyProfile: true }, profiles: { active: "x", items: [{ name: "x" }] } })])} process.stdin.on("data", (d) => require("node:fs").appendFileSync(process.argv[1], d));`;
  const m = start([{ name: "a", command: fake(code, log) }]);
  const s = (await online(m, "a")).sessions[0]!;
  assert.equal(s.capabilities.applyProfile, undefined);
  assert.equal(s.profiles, null);
  for (const request of [{ kind: "apply_profile", name: "x" }, { kind: "set_permission" }]) {
    assert.equal((await m.send(s, request as never)).status, "rejected");
  }
  await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => readFileSync(log));
});

test("a connection lost after writing says it may have run, and is never retried", async () => {
  const log = join(tempDir(), "stdin");
  const code = `${sends([session("s")])} process.stdin.on("data", (d) => { require("node:fs").appendFileSync(process.argv[1], d); process.exit(3); });`;
  const m = start([{ name: "a", command: fake(code, log) }], { retryMs: 50 });
  const s = (await online(m, "a")).sessions[0]!;
  assert.deepEqual(await m.send(s, { kind: "abort_turn" }), { status: "timeout", retracted: false });
  await offline(m, "a").catch(() => {});
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(readFileSync(log, "utf8").split("\n").filter(Boolean).length, 1);
});

test("an action that gets no reply times out as possibly run", async () => {
  const m = start([{ name: "a", command: fake(`${sends([session("s")])} process.stdin.resume();`) }]);
  const s = (await online(m, "a")).sessions[0]!;
  assert.deepEqual(await m.send(s, { kind: "abort_turn" }, { timeoutMs: 100 }), { status: "timeout", retracted: false });
  const stop = new AbortController();
  const pending = m.send(s, { kind: "abort_turn" }, { signal: stop.signal });
  stop.abort();
  assert.deepEqual(await pending, { status: "timeout", retracted: false });
});

test("validates and sanitizes what a machine sends, like local files", async () => {
  const evil = "\u001b]0;pwn\u0007\u001b[31mred‮";
  const hostile = [
    session("ok", {
      name: evil, machine: "forged", agentDir: "/etc", hubDir: "/tmp", pid: 1, activityLabel: "x".repeat(10_000), state: "exploding",
      messages: [{ from: { sessionId: "a\nb", label: evil }, to: { sessionId: "ok", label: "me" }, text: evil, at: 1 }, { from: "root", text: "no" }, 7],
      question: { kind: "choice", toolCallId: "c", answerable: true, parts: [{ question: evil, options: [], multi: false }] },
      tasks: { items: Array.from({ length: 600 }, () => ({ id: 1, title: evil })) },
    }),
    session("bad\u001b[1mid"), null, 4, { id: "" }, session("ok"),
  ];
  const m = start([{ name: "a", command: fake(`${sends(hostile)} ${STAY}`) }]);
  const got = await online(m, "a");
  assert.deepEqual(got.sessions.map((s) => s.id), ["ok"]);
  const [s] = got.sessions;
  assert.doesNotMatch(JSON.stringify(s), /\\u001b|pwn|‮/);
  assert.deepEqual([s!.name, s!.machine, s!.agentDir, s!.hubDir, s!.state], ["red", "a", null, null, "idle"]);
  assert.equal(s!.activityLabel.length, 500);
  assert.equal(s!.tasks.items.length, 200);
  assert.equal(s!.messages.length, 1);
  assert.equal((s!.messages[0] as any).from.sessionId, null);
  assert.equal(s!.question?.answerable, false);
});

test("keeps what the other machine read from the transcript: last words, and that a state is a guess", async () => {
  const at = Date.now();
  const m = start([{ name: "a", command: fake(`${sends([session("s", { said: { text: "All done", at }, inferred: true, activeAt: at }), session("t", { said: "no", inferred: "yes", activeAt: "x" })])} ${STAY}`) }]);
  const [s, t] = (await online(m, "a")).sessions;
  assert.equal(s!.said?.text, "All done");
  assert.ok(Math.abs(s!.said!.at! - at) < 5_000);
  assert.equal(s!.inferred, true);
  assert.ok(Math.abs(s!.activeAt! - at) < 5_000);
  assert.deepEqual([t!.said, t!.inferred, t!.activeAt], [undefined, undefined, undefined]);
});

test("carries the machine's clock so ages are right here", async () => {
  const skew = -3_600_000;
  const code = `const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n"); const now = Date.now() + ${skew};
    say({ type: "hello", version: 1, hostname: "far", now });
    say({ type: "sessions", now, skipped: [], sessions: [{ id: "s", updatedAt: now - 60000, question: { kind: "consent", openedAt: now - 5000, parts: [] } }] }); ${STAY}`;
  const m = start([{ name: "a", command: fake(code) }]);
  const [s] = (await online(m, "a")).sessions;
  assert.ok(Math.abs(Date.now() - s!.updatedAt - 60_000) < 3000);
  assert.ok(Math.abs(Date.now() - s!.question!.openedAt! - 5000) < 3000);
});

for (const [name, code, reason] of [
  ["prints junk", `process.stdout.write("Welcome!\\n"); ${STAY}`, /not the protocol/],
  ["sends an endless line", `const b = "x".repeat(1 << 20); const go = () => { while (process.stdout.write(b)); process.stdout.once("drain", go); }; go();`, /too long/],
  ["cannot connect", `process.stderr.write("\\u001b[31mssh: host unreachable\\n"); process.exit(255);`, /^ssh: host unreachable$/],
  ["never says hello", STAY, /no answer/],
] as const) {
  test(`a machine that ${name} is offline and leaves the others alone`, async () => {
    const good = machineDirs();
    publishSession(good, "s");
    const m = start([{ name: "bad", command: fake(code) }, { name: "good", command: helperCommand(good) }], { connectMs: 2000 });
    await online(m, "good");
    const bad = await offline(m, "bad");
    assert.match(bad.reason!, reason);
    assert.ok(Math.abs(Date.now() - bad.since!) < 8000);
    assert.equal(state(m, "good")!.status, "online");
  });
}

test("a command that cannot start is an offline machine", async () => {
  const m = start([{ name: "a", command: ["/no/such/program"] }]);
  assert.match((await offline(m, "a")).reason!, /ENOENT/);
});

test("a silent machine is lost: its sessions stay, unreachable, and nothing is sent to them", async () => {
  const m = start([{ name: "a", command: fake(`${sends([session("s")])} ${STAY}`) }], { silenceMs: 300, retryMs: 60_000, maxRetryMs: 60_000 });
  await online(m, "a");
  let changes = 0;
  m.watch(() => { changes++; });
  const lost = await offline(m, "a");
  assert.ok(changes >= 1);
  const [s] = lost.sessions;
  assert.equal(s!.unreachable, true);
  assert.deepEqual(s!.capabilities, { sendMessage: false, answerQuestion: false, cancelSubagent: false, abortTurn: false });
  assert.equal((await m.send(s!, { kind: "abort_turn" })).status, "unavailable");
});

test("reconnects with a growing delay up to the limit, and recovers", async () => {
  const log = join(tempDir(), "starts");
  const code = `const fs = require("node:fs"); fs.appendFileSync(process.argv[1], Date.now() + "\\n");
    if (fs.readFileSync(process.argv[1], "utf8").split("\\n").length < 7) process.exit(1); ${sends([session("s")])} ${STAY}`;
  const m = start([{ name: "a", command: fake(code, log) }], { retryMs: 100, maxRetryMs: 400 });
  await online(m, "a");
  const at = readFileSync(log, "utf8").split("\n").filter(Boolean).map(Number);
  const gaps = at.slice(1).map((t, i) => t - at[i]!);
  [100, 200, 400, 400, 400].forEach((least, i) => assert.ok(gaps[i]! >= least - 5, `gap ${i}: ${gaps}`));
  assert.ok(gaps[4]! < 800, `capped: ${gaps}`);
});

test("another protocol version is incompatible and nothing of it is read", async () => {
  const code = `const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n"); say({ type: "hello", version: 2, hostname: "x", now: 1 }); say({ type: "sessions", sessions: [{ id: "s", updatedAt: 1 }] }); ${STAY}`;
  const m = start([{ name: "a", command: fake(code) }]);
  const got = await until(() => { const s = state(m, "a"); return s?.status === "incompatible" && s; }, 8000, "incompatible");
  assert.deepEqual(got.sessions, []);
  assert.match(got.reason!, /protocol 2 > 1; update gentle-shell-tui-cc here/);
});

test("incompatible version names which side is older and retries rarely", async () => {
  const log = join(tempDir(), "incompat-starts");
  const countCode = (ver: string) => `const fs = require("node:fs"); fs.appendFileSync(process.argv[1], Date.now() + "\\n");
    process.stdout.write(JSON.stringify({ type: "hello", version: ${ver}, hostname: "x", now: 1 }) + "\\n"); ${STAY}`;
  const m = start([
    { name: "older", command: fake(countCode("0"), log) },
    { name: "unknown", command: fake(`process.stdout.write(JSON.stringify({ type: "hello", version: "x", hostname: "x", now: 1 }) + "\\n"); ${STAY}`) },
  ], { maxRetryMs: 50, incompatibleRetryMs: 300 });
  const older = await until(() => { const s = state(m, "older"); return s?.status === "incompatible" && s; }, 8000, "older incompatible");
  const unknown = await until(() => { const s = state(m, "unknown"); return s?.status === "incompatible" && s; }, 8000, "unknown incompatible");
  assert.match(older.reason!, /protocol 0 < 1; update gentle-shell-tui-cc on older/);
  assert.match(unknown.reason!, /protocol x vs 1; update gentle-shell-tui-cc on unknown or here/);
  // Wait longer than maxRetryMs (50ms) but shorter than incompatibleRetryMs (300ms): still 1 start.
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(readFileSync(log, "utf8").split("\n").filter(Boolean).length, 1);
  // Wait past incompatibleRetryMs (300ms): retries once.
  await until(() => readFileSync(log, "utf8").split("\n").filter(Boolean).length >= 2, 2000, "incompatible retry");
});

test("an entry that is this very machine is dropped", async () => {
  const self = machineDirs();
  publishSession(self, "s");
  const m = start([{ name: "me", command: helperCommand(self) }], { hostname: hostname() });
  await until(() => m.read().length === 0, 8000, "dropped");
  assert.deepEqual(mergeMachines(EMPTY, hostname(), m.read()).machines.map((x) => x.name), [hostname()]);
});

test("the merge lists every machine, also without sessions", async () => {
  const m = start([{ name: "empty", command: helperCommand(machineDirs()) }, { name: "gone", command: ["/no/such/program"] }]);
  await online(m, "empty", 0);
  await offline(m, "gone");
  const merged = mergeMachines(EMPTY, "this-one", m.read());
  assert.deepEqual(merged.machines.map((x) => [x.name, x.local, x.status]), [["this-one", true, "online"], ["empty", false, "online"], ["gone", false, "offline"]]);
  assert.deepEqual(merged.sessions, []);
});

test("close ends every child and its children at once, also mid-connection, and settles what waits", async () => {
  const log = join(tempDir(), "pids");
  const stubborn = `const fs = require("node:fs"); process.on("SIGTERM", () => {});
    const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "inherit" });
    fs.appendFileSync(process.argv[1], process.pid + "\\n" + c.pid + "\\n"); ${STAY}`;
  const m = start([{ name: "connecting", command: fake(stubborn, log) }, { name: "online", command: fake(`${sends([session("s")])} process.stdin.resume(); ${stubborn}`.replace("const fs", "const gs").replaceAll("fs.", "gs."), log) }]);
  const s = (await online(m, "online")).sessions[0]!;
  const pids = await until(() => { try { const p = readFileSync(log, "utf8").split("\n").filter(Boolean).map(Number); return p.length === 4 && p; } catch { return false; } }, 8000, "pids");
  const pending = m.send(s, { kind: "abort_turn" });
  m.close();
  assert.deepEqual(await pending, { status: "timeout", retracted: false });
  await until(() => pids.every((pid) => !alive(pid)), 3000, "all gone");
  assert.equal((await m.send(s, { kind: "abort_turn" })).status, "unavailable");
});

test("the machine list: missing is empty, broken entries are warnings", () => {
  const dir = tempDir();
  const file = join(dir, "pi-command-center.json");
  assert.deepEqual(loadMachines(file), { machines: [], warnings: [] });
  for (const body of ["{", "[]", `{"machines":{}}`, "null", `{"machines":[],"x":"${"y".repeat(100_000)}"}`]) {
    writeFileSync(file, body);
    const got = loadMachines(file);
    assert.deepEqual([got.machines, got.warnings.length], [[], 1], body.slice(0, 40));
  }
  const good = { name: "laptop", command: ["ssh", "laptop", "node", "serve.ts"] };
  writeFileSync(file, JSON.stringify({ machines: [good, null, { name: "", command: ["x"] }, { name: "a", command: "ssh a" }, { name: "b", command: [] }, { name: "c", command: [1] }, good, { name: "d\u001b[1m", command: ["x"] }] }));
  const got = loadMachines(file);
  assert.deepEqual(got.machines, [good]);
  assert.equal(got.warnings.length, 7);
  assert.doesNotMatch(got.warnings.join(), /\u001b/);
  mkdirSync(join(dir, "sub", "pi-command-center.json"), { recursive: true });
  assert.equal(loadMachines(join(dir, "sub", "pi-command-center.json")).warnings.length, 1);
});

test("a flooding machine cannot keep this side busy", async () => {
  const code = `${HELLO} const line = JSON.stringify({ type: "sessions", now: Date.now(), sessions: [], skipped: [] }) + "\\n";
    const block = line.repeat(1000); const go = () => { while (process.stdout.write(block)); process.stdout.once("drain", go); }; go();`;
  const m = start([{ name: "a", command: fake(code) }]);
  await online(m, "a", 0);
  let changes = 0;
  m.watch(() => { changes++; });
  await new Promise((r) => setTimeout(r, 1000));
  assert.ok(changes > 0 && changes <= 25, `${changes} changes in one second`);
});

test("a name that is this machine's hostname is not another machine's", async () => {
  const m = start([{ name: "this-one", command: fake(`${sends([session("s")])} ${STAY}`) }]);
  assert.match((await offline(m, "this-one")).reason!, /hostname/);
});

test("a request over the line limit is not written", async () => {
  const m = start([{ name: "a", command: fake(`${sends([session("s")])} process.stdin.resume();`) }]);
  const s = (await online(m, "a")).sessions[0]!;
  const got = await m.send(s, { kind: "send_prompt", text: "x".repeat(70_000) }, { timeoutMs: 500 });
  assert.deepEqual(got, {
    status: "rejected",
    code: "too_large",
    message: "This message with its images or text is too large to send to a. Nothing was sent.",
  });
});

test("receivedRead preserves valid remote herdr paneId and pid while dropping invalid ones", () => {
  const now = Date.now();
  const got = receivedRead({
    sessions: [
      session("good", { updatedAt: now, herdr: { paneId: "w1:p4" }, pid: 4242 }),
      session("bad-pane", { updatedAt: now, herdr: { paneId: "--help" }, pid: 0 }),
      session("bad-pid-neg", { updatedAt: now, herdr: { paneId: "" }, pid: -5 }),
      session("bad-pid-float", { updatedAt: now, pid: 12.5 }),
      session("bad-pid-huge", { updatedAt: now, pid: 0x80000000 }),
      session("bad-pid-str", { updatedAt: now, pid: "42" }),
    ],
    skipped: [],
  }, "laptop", (at) => at);
  const byId = new Map(got.sessions.map((s) => [s.id, s]));
  assert.deepEqual(byId.get("good")!.herdr, { paneId: "w1:p4" });
  assert.equal(byId.get("good")!.pid, 4242);
  for (const id of ["bad-pane", "bad-pid-neg", "bad-pid-float", "bad-pid-huge", "bad-pid-str"]) {
    assert.equal(byId.get(id)!.herdr, null, id);
    assert.equal(byId.get(id)!.pid, null, id);
  }
});

// T33: the helper's system is optional, so either side may be the older install.
test("a helper that tells its system is heard, and one that tells none or an unknown one still works", async () => {
  const hello = (platform: string) => `const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n"); say({ type: "hello", version: 1, hostname: "elsewhere", now: Date.now()${platform} });`;
  const read = `say({ type: "sessions", now: Date.now(), sessions: [], skipped: [] }); ${STAY}`;
  const m = start([
    { name: "new", command: fake(`${hello(`, platform: "darwin", later: true`)} ${read}`) },
    { name: "old", command: fake(`${hello("")} ${read}`) },
    { name: "odd", command: fake(`${hello(`, platform: "\\u001b[31mbeos"`)} ${read}`) },
  ]);
  const [fresh, old, odd] = await Promise.all(["new", "old", "odd"].map((name) => online(m, name, 0)));
  assert.equal(fresh!.platform, "darwin");
  assert.ok(!("platform" in old!) && !("platform" in odd!));
});

test("the real helper tells this system", async () => {
  const m = start([{ name: "a", command: helperCommand(machineDirs()) }]);
  assert.equal((await online(m, "a", 0)).platform, process.platform);
});

test("remote folders drops altered, relative, overlong, or malformed paths and keeps good ones", async () => {
  const longPath = "/work/" + "a".repeat(5000);
  const code = `
    const readline = require("node:readline");
    const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
    say({ type: "hello", version: 1, hostname: "remote-a", platform: "linux", stages: true, images: true, startSession: true, now: Date.now() });
    say({ type: "sessions", now: Date.now(), sessions: [], skipped: [] });
    readline.createInterface({ input: process.stdin }).on("line", (line) => {
      const msg = JSON.parse(line);
      if (msg.request?.kind === "folders") {
        say({
          type: "outcome",
          id: msg.id,
          outcome: {
            status: "accepted",
            data: {
              repos: [
                null,
                { path: 123 },
                { path: "/work/a\\npp", name: "nl", label: "nl" },
                { path: "/work/\\x1b[31mevil", name: "esc", label: "esc" },
                { path: ${JSON.stringify(longPath)}, name: "long", label: "long" },
                { path: "relative/path", name: "rel", label: "rel" },
                { path: "/work/good", name: "good\\x1b[2J", label: "good\\nline" },
              ],
              incomplete: false,
              completions: [
                "/work/a\\npp/",
                "\\x1b[31m/tmp/a/",
                ${JSON.stringify(longPath)},
                42,
                "/work/good/",
              ],
              truncated: false,
            },
          },
        });
      }
    });
  `;
  const m = start([{ name: "laptop", command: fake(code) }]);
  await online(m, "laptop", 0);
  const res = await m.folders("laptop", "");
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.incomplete, true);
    assert.equal(res.truncated, true);
    assert.deepEqual(res.repos, [{ path: "/work/good", name: "good", label: "goodline" }]);
    assert.deepEqual(res.completions, ["/work/good/"]);
  }
});

test("remote folders with more than 64 repos or completions stays bounded and marks incomplete/truncated", async () => {
  const code = `
    const readline = require("node:readline");
    const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
    say({ type: "hello", version: 1, hostname: "remote-k", platform: "linux", stages: true, images: true, startSession: true, now: Date.now() });
    say({ type: "sessions", now: Date.now(), sessions: [], skipped: [] });
    readline.createInterface({ input: process.stdin }).on("line", (line) => {
      const msg = JSON.parse(line);
      if (msg.request?.kind === "folders") {
        const repos = Array.from({ length: 80 }, (_, i) => ({ path: "/r/" + i, name: "r" + i, label: "r" + i }));
        const completions = Array.from({ length: 80 }, (_, i) => "/c/" + i + "/");
        say({ type: "outcome", id: msg.id, outcome: { status: "accepted", data: { repos, incomplete: false, completions, truncated: false } } });
      }
    });
  `;
  const m = start([{ name: "laptop", command: fake(code) }]);
  await online(m, "laptop", 0);
  const res = await m.folders("laptop", "");
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.repos.length, 64);
    assert.equal(res.incomplete, true);
    assert.equal(res.completions.length, 64);
    assert.equal(res.truncated, true);
  }
});

test("remote startSession validates tabId and paneId and treats invalid ids as unknown", async () => {
  const code = `
    const readline = require("node:readline");
    const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
    say({ type: "hello", version: 1, hostname: "remote-h", platform: "linux", stages: true, images: true, startSession: true, now: Date.now() });
    say({ type: "sessions", now: Date.now(), sessions: [], skipped: [] });
    readline.createInterface({ input: process.stdin }).on("line", (line) => {
      const msg = JSON.parse(line);
      if (msg.request?.kind === "start_session") {
        say({
          type: "outcome",
          id: msg.id,
          outcome: {
            status: "accepted",
            data: { tabId: "\\x1b[31mevil", paneId: "-option" },
          },
        });
      }
    });
  `;
  const m = start([{ name: "laptop", command: fake(code) }]);
  await online(m, "laptop", 0);
  const res = await m.startSession("laptop", "/work/app", "hi");
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.unknown, true);
  }
});

test("isCleanFolderPath accepts exactly MAX_REMOTE_PATH and refuses longer", () => {
  const exact = "/" + "a".repeat(MAX_REMOTE_PATH - 1);
  const over = "/" + "a".repeat(MAX_REMOTE_PATH);
  assert.equal(exact.length, MAX_REMOTE_PATH);
  assert.equal(over.length, MAX_REMOTE_PATH + 1);
  assert.equal(isCleanFolderPath(exact, true), true);
  assert.equal(isCleanFolderPath(over, true), false);
});

test("remote folders marks incomplete when only a completion is bad", async () => {
  const code = `
    const readline = require("node:readline");
    const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
    say({ type: "hello", version: 1, hostname: "remote-m3e", platform: "linux", stages: true, images: true, startSession: true, now: Date.now() });
    say({ type: "sessions", now: Date.now(), sessions: [], skipped: [] });
    readline.createInterface({ input: process.stdin }).on("line", (line) => {
      const msg = JSON.parse(line);
      if (msg.request?.kind === "folders") {
        say({
          type: "outcome",
          id: msg.id,
          outcome: {
            status: "accepted",
            data: {
              repos: [{ path: "/work/good", name: "good", label: "good" }],
              incomplete: false,
              completions: ["/work/bad\\npath/", "/work/good/"],
              truncated: false,
            },
          },
        });
      }
    });
  `;
  const m = start([{ name: "laptop", command: fake(code) }]);
  await online(m, "laptop", 0);
  const res = await m.folders("laptop", "");
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.incomplete, true);
    assert.equal(res.truncated, true);
    assert.deepEqual(res.completions, ["/work/good/"]);
  }
});

test("remote startSession returns ok false unknown true for invalid tabId with no paneId", async () => {
  const code = `
    const readline = require("node:readline");
    const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
    say({ type: "hello", version: 1, hostname: "remote-m4a", platform: "linux", stages: true, images: true, startSession: true, now: Date.now() });
    say({ type: "sessions", now: Date.now(), sessions: [], skipped: [] });
    readline.createInterface({ input: process.stdin }).on("line", (line) => {
      const msg = JSON.parse(line);
      if (msg.request?.kind === "start_session") {
        say({
          type: "outcome",
          id: msg.id,
          outcome: {
            status: "accepted",
            data: { tabId: "-bad" },
          },
        });
      }
    });
  `;
  const m = start([{ name: "laptop", command: fake(code) }]);
  await online(m, "laptop", 0);
  const res = await m.startSession("laptop", "/work/app", "hi");
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.unknown, true);
  }
});

test("remote folders drops a relative completion and marks truncated and incomplete true", async () => {
  const code = `
    const readline = require("node:readline");
    const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
    say({ type: "hello", version: 1, hostname: "remote-n9b", platform: "linux", stages: true, images: true, startSession: true, now: Date.now() });
    say({ type: "sessions", now: Date.now(), sessions: [], skipped: [] });
    readline.createInterface({ input: process.stdin }).on("line", (line) => {
      const msg = JSON.parse(line);
      if (msg.request?.kind === "folders") {
        say({
          type: "outcome",
          id: msg.id,
          outcome: {
            status: "accepted",
            data: {
              repos: [{ path: "/work/good", name: "good", label: "good" }],
              incomplete: false,
              completions: ["relative/dir/", "/work/good/"],
              truncated: false,
            },
          },
        });
      }
    });
  `;
  const m = start([{ name: "laptop", command: fake(code) }]);
  await online(m, "laptop", 0);
  const res = await m.folders("laptop", "");
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.completions, ["/work/good/"]);
    assert.equal(res.truncated, true);
    assert.equal(res.incomplete, true);
  }
});
