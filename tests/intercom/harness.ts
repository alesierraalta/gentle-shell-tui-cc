// A Pi as far as the reachable extension sees it, with the real gentle-agents from GENTLE_PI_DIR on the same event bus.
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import reachableExtension from "../../extensions/reachable.ts";

export const GENTLE_PI = process.env.GENTLE_PI_DIR ?? `${process.env.HOME}/gentle-pi`;
export const skip = existsSync(`${GENTLE_PI}/lib/desktop-intercom-session.ts`) ? false : `gentle-pi with session-intercom not found at ${GENTLE_PI}`;
export const CHANNEL = "gentle:desktop:session-intercom/v1";

export const temp = () => mkdtempSync(join(tmpdir(), "pcc-reach-"));
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until(what: () => unknown, ms = 4000) {
  const end = Date.now() + ms;
  while (!await what()) {
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await sleep(10);
  }
}

/** An agent dir whose package config says `text`; none without it. */
export function home(text: string | null = '{"reachable":true}') {
  const dir = temp();
  if (text !== null) writeFileSync(join(dir, "pi-command-center.json"), text);
  return dir;
}

export async function daemon(agentHome: string) {
  const { startIntercomDaemon } = await import(`${GENTLE_PI}/lib/intercom-daemon.ts`);
  const configHome = join(agentHome, "config");
  mkdirSync(configHome, { recursive: true });
  return await startIntercomDaemon({ agentHome, configHome, host: "127.0.0.1", port: 0 }) as { close(): Promise<void> };
}

export interface Request { action: { action: string; alias?: string }; context: any; respond(result: Promise<unknown>): void }

export async function session({ agentHome = home(), mode = "tui", name, cwd = "/work/app", gentle = false, child = false, id = `s-${Math.random().toString(36).slice(2)}` }: {
  agentHome?: string; mode?: string; name?: string; cwd?: string; gentle?: boolean; child?: boolean; id?: string;
} = {}) {
  const handlers = new Map<string, Array<(event: any, ctx: any) => unknown>>();
  const bus = new Map<string, Array<(value: any) => void>>();
  const commands = new Map<string, { handler(args: string, ctx: any): Promise<void> }>();
  const notices: string[] = [];
  const asked: Request[] = [];
  const tools: string[] = [];
  const named = { name };
  let active: string[] = [];
  const events = {
    on: (channel: string, handler: (value: any) => void) => { bus.set(channel, [...(bus.get(channel) ?? []), handler]); return () => {}; },
    emit: (channel: string, value: any) => { if (channel === CHANNEL) asked.push(value); for (const handler of bus.get(channel) ?? []) handler(value); },
  };
  const api = (mine: boolean) => new Proxy({
    events,
    on: (event: string, handler: any) => { handlers.set(event, [...(handlers.get(event) ?? []), handler]); },
    registerCommand: (command: string, options: any) => { commands.set(command, options); },
    registerTool: (tool: { name: string }) => { if (mine) tools.push(tool.name); },
    getActiveTools: () => active,
    setActiveTools: (next: string[]) => { active = next; },
    getSessionName: () => named.name,
  } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => undefined) });
  const ui = new Proxy({ notify: (text: string) => { notices.push(text); } } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => undefined) });
  const sessionManager = new Proxy({ getSessionId: () => id, getCwd: () => cwd } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => []) });
  const ctx = { mode, hasUI: mode === "tui" || mode === "rpc", cwd, ui, sessionManager, isProjectTrusted: () => false };

  if (gentle) {
    const env = { PATH: process.env.PATH, HOME: join(agentHome, "os-home"), PI_CODING_AGENT_DIR: agentHome, GENTLE_PI_AGENT_HOME: agentHome };
    mkdirSync(env.HOME, { recursive: true });
    const module = await import(`${GENTLE_PI}/extensions/gentle-agents.ts`);
    module.default(api(false), env, { agentHome, home: env.HOME });
  }
  const env = { GENTLE_PI_AGENT_HOME: agentHome, ...(child ? { GENTLE_PI_AGENTS_CHILD: "1" } : {}) };
  (reachableExtension as (pi: unknown, options: object) => void)(api(true), { env, delays: [20, 30, 40], watchMs: 20 });

  const emit = async (event: string, data: object = {}) => {
    for (const handler of handlers.get(event) ?? []) await handler({ type: event, ...data }, ctx);
  };
  /** What gentle-pi says of this session's intercom, as `/gentle:intercom status` prints it. */
  const status = async () => {
    const before = notices.length;
    await commands.get("gentle:intercom")!.handler("status", ctx);
    return notices.splice(before).join(" ");
  };
  const command = async (args: string) => {
    const before = notices.length;
    await commands.get("gentle:intercom")!.handler(args, ctx);
    notices.splice(before);
  };
  const alias = async () => /Intercom is on as (.+) \(activation/.exec(await status())?.[1] ?? null;
  return { emit, status, command, alias, notices, asked, tools, named, ctx, events, start: () => emit("session_start", { reason: "startup" }), stop: () => emit("session_shutdown") };
}
