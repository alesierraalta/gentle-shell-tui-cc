// What goes between a session and its subagents, as its own transcript records it: the custom messages gentle-pi
// writes for results, queries and messages from a subagent, and the session's own `subagent_*` calls for tasks and
// replies. Only those fields are kept, cut short; the rest of each parsed line is dropped with it.
import { basename } from "node:path";
import { sanitizeText } from "../shared/sanitize.ts";
import { list, obj, type Obj } from "./parse.ts";
import { type ExchangeView, OUTCOME_LIMITS, type SubagentLetter, type SubagentView } from "./types.ts";
import { SUBAGENT_MESSAGE_TYPE, SUBAGENT_RESULT_TYPE, TRANSCRIPT_LIMITS } from "./wire.ts";

/** A letter before it is addressed: `agent` is the subagent's agent name, where the record says it. */
interface Letter { kind: SubagentLetter["kind"]; direction: "to" | "from"; taskId: string | null; agent: string | null; text: string; at: number | null; full?: string }
export type SubagentDetail = Pick<SubagentView, "asked" | "result" | "failure">;
/** `details`: the longer texts of each subagent, by its task id. */
export interface Letters { found: Map<string, Letter>; agents: Map<string, string>; details: Map<string, SubagentDetail> }

const LAUNCHES = ["subagent_run", "subagent_continue"];
const CALLS: Record<string, SubagentLetter["kind"]> = { subagent_run: "task", subagent_continue: "task", subagent_reply: "reply", subagent_send_message: "message" };
const FAILED = ["failed", "cancelled", "timed_out"];

const str = (value: unknown) => (typeof value === "string" ? value : "");
const short = (value: unknown, max: number = TRANSCRIPT_LIMITS.letter) => sanitizeText(value, max).trim();
const name = (value: unknown) => short(value, 128) || null;
const detail = (value: unknown) => short(value, OUTCOME_LIMITS.detail);
/** The line that says why something failed. */
export const reasonOf = (value: unknown) => sanitizeText(sanitizeText(value, Number.MAX_SAFE_INTEGER).trim().split("\n")[0]!.trim(), OUTCOME_LIMITS.reason);
const contentText = (content: unknown) => (typeof content === "string" ? content : list(content, 8).map((part) => { const p = obj(part); return p?.type === "text" && typeof p.text === "string" ? p.text : ""; }).join("\n"));
/** What follows the first of these markers, else the whole text. */
const after = (text: string, ...markers: string[]) => {
  for (const marker of markers) if (text.includes(marker)) return text.slice(text.indexOf(marker) + marker.length);
  return text;
};

function called(agents: Letters["agents"], taskId: string | null, agent: string | null | undefined): void {
  if (!taskId || !agent) return;
  agents.set(taskId, agent);
  if (agents.size > TRANSCRIPT_LIMITS.messages) agents.delete(agents.keys().next().value!);
}

function learn({ details }: Letters, taskId: string, told: SubagentDetail): void {
  details.set(taskId, { ...details.get(taskId), ...told });
  if (details.size > TRANSCRIPT_LIMITS.messages) details.delete(details.keys().next().value!);
}

function put({ found, agents }: Letters, key: string, letter: Omit<Letter, "text" | "agent"> & { text: unknown; agent?: string | null }): void {
  const text = short(letter.text);
  called(agents, letter.taskId, letter.agent);
  if (!text) return;
  found.set(key, { ...letter, agent: letter.agent ?? null, text });
  if (found.size > TRANSCRIPT_LIMITS.messages) found.delete(found.keys().next().value!);
}

/** The report without the line gentle-pi puts before it, where there is one. */
const report = (text: string, taskId: string) => {
  const end = text.indexOf("\n\n");
  const header = end < 0 ? "" : text.slice(0, end);
  return header.startsWith("Subagent ") && header.includes(`(task ${taskId}`) ? text.slice(end + 2) : text;
};

