import { capabilitiesOf } from "./actions.ts";
import { readDesktopFeed, type ReadOptions, withAnswers } from "./reader.ts";
import { readTowerHub } from "./tower.ts";
import type { ReadResult, SessionView } from "./types.ts";

export interface SourceDirs {
  /** Agent dir holding the desktop feed; null to leave that source out. */
  agentDir: string | null;
  /** Tower hub folder (see `towerHubDir`); null to leave that source out. */
  hubDir: string | null;
}

export type ReadAllOptions = SourceDirs & Omit<ReadOptions, "maxBytes">;

/** The one identity of a session among all machines: ids repeat when chats are copied. */
export const sessionKey = (session: { machine: string | null; id: string }) => JSON.stringify([session.machine, session.id]);

/**
 * Every live session of both sources, one per id. A session in both keeps the desktop feed's richer fields
 * and gains the tower's conversation and notice. Capabilities are derived from the live channels.
 */
export function readAllSessions(options: ReadAllOptions): ReadResult {
  const { agentDir, hubDir, ...read } = options;
  const desktop = agentDir === null ? { sessions: [], skipped: [] } : readDesktopFeed(agentDir, read);
  const tower = hubDir === null ? { sessions: [], skipped: [] } : readTowerHub(hubDir, read);
  const towerById = new Map(tower.sessions.map((s) => [s.id, s]));
  const sessions: SessionView[] = desktop.sessions.map((d) => {
    const t = towerById.get(d.id);
    if (!t) return d;
    towerById.delete(d.id);
    return { ...d, source: "both", hubDir: t.hubDir, messages: t.messages, notice: t.notice };
  });
  sessions.push(...towerById.values());
  const answered = sessions.map((s) => withAnswers(s, agentDir));
  return { sessions: answered.map((s) => ({ ...s, capabilities: capabilitiesOf(s) })), skipped: [...desktop.skipped, ...tower.skipped] };
}
