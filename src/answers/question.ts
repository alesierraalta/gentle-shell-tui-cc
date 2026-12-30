// The questions of an `ask_user_question` call, what may answer them, and the rows gentle-pi's own list builds.
import { sanitizeText } from "../shared/sanitize.ts";

export interface AskPart {
  question: string;
  header: string;
  multiSelect?: boolean;
  options: Array<{ label: string; description?: string; preview?: string }>;
  context?: Record<string, unknown>;
}

/** The answer to one part: `options` are indexes into its options, `text` the user's own words. */
export interface PartAnswer { options?: number[]; text?: string }

export interface AnswerRow {
  questionIndex: number;
  question: string;
  kind: "option" | "custom" | "multi";
  answer: string | null;
  selected?: string[];
  preview?: string;
}

const ANSWER_TEXT = 2000;
const PARTS = 4;
const OPTIONS = 10;

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const only = (v: unknown, keys: string[]): v is Record<string, unknown> => isRecord(v) && Object.keys(v).every((k) => keys.includes(k));
const optional = (v: unknown, type: "string" | "boolean") => v === undefined || typeof v === type;
const some = (v: unknown, max: number): v is unknown[] => Array.isArray(v) && v.length >= 1 && v.length <= max;

const isOption = (v: unknown) => only(v, ["label", "description", "preview"]) && typeof v.label === "string" && optional(v.description, "string") && optional(v.preview, "string");

const isPart = (v: unknown) => only(v, ["question", "header", "options", "multiSelect", "context"]) && typeof v.question === "string" && typeof v.header === "string" &&
  optional(v.multiSelect, "boolean") && (v.context === undefined || isRecord(v.context)) && some(v.options, OPTIONS) && v.options.every(isOption);

/** The call's questions, or undefined for any shape not known here: a new field may change what an answer means. */
export function askParts(input: unknown): AskPart[] | undefined {
  // SAFETY: `isPart` has checked every field `AskPart` names.
  return only(input, ["questions"]) && some(input.questions, PARTS) && input.questions.every(isPart) ? (input.questions as unknown as AskPart[]) : undefined;
}

/** A request's answers rebuilt from their known fields, or undefined. Whether they fit is `answerRows`'s to say. */
export function partAnswers(value: unknown): PartAnswer[] | undefined {
  if (!some(value, PARTS)) return undefined;
  const answers: PartAnswer[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const { options, text } = item;
    if (options !== undefined && !(Array.isArray(options) && options.length <= OPTIONS && options.every((i) => Number.isInteger(i) && i >= 0 && i < OPTIONS))) return undefined;
    if (text !== undefined && !(typeof text === "string" && text.length <= ANSWER_TEXT)) return undefined;
    answers.push({ ...(options === undefined ? {} : { options: [...(options as number[])] }), ...(text === undefined ? {} : { text }) });
  }
  return answers;
}

function row(part: AskPart, questionIndex: number, { options = [], text }: PartAnswer): AnswerRow | undefined {
  const multi = part.multiSelect === true;
  const chosen = [...options].sort((a, b) => a - b);
  if (new Set(chosen).size !== chosen.length || chosen.some((i) => i >= part.options.length) || (!multi && chosen.length + (text === undefined ? 0 : 1) !== 1)) return undefined;
  const selected = chosen.map((i) => part.options[i]!.label);
  const base = { questionIndex, question: part.question };
  if (text !== undefined) {
    // One line, and nothing the cleaner would take out: terminal control and direction characters.
    if (text.trim() === "" || /[\t\n]/.test(text) || sanitizeText(text, ANSWER_TEXT) !== text) return undefined;
    return { ...base, kind: "custom", answer: text, ...(selected.length ? { selected } : {}) };
  }
  if (chosen.length === 0) return undefined;
  if (multi) return { ...base, kind: "multi", answer: null, selected };
  const { label, preview } = part.options[chosen[0]!]!;
  return { ...base, kind: "option", answer: label, ...(preview === undefined ? {} : { preview }) };
}

/** One row for every part, or undefined when any answer does not fit its question. */
export function answerRows(parts: AskPart[], answers: PartAnswer[]): AnswerRow[] | undefined {
  if (answers.length !== parts.length) return undefined;
  const rows = parts.map((part, i) => row(part, i, answers[i]!));
  return rows.every((r) => r !== undefined) ? (rows as AnswerRow[]) : undefined;
}
