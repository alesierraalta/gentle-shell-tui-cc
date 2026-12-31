import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { createHerdr, findHerdrSocket } from "../../src/herdr/index.ts";

/** A `herdr` and the agent programs on a PATH of their own, and a server on its socket. */
async function lab(t: { after(fn: () => void): void }, options: { reply?: (request: any) => object | null; pids?: number[]; machines?: object[]; close?: string; processInfo?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pcc-herdr-"));
  const log = join(dir, "calls");
  writeFileSync(join(dir, "herdr"), `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const at = args[0] === "--machine" ? 2 : 0;
const what = args[at] + " " + args[at + 1];
if (what === "machine list") console.log(${JSON.stringify(JSON.stringify(options.machines ?? []))});
else if (what === "pane close" && ${options.close !== undefined}) { ${options.close ?? ""} }
else if (what === "pane process-info" && ${options.processInfo !== undefined}) { ${options.processInfo ?? ""} }
else if (what === "pane process-info") console.log(JSON.stringify({ result: { process_info: { shell_pid: 1, foreground_processes: ${JSON.stringify((options.pids ?? []).map((pid) => ({ pid })))} } } }));
else console.log(JSON.stringify({ result: {} }));
`);
  for (const name of ["herdr", "pi", "gentle-shell"]) {
    if (name !== "herdr") writeFileSync(join(dir, name), "#!/bin/sh\n");
    chmodSync(join(dir, name), 0o755);
  }
  const requests: any[] = [];
  const socket = join(dir, "s.sock");
  const server = createServer((c) => c.on("data", (data) => {
    const request = JSON.parse(String(data));
    requests.push(request);
    const reply = options.reply ? options.reply(request) : { result: { layout: { tab_id: "w1:t2" } } };
    if (reply) c.end(`${JSON.stringify({ id: request.id, ...reply })}\n`);
  }).on("error", () => {}));
  await new Promise<void>((done) => server.listen(socket, done));
  t.after(() => { server.close(); });
  const env = { PATH: dir, HERDR_ENV: "1", HERDR_SOCKET_PATH: socket, HERDR_WORKSPACE_ID: "w1" };
  const calls = () => { try { return readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]); } catch { return []; } };
  return { dir, env, requests, calls };
}

const HOSTILE = "a; touch x $(id)\n'q' \"d\" --help";

test("outside Herdr there is none", () => {
  assert.equal(createHerdr({ PATH: "/bin" }), null);
});

test("starts in a tab behind, with the text as one argument and no shell", async (t) => {
  const { dir, env, requests } = await lab(t);
  assert.deepEqual(await createHerdr(env)!.start(dir, HOSTILE), { ok: true, tabId: "w1:t2" });
  assert.equal(requests.length, 1);
  const { method, params } = requests[0];
  assert.equal(method, "layout.apply");
  assert.equal(params.focus, false);
  assert.equal(params.workspace_id, "w1");
  assert.equal(params.root.cwd, dir);
  assert.deepEqual(params.root.command, [join(dir, "pi"), "--", HOSTILE]);
});

test("under gentle-shell it starts gentle-shell, and a leading @ is not read as a file", async (t) => {
  const { dir, env, requests } = await lab(t);
  await createHerdr({ ...env, GENTLE_SHELL_USER_PI_HOME: "/h" })!.start(dir, "@/etc/passwd");
  assert.deepEqual(requests[0].params.root.command, [join(dir, "gentle-shell"), "--", "--", " @/etc/passwd"]);
});

test("without a message it starts with the program alone", async (t) => {
  const { dir, env, requests } = await lab(t);
  await createHerdr(env)!.start(dir, null);
  await createHerdr({ ...env, GENTLE_SHELL_USER_PI_HOME: "/h" })!.start(dir, null);
  assert.deepEqual(requests[0].params.root.command, [join(dir, "pi")]);
  assert.deepEqual(requests[1].params.root.command, [join(dir, "gentle-shell")]);
});

test("a new session's text that begins with @ stays a message after --", async (t) => {
  const { dir, env, requests } = await lab(t);
  await createHerdr(env)!.start(dir, "@notes");
  assert.deepEqual(requests[0].params.root.command.slice(-2), ["--", " @notes"]);
});

