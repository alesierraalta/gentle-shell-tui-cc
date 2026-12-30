import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { transcriptDir } from "../../src/protocol/wire.ts";
import { hubDirOf, publish, snapshot, tempDir } from "../protocol/fixtures.ts";

export const SERVE = fileURLToPath(new URL("../../src/remote/serve.ts", import.meta.url));

/** One fixture machine: its own agent dir and tower hub. */
export function machineDirs() {
  const agentDir = tempDir("pcc-remote-");
  const hubDir = hubDirOf(agentDir);
  const env = { GENTLE_PI_AGENT_HOME: agentDir, PI_CODING_AGENT_DIR: agentDir, GENTLE_TOWER_HOME: hubDir, PI_CODING_AGENT_SESSION_DIR: "", TMPDIR: tempDir("pcc-remote-tmp-") };
  return { agentDir, hubDir, env };
}

export type Dirs = ReturnType<typeof machineDirs>;

/** The command of a machine whose helper reads `dirs`. */
export const helperCommand = (dirs: Dirs, serve = SERVE) => ["env", ...Object.entries(dirs.env).map(([k, v]) => `${k}=${v}`), process.execPath, serve];

/** A helper that is a few lines of JavaScript, for slow or hostile behaviour. */
export const fake = (code: string, ...args: string[]) => [process.execPath, "-e", code, ...args];

export const HELLO = `const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n"); say({ type: "hello", version: 1, hostname: "elsewhere", now: Date.now() });`;

export function publishSession(dirs: Dirs, id: string, overrides = {}): void {
  publish(dirs.agentDir, snapshot(overrides, id));
}

export function transcript(dirs: Dirs, id: string, messages: Array<{ from: string; text: string }>): void {
  const dir = transcriptDir(dirs.agentDir, "/work/app");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lines = messages.map((m, i) => JSON.stringify({
    type: "custom_message", customType: "gentle-agents.orchestrator-message", id: `e${i}-${id}`, timestamp: new Date().toISOString(),
    details: { gentleAgents: { direction: "incoming", correlationId: `c${i}-${id}`, senderSessionId: m.from, senderLabel: "peer", recipientSessionId: id, recipientLabel: "me", message: m.text } },
  }));
  writeFileSync(join(dir, `2026-01-01T00-00-00-000Z_${id}.jsonl`), `${lines.join("\n")}\n`, { mode: 0o600 });
}

export async function until<T>(probe: () => T | undefined | false, ms = 8000, what = "condition"): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const got = probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

export interface Raw { child: ChildProcess; lines: any[]; stdout: () => string; exited: () => boolean; say(value: unknown): void }

/** The helper run by hand, without the client. */
export function rawHelper(dirs: Dirs, serve = SERVE): Raw {
  const child = spawn(process.execPath, [serve], { env: { ...process.env, ...dirs.env }, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let exited = false;
  const lines: any[] = [];
  let read = 0;
  child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    out += chunk;
    for (let end = out.indexOf("\n", read); end !== -1; end = out.indexOf("\n", read)) {
      lines.push(JSON.parse(out.slice(read, end)));
      read = end + 1;
    }
  });
  child.on("exit", () => { exited = true; });
  child.stdin!.on("error", () => {});
  return { child, lines, stdout: () => out, exited: () => exited, say: (value) => child.stdin!.write(`${typeof value === "string" ? value : JSON.stringify(value)}\n`) };
}
