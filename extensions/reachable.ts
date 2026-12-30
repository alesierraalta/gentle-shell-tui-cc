// Makes this session reachable from linked machines by itself, only while the package config says `"reachable": true`.
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { createReachable, type ReachableOptions } from "../src/intercom/reachable.ts";
import { loadReachable, machinesFile } from "../src/remote/config.ts";

export default function reachable(pi: ExtensionAPI, { env = process.env, ...options }: ReachableOptions & { env?: NodeJS.ProcessEnv } = {}): void {
  const session = createReachable(pi, options);
  pi.on("session_start", (_event, ctx) => {
    session.stop();
    if (ctx.mode !== "tui" || !ctx.hasUI || env.GENTLE_PI_AGENTS_CHILD === "1") return;
    if (loadReachable(machinesFile(env.GENTLE_PI_AGENT_HOME || getAgentDir()))) session.start(ctx);
  });
  pi.on("session_info_changed", () => session.renamed());
  pi.on("input", () => session.check());
  pi.on("tool_call", (event) => { if (event.toolName === "intercom_read") session.check(); });
  pi.on("session_shutdown", () => session.stop());
}