test("a folder that is gone starts nothing: Herdr would use the home folder instead", async (t) => {
  const { dir, env, requests } = await lab(t);
  const started = await createHerdr(env)!.start(join(dir, "gone"), "hi");
  assert.equal(started.ok, false);
  assert.equal(requests.length, 0);
});

test("a refused start says why; a silent server says it is not known", async (t) => {
  const refused = await lab(t, { reply: () => ({ error: { code: "layout_apply_failed", message: "Unable to spawn" } }) });
  assert.deepEqual(await createHerdr(refused.env)!.start(refused.dir, "hi"), { ok: false, unknown: false, why: "Unable to spawn" });
  const silent = await lab(t, { reply: () => null });
  const started = await createHerdr(silent.env, [], 100)!.start(silent.dir, "hi");
  assert.equal(started.ok === false && started.unknown, true);
});

test("focuses a pane only when it runs that session's process", async (t) => {
  const { env, calls } = await lab(t, { pids: [77] });
  const herdr = createHerdr(env)!;
  assert.equal(await herdr.focus({ paneId: "w1:p2", pid: 78, machine: null }), "not-that-session");
  assert.equal(await herdr.focus({ paneId: "w1:p2", pid: null, machine: null }), "not-that-session");
  assert.equal(calls().some((c) => c.join(" ").includes("focus")), false);
  assert.equal(await herdr.focus({ paneId: "w1:p2", pid: 77, machine: null }), "focused");
  assert.deepEqual(calls().slice(-2), [["agent", "get", "w1:p2"], ["agent", "focus", "w1:p2"]]);
});

test("matches a machine by its configured hosts when command is a wrapper script", async (t) => {
  const { env, calls } = await lab(t, {
    pids: [77],
    machines: [{ label: "box-label", ssh_target: "box.example", enabled: true }],
  });
  const herdr = createHerdr(env, [
    { name: "box", command: ["/usr/local/bin/ssh-wrap", "alias"], hosts: ["box.example"] },
  ])!;
  assert.equal(await herdr.focus({ paneId: "w1:p2", pid: 77, machine: "box" }), "focused");
  assert.deepEqual(calls()[0], ["machine", "list", "--json"]);
  assert.deepEqual(calls()[1], ["--machine", "box-label", "pane", "process-info", "--pane", "w1:p2"]);
});

test("a pane id that could be read as an option is never passed on", async (t) => {
  const { env, calls } = await lab(t, { pids: [77] });
  assert.equal(await createHerdr(env)!.focus({ paneId: "--help", pid: 77, machine: null }), "unavailable");
  assert.deepEqual(calls(), []);
});

test("another machine is reached only through a saved Herdr machine of its name or host", async (t) => {
  const { env, calls } = await lab(t, { pids: [77], machines: [{ label: "box", target: "me@host" }] });
  const herdr = createHerdr(env, [{ name: "laptop", command: ["ssh", "me@host", "serve"] }, { name: "other", command: ["ssh", "x@y"] }])!;
  assert.equal(await herdr.focus({ paneId: "w1:p2", pid: 77, machine: "other" }), "no-machine");
  assert.equal(await herdr.focus({ paneId: "w1:p2", pid: 77, machine: "laptop" }), "focused");
  assert.deepEqual(calls().at(-1), ["--machine", "box", "agent", "focus", "w1:p2"]);
});

/** As herdr 0.9.5 prints them: success on stdout with exit 0, a refusal on stderr with exit 1. */
const CLOSED = `console.log(JSON.stringify({ id: "cli:pane:close", result: { type: "ok" } }));`;
const closes = (calls: string[][]) => calls.filter((c) => c.includes("close"));
const target = { paneId: "w1:p2", pid: 77, machine: null };

test("closes a pane after its process is seen there", async (t) => {
  const { env, calls } = await lab(t, { pids: [77], close: CLOSED });
  assert.equal(await createHerdr(env)!.close(target), "closed");
  assert.deepEqual(calls(), [["pane", "process-info", "--pane", "w1:p2"], ["pane", "close", "w1:p2"]]);
});

test("a pane that doesn't hold the published process is left alone", async (t) => {
  const { env, calls } = await lab(t, { pids: [77], close: CLOSED });
  assert.equal(await createHerdr(env)!.close({ ...target, pid: 78 }), "not-that-session");
  assert.deepEqual(closes(calls()), []);
});

