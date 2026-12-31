// What the Command Center asks of Herdr: start or resume a session in a tab behind, bring one to the front, and close one.
import { execFile } from "node:child_process";
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { withPrivateFile } from "../protocol/safe-file.ts";
import { isSessionFile } from "../protocol/transcripts.ts";
import type { MachineConfig } from "../remote/config.ts";
import { sanitizeText } from "../shared/sanitize.ts";

export type Started = { ok: true; tabId: string; paneId?: string } | { ok: false; unknown: boolean; why: string };
export type Focused = "focused" | "not-that-session" | "no-machine" | "unavailable";
/** "may-have-closed": the close was issued and its answer never came. */
export type Closed = "closed" | "not-that-session" | "no-machine" | "unavailable" | "may-have-closed";
/** A session's pane, as it published it, on the machine of that name; null for this one. */
export interface Target { paneId: string; pid: number | null; machine: string | null }
/** "session": the pane runs the session and closes with it; "shell": a shell waits behind it, and closes too. */
export type Inspected = "session" | "shell" | Exclude<Focused, "focused">;
export interface Herdr {
  start(cwd: string, text: string | null, extraEnv?: Record<string, string>): Promise<Started>;
  /** Starts a saved session again from its file, only if none of the `live` sessions is it; sends no message. */
  resume(cwd: string, file: string, live: readonly { id: string }[]): Promise<Started>;
  /** A tab this started. */
  show(tabId: string): Promise<boolean>;
  focus(target: Target): Promise<Focused>;
  close(target: Target): Promise<Closed>;
  inspect(target: Target): Promise<Inspected>;
  /** Whether a pane of this machine is still there; "gone" only when Herdr says so. */
  pane(paneId: string): Promise<"there" | "gone" | "unknown">;
  /** Folders of this machine's Herdr workspaces, read asynchronously from `herdr api snapshot`. */
  workspaceFolders?(): Promise<string[]>;
}

/**
 * Picks one folder per workspace from `herdr api snapshot`: the focused pane's cwd when present,
 * otherwise the first pane in snapshot order with a non-empty cwd.
 */
export function parseWorkspaceFolders(reply: unknown): string[] {
  const panes = (reply as { result?: { snapshot?: { panes?: unknown } } } | null)?.result?.snapshot?.panes;
  if (!Array.isArray(panes)) return [];
  const chosen = new Map<string, { cwd: string; focused: boolean }>();
  for (const pane of panes) {
    if (!pane || typeof pane !== "object") continue;
    const p = pane as { workspace_id?: unknown; cwd?: unknown; focused?: unknown };
    const ws = typeof p.workspace_id === "string" && p.workspace_id ? p.workspace_id : null;
    const cwd = typeof p.cwd === "string" && p.cwd ? p.cwd : null;
    if (!ws || !cwd) continue;
    const focused = p.focused === true;
    const existing = chosen.get(ws);
    if (!existing || (focused && !existing.focused)) {
      chosen.set(ws, { cwd, focused });
    }
  }
  return [...chosen.values()].map((v) => v.cwd);
}

/** An id of Herdr's: never anything its command line could take for an option. */
export const isPaneId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/.test(id);

const MAX_REPLY = 1024 * 1024;
const onPath = (name: string, path: string): string | undefined =>
  path.split(delimiter).filter(Boolean).map((dir) => join(dir, name)).find((file) => {
    try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; }
  });

export type HerdrSocketResult =
  | { ok: true; socket: string; fromEnv: boolean }
  | { ok: false; reason: string };

function isSocketFile(path: string): boolean {
  try { return statSync(path).isSocket(); } catch { return false; }
}

