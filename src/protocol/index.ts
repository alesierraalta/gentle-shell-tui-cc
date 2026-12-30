// Public surface of the protocol layer: UI-free access to the live Pi sessions from two sources, the Gentle
// desktop feed v1 (gentle-shell.desktop-feed/v1, gentle-shell launches) and the Gentle Tower hub (plain `pi`),
// plus their action inboxes. Foreign text is sanitized before it leaves.
export { readAllSessions } from "./sessions.ts";
export type { ReadAllOptions, SourceDirs } from "./sessions.ts";
export { readSessions } from "./reader.ts";
export type { ReadOptions } from "./reader.ts";
export { createTranscriptReader } from "./transcripts.ts";
export type { TranscriptDirs } from "./transcripts.ts";
export { watchAllSessions, watchSessions } from "./watch.ts";
export type { WatchOptions } from "./watch.ts";
export { sendAction } from "./actions.ts";
export type { ActionOutcome, ActionRequest, ActionTarget, SendOptions } from "./actions.ts";
export type { PartAnswer } from "../answers/question.ts";
export { towerHubDir } from "./wire.ts";
export type {
  ActivityState, Capabilities, JobView, ExchangeView, MessageView, PartyView, QuestionOption, QuestionPart, QuestionView, ReadResult, SessionSource, SessionView, SkippedFile, SkipReason, SubagentView, TaskView, TurnView,
  ProfilesView, SubagentLetter,
} from "./types.ts";
export { sanitizeText } from "../shared/sanitize.ts";