test("a session with no known process is never closed", async (t) => {
  const { env, calls } = await lab(t, { pids: [77], close: CLOSED });
  assert.equal(await createHerdr(env)!.close({ ...target, pid: null }), "not-that-session");
  assert.deepEqual(closes(calls()), []);
});

test("a session on another machine is closed there, and only through a saved Herdr machine", async (t) => {
  const { env, calls } = await lab(t, { pids: [77], machines: [{ label: "box", target: "me@host" }], close: CLOSED });
  const herdr = createHerdr(env, [{ name: "laptop", command: ["ssh", "me@host", "serve"] }])!;
  assert.equal(await herdr.close({ ...target, machine: "other" }), "no-machine");
  assert.deepEqual(closes(calls()), []);
  assert.equal(await herdr.close({ ...target, machine: "laptop" }), "closed");
  assert.deepEqual(closes(calls()), [["--machine", "box", "pane", "close", "w1:p2"]]);
});

test("a close that was not done says so: Herdr refused it, or never saw the pane", async (t) => {
  const refused = await lab(t, { pids: [77], close: `console.error(JSON.stringify({ error: { code: "pane_not_found", message: "pane w1:p2 not found" }, id: "cli:pane:close" })); process.exit(1);` });
  assert.equal(await createHerdr(refused.env)!.close(target), "unavailable");
  assert.equal(closes(refused.calls()).length, 1);
  const unread = await lab(t, { pids: [77], close: CLOSED, processInfo: "process.exit(1);" });
  assert.equal(await createHerdr(unread.env)!.close(target), "unavailable");
  assert.equal(await createHerdr(unread.env)!.close({ ...target, paneId: "--help" }), "unavailable");
  assert.deepEqual(closes(unread.calls()), []);
});

test("a close that was issued and never answered may have happened, and is not tried again", async (t) => {
  // herdr 0.9.5 when the server drops the request, and a server that never replies.
  for (const close of [`console.error("Error: Custom { kind: Other, error: EmptyResponse }"); process.exit(1);`, "setTimeout(() => {}, 30_000);"]) {
    const { env, calls } = await lab(t, { pids: [77], close });
    assert.equal(await createHerdr(env, [], 1_000)!.close(target), "may-have-closed");
    assert.equal(closes(calls()).length, 1);
  }
});

/** A saved session file as Pi names it, in its own folder. */
function saved(dir: string, id: string) {
  const file = join(dir, `2026-12-28T09-00-00-000Z_${id}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id })}\n`);
  return file;
}

test("resumes a saved session from its file, in a tab behind, with no message", async (t) => {
  const { dir, env, requests } = await lab(t);
  const file = saved(dir, "web");
  assert.deepEqual(await createHerdr(env)!.resume(dir, file, []), { ok: true, tabId: "w1:t2" });
  assert.equal(requests.length, 1);
  const { method, params } = requests[0];
  assert.equal(method, "layout.apply");
  assert.equal(params.focus, false);
  assert.equal(params.root.cwd, dir);
  assert.deepEqual(params.root.command, [join(dir, "pi"), "--session", file]);
  await createHerdr({ ...env, GENTLE_SHELL_USER_PI_HOME: "/h" })!.resume(dir, file, []);
  assert.deepEqual(requests[1].params.root.command, [join(dir, "gentle-shell"), "--session", file]);
});

test("a session that is live is never resumed: two processes on one file corrupt it", async (t) => {
  const { dir, env, requests } = await lab(t);
  const file = saved(dir, "web_2");
  const started = await createHerdr(env)!.resume(dir, file, [{ id: "api" }, { id: "web_2" }]);
  assert.deepEqual(started, { ok: false, unknown: false, why: "That session is already running" });
  assert.equal(requests.length, 0);
});

test("only a regular file of the user's own is resumed, never a link", async (t) => {
  const { dir, env, requests } = await lab(t);
  const real = saved(dir, "web");
  const link = join(dir, "2026-12-28T09-00-00-000Z_linked.jsonl");
  symlinkSync(real, link);
  const folder = join(dir, "2026-12-28T09-00-00-000Z_folder.jsonl");
  mkdirSync(folder);
  const herdr = createHerdr(env)!;
  // /etc/passwd stands for another user's file; a relative path would be checked here and read from `cwd`.
  for (const file of [link, folder, join(dir, "missing.jsonl"), "/etc/passwd", relative(process.cwd(), real)]) {
    assert.deepEqual(await herdr.resume(dir, file, []), { ok: false, unknown: false, why: "That session's file can't be used" }, file);
  }
  assert.equal(requests.length, 0);
});

