// An `ssh` a session runs in a shell tool, parsed as GPUI's `ssh_destinations` (T20). Of the command only the
// destination is kept.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createTranscriptReader, readAllSessions } from "../../src/protocol/index.ts";
import { receivedRead } from "../../src/protocol/received.ts";
import { hubDirOf, publishTower, tempDir, towerSnapshot } from "./fixtures.ts";

const AT = "2026-12-28T10:00:00.000Z";
const SECRET = "PRIVATE-ARGUMENT";
const MACHINES = { machines: [{ name: "laptop", command: ["x"], hosts: ["laptop.example.net", "me@198.51.100.2"] }, { name: "server-b", command: ["x"] }] };

delete process.env.GENTLE_PI_AGENT_HOME;

function ran(commands: string[], config: unknown = MACHINES, home?: string) {
  const agentDir = tempDir();
  const hubDir = hubDirOf(tempDir());
  writeFileSync(join(home ?? agentDir, "pi-command-center.json"), JSON.stringify(config));
  publishTower(hubDir, towerSnapshot({ chat: [] }, "web"));
  const dir = join(agentDir, "sessions", "--work-app--");
  mkdirSync(dir, { recursive: true });
  const lines = commands.map((command, i) => JSON.stringify({
    type: "message", id: `e${i}`, parentId: null, timestamp: AT,
    message: { role: "assistant", content: [{ type: "toolCall", id: `c${i}`, name: "bash", arguments: { command } }] },
  }));
  writeFileSync(join(dir, `2026-12-28T09-00-00-000Z_web.jsonl`), `${lines.join("\n")}\n`);
  const sessions = createTranscriptReader({ agentDir, sessionDir: null })(readAllSessions({ agentDir: null, hubDir }).sessions);
  return { sessions, told: sessions.flatMap((s) => s.messages.flatMap((m) => ("ssh" in m ? [m.text] : []))) };
}
const told = (command: string, config?: unknown) => ran([command], config).told;

test("an ssh yields its destination and nothing else of the command", () => {
  const { sessions } = ran([`ssh -i ~/.keys/${SECRET} -p 2222 me@laptop 'cat ${SECRET}'`]);
  assert.deepEqual(sessions[0]!.messages, [{ from: { sessionId: "web", label: null }, to: { sessionId: null, label: "laptop", host: "laptop" }, text: "ssh me@laptop", at: Date.parse(AT), ssh: true }]);
  assert.doesNotMatch(JSON.stringify(sessions), new RegExp(SECRET));
});

test("it is told as GPUI tells it: a plain ssh that begins a command and says where it goes", () => {
  for (const command of ["ssh server-b", "tailscale ssh server-b", "cd /x && ssh -tt server-b true", "true | ssh -- server-b", "ssh -oConnectTimeout=5 server-b", "ssh \\\n server-b"]) {
    assert.deepEqual(told(command), ["ssh server-b"], command);
  }
  for (const command of [
    "echo ssh server-b", "git push # ssh server-b", "ssh $HOST", "ssh \"$(cat f)\"", "ssh -V server-b", "ssh -G server-b", "ssh -o HostName=other server-b",
    "ssh me:password@server-b", "ssh elsewhere", "ssh localhost", "cat <<EOF\nssh server-b\nEOF", "ssh 'server-b", "/usr/bin/sshd server-b", "ssh server-b.example",
  ]) assert.deepEqual(told(command), [], command);
});

test("a machine is named by its name or by one of its hosts, and each is told once", () => {
  assert.deepEqual(told("ssh LAPTOP.example.net ls"), ["ssh LAPTOP.example.net"]);
  assert.deepEqual(told("ssh me@198.51.100.2"), ["ssh me@198.51.100.2"]);
  assert.deepEqual(ran(["ssh laptop a", "ssh laptop b", "ssh server-b"]).told, ["ssh laptop", "ssh server-b"]);
});

test("a `via` command reads its first argument as the destination, and only when the file names it", () => {
  const command = `bash "$HOME/tools/fleet.sh" laptop '${SECRET}'`;
  assert.deepEqual(told(command), []);
  const config = { ...MACHINES, via: ["fleet.sh"] };
  assert.deepEqual(told(command, config), ["ssh laptop"]);
  assert.deepEqual(told("./fleet.sh server-b ls", config), ["ssh server-b"]);
  assert.deepEqual(told("cat fleet.sh laptop", config), []);
  assert.doesNotMatch(JSON.stringify(ran([command], config).sessions), new RegExp(SECRET));
});

test("an ssh crosses the wire of another machine as one", () => {
  const { sessions } = ran(["ssh server-b"]);
  const read = receivedRead({ sessions: JSON.parse(JSON.stringify(sessions)), skipped: [] }, "laptop", (at) => at);
  assert.equal("ssh" in read.sessions[0]!.messages.at(-1)!, true);
});

test("the machines are read from where the extension reads them", (t) => {
  const home = tempDir();
  process.env.GENTLE_PI_AGENT_HOME = home;
  t.after(() => { delete process.env.GENTLE_PI_AGENT_HOME; });
  assert.deepEqual(ran(["ssh server-b"], MACHINES, home).told, ["ssh server-b"]);
});
