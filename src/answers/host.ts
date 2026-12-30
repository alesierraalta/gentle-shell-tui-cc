// The asking session's side: says which question is open and answers it from its own inbox.
import { lstatSync, readdirSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { writeAtomically } from "../protocol/safe-file.ts";
import { feedName, SAFE_ACTION_ID } from "../protocol/wire.ts";
import { answerRows, type AnswerRow, type AskPart, partAnswers } from "./question.ts";
import { answersDir, NOTE_SCHEMA, notePath, privateChain, readSpooled, REPLY_SCHEMA, REQUEST_SCHEMA, sessionDir, SPOOL_LIMITS } from "./spool.ts";

export interface AnswerHost {
  /**
   * Offers the open list; `answer` finishes it, false when it is finished already. `attribute` marks the answer
   * about to be given as not the user's, false when it cannot: then it is not given. A second open list refuses both.
   */
  open(toolCallId: string, parts: AskPart[], answer: (rows: AnswerRow[]) => boolean, attribute: () => boolean): void;
  /** The list is closed: nothing more is taken for it. */
  close(): void;
  /** The session is going: its folder goes too. */
  dispose(): void;
}

const POLL_MS = 150;

function quietly(run: () => void): void {
  try { run(); } catch { /* nothing of ours may throw into Pi */ }
}

export function createAnswerHost(agentDir: string, sessionId: string): AnswerHost {
  const session = feedName(sessionId);
  const dir = sessionDir(agentDir, sessionId);
  const inbox = join(dir, "inbox");
  const note = notePath(agentDir, sessionId);
  let held: { toolCallId: string; parts: AskPart[]; answer: (rows: AnswerRow[]) => boolean; attribute: () => boolean } | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  const remove = (path: string) => { try { unlinkSync(path); return true; } catch { return false; } };

  function reply(id: string, ok: boolean, code?: string, message?: string): void {
    if (!privateChain(agentDir, [session, "outbox"])) return;
    try { writeAtomically(join(dir, "outbox"), id, JSON.stringify({ schema: REPLY_SCHEMA, id, ok, code, message })); } catch { /* the sender times out */ }
  }

  function take(id: string): void {
    const path = join(inbox, `${id}.json`);
    const request = readSpooled(path, SPOOL_LIMITS.requestBytes);
    // Removed before it is applied: one request acts once, and an untrusted file acts never.
    if (!remove(path) || !request || request.schema !== REQUEST_SCHEMA || request.id !== id || request.sessionId !== sessionId) return;
    const age = Date.now() - Date.parse(typeof request.createdAt === "string" ? request.createdAt : "");
    if (!(Math.abs(age) <= SPOOL_LIMITS.ageMs)) return reply(id, false, "expired", "This answer is too old");
    if (!held || request.toolCallId !== held.toolCallId) return reply(id, false, "not_open", "The question is no longer open");
    const answers = partAnswers(request.answers);
    const rows = answers && answerRows(held.parts, answers);
    if (!rows) return reply(id, false, "invalid_action", "The answer does not fit the question");
    const { answer, attribute } = held;
    withdraw();
    if (!attribute()) return reply(id, false, "not_attributable", "It could not be kept apart from your own answers: answer in the session's own terminal");
    const done = answer(rows);
    reply(id, done, done ? undefined : "not_open", done ? undefined : "The question is no longer open");
  }

  function drain(): void {
    if (!privateChain(agentDir, [session, "inbox"])) return;
    let names: string[];
    try { names = readdirSync(inbox); } catch { return; }
    for (const name of names.filter((n) => n.endsWith(".json")).sort().slice(0, SPOOL_LIMITS.waiting)) {
      const id = name.slice(0, -".json".length);
      // It runs in a timer: whatever one request makes throw would end Pi.
      if (SAFE_ACTION_ID.test(id)) quietly(() => take(id));
    }
  }

  /** No longer open: the note goes, and whoever was still asking is told. */
  function withdraw(): void {
    if (!held) return;
    held = undefined;
    clearInterval(timer);
    remove(note);
    drain();
    try { rmdirSync(inbox); } catch { /* not ours to empty */ }
  }

  function dispose(): void {
    withdraw();
    if (!privateChain(agentDir)) return;
    remove(note);
    rmSync(dir, { recursive: true, force: true });
  }

  /** What an earlier question left goes; a reply stays for as long as its sender may still be reading it. */
  function clear(): void {
    if (!privateChain(agentDir)) return;
    remove(note);
    rmSync(inbox, { recursive: true, force: true });
    if (!privateChain(agentDir, [session, "outbox"])) return;
    for (const name of readdirSync(join(dir, "outbox"))) {
      const path = join(dir, "outbox", name);
      try {
        if (Date.now() - lstatSync(path).mtimeMs > SPOOL_LIMITS.ageMs) remove(path);
      } catch (error) {
        // Its sender read and removed it meanwhile; anything else is not a folder to work in.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }

  function offer(toolCallId: string, parts: AskPart[], answer: (rows: AnswerRow[]) => boolean, attribute: () => boolean): void {
    if (held) return withdraw();
    clear();
    if (!privateChain(agentDir, [session, "inbox"], true) || !privateChain(agentDir, [session, "outbox"], true)) return;
    const body = JSON.stringify({
      schema: NOTE_SCHEMA, sessionId, pid: process.pid, toolCallId, openedAt: new Date().toISOString(),
      parts: parts.map(({ multiSelect, ...part }) => ({ ...part, multi: multiSelect === true, custom: true })),
    });
    if (Buffer.byteLength(body) > SPOOL_LIMITS.noteBytes) return;
    held = { toolCallId, parts, answer, attribute };
    try { writeAtomically(answersDir(agentDir), session, body); } catch { held = undefined; return; }
    timer = setInterval(drain, POLL_MS);
    timer.unref();
  }

  // The terminal's list calls these: a folder that does not work means the question is not offered, never an error there.
  return {
    open: (toolCallId, parts, answer, attribute) => quietly(() => offer(toolCallId, parts, answer, attribute)),
    close: () => quietly(withdraw),
    dispose: () => quietly(dispose),
  };
}