/** What a subagent said as it ended, or what it asks: nothing while it works. */
function ending(into: Letters, about: Obj, content: string, at: number | null): void {
  const taskId = name(about.taskId);
  if (!taskId) return;
  const status = str(about.status);
  const base = { direction: "from" as const, taskId, agent: name(about.agent), at };
  const end = (kind: "result" | "failure", text: string) => {
    // The same ending told again stays where it was; a continued task ends anew.
    const last = into.found.get(`end:${taskId}`);
    const again = last?.kind === kind && last.text === short(text);
    put(into, `end:${taskId}`, { ...base, kind, text, ...(again ? { at: last.at } : {}) });
  };
  if (status === "completed") {
    const text = report(content, taskId);
    learn(into, taskId, { result: detail(text) || undefined, failure: undefined });
    end("result", text);
  } else if (FAILED.includes(status)) {
    const text = typeof about.error === "string" ? about.error : content;
    learn(into, taskId, { failure: detail(text) || undefined, result: undefined });
    end("failure", text);
  }
  else if (typeof about.question === "string") put(into, `ask:${taskId}:${name(about.requestId) ?? ""}`, { ...base, kind: "query", text: about.question });
}

/** A word of a shell command. One that isn't `plain` has quotes, or something the shell puts there. */
interface Word { text: string; plain: boolean }

/** A command longer than this is not read. */
const COMMAND_MOST = 16 * 1024;

/**
 * The words of each command of `text`, as far as they can be told without a shell: up to a text that goes with a
 * command (`<<`) or a quote left open. What a command runs to write another one (`$(…)`) ends it.
 */
function shellCommands(text: string): Word[][] {
  const commands: Word[][] = [[]];
  let word: Word | null = null;
  let cut = false;
  let hereText = false;
  const end = () => {
    if (word && !cut) commands.at(-1)!.push(word);
    word = null;
  };
  for (let i = 0; i < text.length; i++) {
    const letter = text[i]!;
    if (letter === "\\" && text[i + 1] === "\n") { i++; continue; }
    const ends = "\n;&|".includes(letter);
    if (ends || /\s/.test(letter)) {
      end();
      if (letter === "\n" && hereText) return commands;
      if (ends) { commands.push([]); cut = false; }
      continue;
    }
    if (letter === "#" && !word) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
      continue;
    }
    word ??= { text: "", plain: true };
    word.plain &&= !"\\'\"$`(){*?~<>".includes(letter);
    if (letter === "\\") word.text += text[++i] ?? "";
    else if (letter === "'" || letter === '"') {
      for (i++; text[i] !== letter; i++) {
        // Left open: it isn't known what it runs.
        if (i >= text.length) return commands;
        word.text += text[i] === "\\" && letter === '"' ? text[++i] ?? "" : text[i];
      }
    } else if ("()`".includes(letter)) {
      end();
      cut = true;
    } else {
      hereText ||= letter === "<" && text[i + 1] === "<";
      word.text += letter;
    }
  }
  end();
  return commands;
}

/** `[user@]host[:port]`, also as `ssh://`. A user with a password is no match. */
const ADDRESS = /^(?:ssh:\/\/)?(?:[\w.-]+@)?(\[[0-9a-fA-F:]+\]|[A-Za-z0-9_.-]+)(?::\d{1,5})?\/?$/;
const FLAGS = "46AaCfgKkMNnqsTtvXxYy";
const FLAGS_WITH_VALUE = "BbcDEeIiJLlmoPpRSWw";

export interface SshTo { to: string; host: string }

/** Where the command of these `words` goes, when it is an `ssh` that connects, or one of the `via` commands. */
function sshDestination(words: Word[], via: string[]): SshTo | undefined {
  const plain = (i: number) => (words[i]?.plain ? words[i]!.text : undefined);
  const named = (i: number) => via.includes(basename(words[i]?.text ?? ""));
  let at = plain(0) === "tailscale" ? 1 : 0;
  let to: string | undefined;
  if (plain(at) === "ssh") {
    for (at++; to === undefined; at++) {
      const word = plain(at);
      if (word === undefined) return undefined;
      if (word === "--") { to = plain(at + 1); break; }
      if (!word.startsWith("-")) { to = word; break; }
      for (let i = 1; i < word.length; i++) {
        const flag = word[i]!;
        if (FLAGS.includes(flag)) continue;
        // One that doesn't connect, or isn't known.
        if (!FLAGS_WITH_VALUE.includes(flag)) return undefined;
        const value = (word.slice(i + 1) || words[++at]?.text)?.trimStart().toLowerCase();
        // With this one it goes somewhere else.
        if (value === undefined || (flag === "o" && (value.startsWith("hostname") || value.includes("$")))) return undefined;
        break;
      }
    }
  } else if (named(0)) to = plain(1);
  else if ((plain(0) === "bash" || plain(0) === "sh") && named(1)) to = plain(2);
  if (to === undefined || to.length > 255) return undefined;
  const host = ADDRESS.exec(to)?.[1];
  return host === undefined || host.startsWith("-") ? undefined : { to, host };
}