test("a saved session whose folder is gone is not resumed", async (t) => {
  const { dir, env, requests } = await lab(t);
  assert.deepEqual(await createHerdr(env)!.resume(join(dir, "gone"), saved(dir, "web"), []), { ok: false, unknown: false, why: "That folder is gone" });
  assert.equal(requests.length, 0);
});

test("tells the session's own pane from a shell it was started in", async (t) => {
  const info = (shell: number) => `console.log(JSON.stringify({ result: { process_info: { shell_pid: ${shell}, foreground_processes: [{ pid: 77 }] } } }));`;
  const own = await lab(t, { processInfo: info(77) });
  assert.equal(await createHerdr(own.env)!.inspect(target), "session");
  const inShell = await lab(t, { processInfo: info(5) });
  assert.equal(await createHerdr(inShell.env)!.inspect(target), "shell");
  assert.equal(await createHerdr(inShell.env)!.inspect({ ...target, pid: 9 }), "not-that-session");
  // gentle-shell runs Pi as a child, in one job with it: no shell waits behind them.
  const launched = await lab(t, { processInfo: `console.log(JSON.stringify({ result: { process_info: { shell_pid: 5, foreground_processes: [{ pid: 5 }, { pid: 77 }] } } }));` });
  assert.equal(await createHerdr(launched.env)!.inspect(target), "session");
});

test("a pane is gone only when Herdr says it has none", async (t) => {
  const fails = (code: string) => `console.error(JSON.stringify({ error: { code: "${code}", message: "no" } })); process.exit(1);`;
  const gone = await lab(t, { processInfo: fails("pane_not_found") });
  assert.equal(await createHerdr(gone.env)!.pane("w1:p2"), "gone");
  const unwell = await lab(t, { processInfo: fails("internal") });
  assert.equal(await createHerdr(unwell.env)!.pane("w1:p2"), "unknown");
  const there = await lab(t, { pids: [77] });
  assert.equal(await createHerdr(there.env)!.pane("w1:p2"), "there");
});

test("confirm rejects non-numeric pid instead of matching undefined", async (t) => {
  const missing = await lab(t, { processInfo: `console.log(JSON.stringify({ result: { process_info: { shell_pid: 5, foreground_processes: [{}] } } }));` });
  assert.equal(await createHerdr(missing.env)!.inspect({ ...target, pid: undefined as unknown as number | null }), "not-that-session");
});

test("findHerdrSocket discovers default socket, reports none, ignores dead/client sockets, and refuses multiple", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "pcc-herdr-find-"));
  const configDir = join(home, ".config", "herdr");
  mkdirSync(join(configDir, "sessions"), { recursive: true });

  const none = await findHerdrSocket({ HOME: home });
  assert.equal(none.ok, false);
  assert.match(none.ok ? "" : none.reason, /No Herdr server/);

  const defaultSock = join(configDir, "herdr.sock");
  const s1 = createServer().on("error", () => {});
  await new Promise<void>((done) => s1.listen(defaultSock, done));
  t.after(() => s1.close());

  // herdr-client.sock is never a candidate even when live.
  const clientSock = join(configDir, "herdr-client.sock");
  const sClient = createServer().on("error", () => {});
  await new Promise<void>((done) => sClient.listen(clientSock, done));
  t.after(() => sClient.close());

  const one = await findHerdrSocket({ HOME: home });
  assert.deepEqual(one, { ok: true, socket: defaultSock, fromEnv: false });

  const envOverride = await findHerdrSocket({ HOME: home, HERDR_ENV: "1", HERDR_SOCKET_PATH: "/custom.sock" });
  assert.deepEqual(envOverride, { ok: true, socket: "/custom.sock", fromEnv: true });

  const extraSock = join(configDir, "sessions", "work.sock");
  const s2 = createServer().on("error", () => {});
  await new Promise<void>((done) => s2.listen(extraSock, done));
  t.after(() => s2.close());

  const many = await findHerdrSocket({ HOME: home });
  assert.equal(many.ok, false);
  assert.match(many.ok ? "" : many.reason, /Multiple Herdr servers/);
});
