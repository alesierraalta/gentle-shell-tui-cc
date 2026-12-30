// The list of other machines. The same file is copied to every machine; the client drops the entry that is itself.
import { chmodSync, readFileSync, readlinkSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { sanitizeText } from "../shared/sanitize.ts";

/** `hosts`: what an `ssh` may write to mean this machine, besides its name. */
export interface MachineConfig { name: string; command: string[]; hosts?: string[] }

const MAX_BYTES = 64 * 1024;
const MAX_MACHINES = 16;

/** Where the list lives in an agent dir. */
export const machinesFile = (agentDir: string) => join(agentDir, "pi-command-center.json");

/** A short list of single words, such as host names or command names. */
const isWords = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 16 && v.every((word) => typeof word === "string" && /^[\w.@:[\]-]{1,255}$/.test(word));
const isArgument = (v: unknown) => typeof v === "string" && v !== "" && v.length <= 4096 && !v.includes("\0");

/** Whether this machine's sessions are to be reachable from linked ones by themselves. Anything but a readable `true` is no. */
export function loadReachable(path: string): boolean {
  try {
    const stat = statSync(path);
    return stat.isFile() && stat.size <= MAX_BYTES && JSON.parse(readFileSync(path, "utf8"))?.reachable === true;
  } catch {
    return false;
  }
}

/** Whether the map was left in its minimal view. Anything but a readable `true` is no. */
export function loadMinimal(path: string): boolean {
  try {
    const stat = statSync(path);
    return stat.isFile() && stat.size <= MAX_BYTES && JSON.parse(readFileSync(path, "utf8"))?.commandCenterMinimal === true;
  } catch {
    return false;
  }
}

/** Keeps the view beside what the file holds. A file that cannot be read as settings is left as it is. */
export function saveMinimal(path: string, on: boolean): void {
  // A linked file stays linked: what it points to is what is written, there yet or not.
  let target = path;
  try { target = realpathSync(path); } catch {
    try { target = resolve(dirname(path), readlinkSync(path)); } catch { /* no link: the path itself */ }
  }
  let held: unknown = {};
  let mode = 0o600;
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_BYTES) return;
    mode = stat.mode & 0o777;
    held = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
  }
  if (typeof held !== "object" || held === null || Array.isArray(held)) return;
  try {
    const next = `${target}.${process.pid}.tmp`;
    writeFileSync(next, `${JSON.stringify({ ...held, commandCenterMinimal: on }, null, 2)}\n`, { mode, flag: "wx" });
    // The umask would take some of them away.
    chmodSync(next, mode);
    renameSync(next, target);
  } catch {
    // Not kept: the view still changes for this time.
  }
}

/** A missing file is no other machines; anything unusable is a warning. Never throws. `via` names commands that work like `ssh`. */
export function loadMachines(path: string): { machines: MachineConfig[]; warnings: string[]; via?: string[] } {
  const machines: MachineConfig[] = [];
  const warnings: string[] = [];
  const warn = (what: string) => { warnings.push(`${sanitizeText(path, 300)}: ${what}`); return { machines, warnings }; };
  let entries: unknown;
  let via: unknown;
  let reachable: unknown;
  let minimal: unknown;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return warn("not a file");
    if (stat.size > MAX_BYTES) return warn("too large");
    ({ machines: entries, via, reachable, commandCenterMinimal: minimal } = (JSON.parse(readFileSync(path, "utf8")) ?? {}) as { machines?: unknown; via?: unknown; reachable?: unknown; commandCenterMinimal?: unknown });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { machines, warnings };
    return warn(code ? `cannot be read (${code})` : "not valid JSON");
  }
  if (entries === undefined && (reachable !== undefined || minimal !== undefined)) return { machines, warnings };
  if (!Array.isArray(entries)) return warn('needs a "machines" list');
  entries.forEach((entry, index) => {
    const { name, command, hosts } = (entry ?? {}) as { name?: unknown; command?: unknown; hosts?: unknown };
    const skip = (what: string) => void warn(`machine ${index + 1} left out: ${what}`);
    if (typeof name !== "string" || name.trim() === "" || /[\t\n]/.test(name) || sanitizeText(name, 64) !== name) return skip("needs a short plain name");
    if (!Array.isArray(command) || command.length === 0 || command.length > 32 || !command.every(isArgument)) return skip(`${name} needs a command, a list of arguments`);
    if (machines.some((m) => m.name === name)) return skip(`${name} is listed twice`);
    if (machines.length >= MAX_MACHINES) return skip(`only ${MAX_MACHINES} machines are read`);
    if (hosts !== undefined && !isWords(hosts)) warn(`machine ${index + 1}: "hosts" left out, it needs a list of host names`);
    machines.push({ name, command: command as string[], ...(isWords(hosts) ? { hosts } : {}) });
  });
  if (via !== undefined && !isWords(via)) warn('"via" left out, it needs a list of command names');
  return { machines, warnings, ...(isWords(via) ? { via } : {}) };
}