/** Where each `ssh` a shell `command` runs goes, once each and as written: nothing else of the command. */
export function sshDestinations(command: string, via: string[] = []): SshTo[] {
  if (command.length > COMMAND_MOST) return [];
  const found = new Map<string, SshTo>();
  for (const words of shellCommands(command)) {
    const destination = sshDestination(words, via);
    if (destination) found.set(destination.to, destination);
  }
  return [...found.values()];
}

/** Takes what one parsed transcript entry tells of subagent traffic. */
export function readLetters(entry: Obj, into: Letters): void {
  const time = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
  const at = Number.isFinite(time) ? time : null;
  if (entry.type === "custom_message") {
    const about = obj(obj(entry.details)?.gentleAgents);
    if (!about) return;
    if (entry.customType === SUBAGENT_RESULT_TYPE) ending(into, about, contentText(entry.content), at);
    const taskId = name(about.taskId);
    if (entry.customType !== SUBAGENT_MESSAGE_TYPE || !taskId) return;
    const base = { direction: "from" as const, taskId, agent: name(about.agent), at };
    if (about.kind === "query") put(into, `ask:${taskId}:${name(about.requestId) ?? ""}`, { ...base, kind: "query", text: after(contentText(entry.content), "\nQuestion: ") });
    else put(into, `said:${short(entry.id, 128)}@${at}`, { ...base, kind: "message", text: contentText(entry.content) });
    return;
  }
  const message = entry.type === "message" ? obj(entry.message) : null;
  if (message?.role === "assistant") {
    for (const raw of list(message.content, 64)) {
      const block = obj(raw);
      const tool = block?.type === "toolCall" ? str(block.name) : "";
      const args = obj(block?.arguments);
      const call = name(block?.id);
      if (!Object.hasOwn(CALLS, tool) || !args || !call) continue;
      // A continued task becomes a new one, which only the result names.
      const taskId = LAUNCHES.includes(tool) ? null : name(args.task_id);
      const agent = tool === "subagent_run" ? name(args.agent) : into.agents.get(name(args.task_id) ?? "") ?? null;
      const text = LAUNCHES.includes(tool) ? args.task ?? args.prompt : args.message;
      put(into, `call:${call}`, { kind: CALLS[tool]!, direction: "to", taskId, agent, text, at, ...(LAUNCHES.includes(tool) ? { full: detail(text) } : {}) });
    }
    return;
  }
  if (message?.role !== "toolResult") return;
  const tool = str(message.toolName);
  if (!Object.hasOwn(CALLS, tool) && tool !== "subagent_result") return;
  const key = `call:${name(message.toolCallId)}`;
  const details = obj(message.details);
  const about = obj(details?.gentleAgents);
  const taskId = name(about?.taskId);
  // Refused: nothing went anywhere.
  if (!taskId && (message.isError === true || details?.error !== undefined)) { into.found.delete(key); return; }
  if (!about || !taskId) return;
  const told = into.found.get(key);
  if (LAUNCHES.includes(tool)) called(into.agents, taskId, name(about.agent));
  if (told?.full) learn(into, taskId, { asked: told.full });
  if (told && LAUNCHES.includes(tool)) into.found.set(key, { ...told, taskId, agent: name(about.agent) ?? told.agent });
  if (LAUNCHES.includes(tool) || tool === "subagent_result") ending(into, about, contentText(message.content), at);
}

/** The letters as messages of the session they belong to, each subagent called as that session publishes it. */
export function addressed(letters: Letters, session: { id: string; subagents: Array<{ id: string; name: string }> }): ExchangeView[] {
  return [...letters.found.values()].map(({ kind, direction, taskId, agent, text, at }) => {
    const published = session.subagents.find((a) => a.id === taskId)?.name;
    const mine = { sessionId: session.id, label: null };
    const theirs = { sessionId: null, label: published || agent || (taskId && letters.agents.get(taskId)) || "subagent" };
    return { from: direction === "to" ? mine : theirs, to: direction === "to" ? theirs : mine, text, at, subagent: { kind, direction, taskId } };
  });
}