/** Probes a Unix socket with a short timeout; stale sockets from dead servers return false. */
function isLiveSocket(path: string, timeoutMs = 250): Promise<boolean> {
  if (!isSocketFile(path)) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    const socket = connect(path);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/**
 * Finds the running Herdr API socket without relying on HERDR_ENV/HERDR_SOCKET_PATH.
 * Probes each candidate so dead server sockets are ignored; never considers herdr-client.sock;
 * refuses to guess when multiple live sockets are present.
 */
export async function findHerdrSocket(env: NodeJS.ProcessEnv = process.env): Promise<HerdrSocketResult> {
  if (env.HERDR_ENV === "1" && env.HERDR_SOCKET_PATH) {
    return { ok: true, socket: env.HERDR_SOCKET_PATH, fromEnv: true };
  }
  const configDir = env.HERDR_CONFIG_PATH
    ? dirname(env.HERDR_CONFIG_PATH)
    : join(env.HOME || homedir(), ".config", "herdr");
  const candidates = new Set<string>();
  const defaultSock = join(configDir, "herdr.sock");
  if (isSocketFile(defaultSock)) candidates.add(defaultSock);

  const sessionsDir = join(configDir, "sessions");
  try {
    for (const entry of readdirSync(sessionsDir, { withFileTypes: true })) {
      if (entry.name === "herdr-client.sock") continue;
      const full = join(sessionsDir, entry.name);
      if (entry.name.endsWith(".sock") && isSocketFile(full)) {
        candidates.add(full);
      } else if (entry.isDirectory()) {
        const nested = join(full, "herdr.sock");
        if (isSocketFile(nested)) candidates.add(nested);
      }
    }
  } catch {
    // sessions directory absent or unreadable
  }

  const found: string[] = [];
  for (const candidate of candidates) {
    if (basename(candidate) === "herdr-client.sock") continue;
    if (await isLiveSocket(candidate)) found.push(candidate);
  }

  if (found.length === 0) return { ok: false, reason: "No Herdr server is running on this machine" };
  if (found.length > 1) return { ok: false, reason: "Multiple Herdr servers are running on this machine" };
  return { ok: true, socket: found[0]!, fromEnv: false };
}

/** Null outside Herdr, where nothing can be started or brought to the front. */
export function createHerdr(env: NodeJS.ProcessEnv, machines: MachineConfig[] = [], timeoutMs = 10_000): Herdr | null {
  const socket = env.HERDR_SOCKET_PATH;
  if (env.HERDR_ENV !== "1" || !socket) return null;
  return createHerdrForSocket(socket, env, machines, timeoutMs);
}

/** Connects to an already-resolved Herdr socket path. */
export function createHerdrForSocket(
  socket: string,
  env: NodeJS.ProcessEnv,
  machines: MachineConfig[] = [],
  timeoutMs = 10_000,
  options: { preferGentleShell?: boolean } = {},
): Herdr {

  const exec = (args: string[]) => new Promise<{ failed: boolean; stdout: string; stderr: string }>((resolve) => {
    execFile(env.HERDR_BIN_PATH || "herdr", args, { env, timeout: timeoutMs, maxBuffer: MAX_REPLY }, (error, stdout, stderr) => resolve({ failed: error !== null, stdout, stderr }));
  });
  const json = (text: string): any => { try { return JSON.parse(text); } catch { return null; } };

  /** The JSON a command prints, or null when it failed. */
  const run = async (args: string[]) => {
    const { failed, stdout } = await exec(args);
    const reply = failed ? null : json(stdout);
    return reply?.error ? null : reply;
  };

  /** One request over the socket: the command line has no way to run a program with its arguments. */
  const request = (method: string, params: Record<string, unknown>) => new Promise<{ reply?: any; sent: boolean }>((resolve) => {
    let sent = false;
    let read = "";
    const connection = connect(socket);
    const done = (reply?: unknown) => { clearTimeout(timer); connection.destroy(); resolve({ reply, sent }); };
    const timer = setTimeout(done, timeoutMs);
    connection.setEncoding("utf8");
    connection.on("connect", () => { sent = true; connection.write(`${JSON.stringify({ id: "pi-command-center", method, params })}\n`); });
    connection.on("data", (data: string) => {
      read += data;
      const end = read.indexOf("\n");
      if (end < 0) { if (read.length > MAX_REPLY) done(); return; }
      try { done(JSON.parse(read.slice(0, end))); } catch { done(); }
    });
    connection.on("error", () => done());
    connection.on("close", () => done());
  });

  /** Where a session's pane is, once its process has been seen in it; otherwise why not. */
  const confirm = async ({ paneId, pid, machine }: Target): Promise<{ on: string[]; own: boolean } | Exclude<Focused, "focused">> => {
    if (!isPaneId(paneId)) return "unavailable";
    let on: string[] = [];
    if (machine !== null) {
      const configured = machines.find((m) => m.name === machine);
      const hosts = [...(configured?.command ?? []), ...(configured?.hosts ?? [])];
      const listed = await run(["machine", "list", "--json"]);
      const saved = (Array.isArray(listed) ? listed : []).find((entry) =>
        entry?.enabled !== false && isPaneId(entry?.label) && (entry.label === machine || hosts.includes(entry.target ?? entry.ssh_target)));
      if (!saved) return "no-machine";
      on = ["--machine", saved.label];
    }
    // A pane id names no server: it is this session's only if its process is there.
    const info = (await run([...on, "pane", "process-info", "--pane", paneId]))?.result?.process_info;
    if (!info) return "unavailable";
    const pids = [info.shell_pid, ...(Array.isArray(info.foreground_processes) ? info.foreground_processes.map((p: { pid?: unknown }) => p?.pid) : [])];
    if (typeof pid !== "number" || !pids.includes(pid)) return "not-that-session";
    // A shell the session was started in is not of its job; a launcher that runs it as a child is.
    return { on, own: pids.indexOf(info.shell_pid, 1) > 0 || pid === info.shell_pid };
  };

  const refused = (why: string): Started => ({ ok: false, unknown: false, why });

  /** Runs Pi with `args` in a tab behind; `shell` says it is gentle-shell that runs. */
  const launch = async (cwd: string, args: (shell: boolean) => string[], extraEnv?: Record<string, string>): Promise<Started> => {
    // Herdr would start it in the home folder instead.
    try { if (!statSync(cwd).isDirectory()) return refused("That folder is gone"); } catch { return refused("That folder is gone"); }
    let shell: boolean;
    let program: string | undefined;
    if (options.preferGentleShell) {
      const home = env.HOME || homedir();
      const searchPath = [
        env.PATH ?? "",
        join(home, ".local", "bin"),
        join(home, ".npm-global", "bin"),
        dirname(process.execPath),
      ].filter(Boolean).join(delimiter);
      const gs = onPath("gentle-shell", searchPath);
      if (gs) {
        shell = true;
        program = gs;
      } else {
        const pi = onPath("pi", searchPath);
        if (!pi) return refused("Neither gentle-shell nor pi was found");
        shell = false;
        program = pi;
      }
    } else {
      // gentle-shell sets this in every Pi it starts.
      shell = env.GENTLE_SHELL_USER_PI_HOME !== undefined;
      const name = shell ? "gentle-shell" : "pi";
      program = onPath(name, env.PATH ?? "");
      if (!program) return refused(`${name} is not on the PATH`);
    }
    const launchEnv: Record<string, string> = options.preferGentleShell
      ? {
          PATH: [...new Set([
            ...(env.PATH ?? "").split(delimiter).filter(Boolean),
            join(env.HOME || homedir(), ".local", "bin"),
            join(env.HOME || homedir(), ".npm-global", "bin"),
            dirname(process.execPath),
          ])].join(delimiter),
          ...extraEnv,
          ...(!shell && env.PI_CODING_AGENT_DIR ? { PI_CODING_AGENT_DIR: env.PI_CODING_AGENT_DIR } : {}),
        }
      : {
          PATH: env.PATH ?? "",
          ...extraEnv,
          ...(!shell && env.PI_CODING_AGENT_DIR ? { PI_CODING_AGENT_DIR: env.PI_CODING_AGENT_DIR } : {}),
        };
    const { reply, sent } = await request("layout.apply", {
      workspace_id: env.HERDR_WORKSPACE_ID ?? null,
      tab_label: basename(cwd),
      focus: false,
      root: {
        type: "pane", cwd,
        command: [program, ...args(shell)],
        env: launchEnv,
      },
    });
    if (reply?.error) return refused(sanitizeText(String(reply.error.message ?? reply.error.code ?? "Herdr refused it"), 300));
    const tabId = reply?.result?.layout?.tab_id;
    // The tab holds one pane, the new session's.
    const paneId = reply?.result?.layout?.focused_pane_id;
    if (isPaneId(tabId)) return { ok: true, tabId, ...(isPaneId(paneId) ? { paneId } : {}) };
    return { ok: false, unknown: sent, why: sent ? "Herdr didn't answer" : "Herdr can't be reached" };
  };

  return {
    async start(cwd, text, extraEnv) {
      if (text === null) return launch(cwd, () => [], extraEnv);
      // Pi reads a leading @ as a file and a leading / as a command, even after `--`.
      const message = /^[@/]/.test(text) ? ` ${text}` : text;
      // gentle-shell keeps the first `--` for itself.
      return launch(cwd, (shell) => [...(shell ? ["--"] : []), "--", message], extraEnv);
    },

    async resume(cwd, file, live) {
      // Pi takes no lock on a session file.
      if (live.some(({ id }) => isSessionFile(basename(file), id))) return refused("That session is already running");
      // Never a link or another user's file; and a relative path would be read from `cwd`, not from where it is checked.
      if (!isAbsolute(file) || !withPrivateFile(file, () => null).ok) return refused("That session's file can't be used");
      return launch(cwd, () => ["--session", file]);
    },

    async show(tabId) { return isPaneId(tabId) && (await run(["tab", "focus", tabId])) !== null; },

    async focus(target) {
      const at = await confirm(target);
      if (typeof at === "string") return at;
      const { on } = at;
      if ((await run([...on, "agent", "get", target.paneId])) === null) return "unavailable";
      return (await run([...on, "agent", "focus", target.paneId])) === null ? "unavailable" : "focused";
    },

    async inspect(target) {
      const at = await confirm(target);
      return typeof at === "string" ? at : at.own ? "session" : "shell";
    },

    async pane(paneId) {
      if (!isPaneId(paneId)) return "unknown";
      const { failed, stdout, stderr } = await exec(["pane", "process-info", "--pane", paneId]);
      if (json(stderr)?.error?.code === "pane_not_found") return "gone";
      return !failed && json(stdout)?.result?.process_info ? "there" : "unknown";
    },

    async close(target) {
      const at = await confirm(target);
      if (typeof at === "string") return at;
      const { failed, stdout, stderr } = await exec([...at.on, "pane", "close", target.paneId]);
      // Herdr prints a refusal as JSON on stderr.
      if (json(stderr)?.error) return "unavailable";
      return !failed && json(stdout)?.result ? "closed" : "may-have-closed";
    },

    async workspaceFolders() {
      const reply = await run(["api", "snapshot"]);
      return parseWorkspaceFolders(reply);
    },
  };
}
