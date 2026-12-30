// The last notice of a session in GPUI's words: the panel's "Notices" section and the line its card says of it.
import { visibleWidth } from "@earendil-works/pi-tui";
import { sessionKey } from "../protocol/sessions.ts";
import type { NoticeRecipient, NoticeView, SessionView } from "../protocol/types.ts";
import { sanitizeText } from "../shared/sanitize.ts";
import { type PanelState, proseLines } from "./detail.ts";
import { titleOf } from "./fleet.ts";
import { fit, oneLine, ROLE, wrap } from "./text.ts";

/** A press of this and a session's key chooses that session; the other presses of the section go into `all`. */
export const NOTICE_PRESS = "notice-to:";

/** One line of the panel; one with `press` is a button of that id. */
export interface NoticeRow { line: string; press?: string }

/** What the user saw of a notice. */
export interface NoticeSeen { calls: string[]; answers: number; failed: string[] }

const TEXT_LINES = 4;
const MISSED_MOST = 5;
const ID_LETTERS = 8;

const count = (notice: NoticeView, state: NoticeRecipient["state"]) => notice.recipients.filter((one) => one.state === state).length;
const counted = (n: number, word: string) => (n > 0 ? `${n} ${word}` : "");
const joined = (...parts: string[]) => parts.filter(Boolean).join(" · ");

/** The answers that came after `call`. */
function answersSince(notice: NoticeView, call: string | undefined): number {
  const at = call === undefined ? 0 : notice.calls.lastIndexOf(call) + 1;
  return notice.recipients.flatMap((one) => one.answers ?? []).filter((calls) => calls >= at).length;
}

const failedOf = (notice: NoticeView) => notice.recipients.filter((one) => one.state === "failed").map((one) => one.address);

export const seenNotice = (notice: NoticeView): NoticeSeen =>
  ({ calls: [...notice.calls], answers: answersSince(notice, notice.calls.at(-1)), failed: failedOf(notice) });

/** Another notice, or an answer or a failure since `seen`; growing alone is not news. */
function isNews(notice: NoticeView, seen: NoticeSeen): boolean {
  return !notice.calls.some((call) => seen.calls.includes(call))
    || answersSince(notice, seen.calls.at(-1)) > seen.answers
    || failedOf(notice).some((address) => !seen.failed.includes(address));
}

/**
 * The card's line, for a notice to several that has something the user didn't see; `seen` is what `seenNotice` gave
 * when the session was last chosen. What a narrow card cuts is the answers, not the failure.
 */
export function cardNotice({ told }: SessionView, seen?: NoticeSeen): string | null {
  if (!told || told.recipients.length < 2 || (seen && !isNews(told, seen))) return null;
  const went = told.recipients.length - count(told, "failed");
  return joined(went > 0 ? `Told ${went}` : "", counted(count(told, "failed"), "failed"), counted(count(told, "answered"), "answered"));
}

/** The session a row reached, when it is on the map, and what it is called. */
function reached(owner: SessionView, sessions: SessionView[], { address, label, host }: NoticeRecipient, width: number): { session?: SessionView; name: string } {
  const slash = address.indexOf("/");
  const activation = address.slice(slash + 1);
  // One of another machine says there what that machine calls it.
  const session = slash > 0
    ? sessions.find((s) => s.activation === activation && sessionKey(s) !== sessionKey(owner))
    : sessions.find((s) => s.id === address && s.machine === owner.machine);
  if (session) return { session, name: titleOf(session, sessions, width) };
  if (slash < 0) return { name: oneLine(label ?? "") || `Another session · ${oneLine(address).slice(0, ID_LETTERS)}` };
  const machine = host ?? address.slice(0, slash);
  const there = label?.startsWith(`${machine} / `) ? oneLine(label.slice(machine.length + 3)) : "";
  return { name: there && there !== activation ? `${there} · ${oneLine(machine)}` : `An agent on ${oneLine(machine)}` };
}

const STATES = {
  failed: [ROLE.failure, "Couldn't be sent"], answered: [ROLE.done, "Answered"], sent: [ROLE.secondary, "Sent, no answer"],
} as const;

export function noticeRows(s: SessionView, sessions: SessionView[], { paint, width, all }: Pick<PanelState, "paint" | "width" | "all">): NoticeRow[] {
  const notice = s.told;
  if (!notice) return [];
  const rows: NoticeRow[] = [];
  // A new notice has other ids, so it comes folded.
  const id = `notice:${notice.calls[0]}`;
  const say = (color: Parameters<typeof paint.fg>[0], words: string) => { for (const line of wrap(words, width)) rows.push({ line: paint.fg(color, line) }); };
  const button = (words: string, press: string, indent = "") => rows.push({ line: `${indent}${paint.fg(ROLE.hint, fit(words, width - indent.length).trimEnd())}`, press });
  const text = (words: string, press: string, indent: string) => {
    const clean = sanitizeText(words, Number.MAX_SAFE_INTEGER).trim();
    const whole = clean ? proseLines(clean, width - indent.length, paint) : [];
    const open = all.has(press);
    for (const line of open ? whole : whole.slice(0, TEXT_LINES)) rows.push({ line: `${indent}${line}` });
    if (whole.length > TEXT_LINES) button(open ? "Show less" : "Show it whole", press, indent);
  };

  const who = notice.recipients.map((one) => ({ one, ...reached(s, sessions, one, width) }));
  const told = new Set(who.flatMap(({ session }) => (session ? [sessionKey(session)] : [])));
  // While who got it on another machine is not known, nobody there is said to have got nothing.
  const unsure = who.some(({ one, session }) => !session && one.address.includes("/"));
  const missed = who.length < 2 ? [] : sessions.filter((x) => sessionKey(x) !== sessionKey(s) && !told.has(sessionKey(x)) && !x.unreachable && (!unsure || x.machine === s.machine));

  rows.push({ line: "" }, { line: paint.fg(ROLE.hint, "NOTICES") });
  const went = who.length - count(notice, "failed");
  say(ROLE.text, went === 0 ? counted(count(notice, "failed"), "failed")
    : joined(who.length > 1 ? `Told ${went} of ${who.length + missed.length} sessions` : "Told 1 session", counted(count(notice, "answered"), "answered")));
  const same = notice.recipients.every((one) => one.text === notice.recipients[0]!.text);
  if (same) text(notice.recipients[0]!.text, `${id}:all`, "  ");

  for (const { one, session, name } of who) {
    const [color, state] = STATES[one.state];
    const shown = fit(name, width - visibleWidth(state) - 1).trimEnd();
    const gap = " ".repeat(Math.max(1, width - visibleWidth(shown) - visibleWidth(state)));
    const line = fit(`${paint.fg(ROLE.text, shown)}${gap}${paint.fg(color, state)}`, width);
    rows.push({ line, ...(session ? { press: `${NOTICE_PRESS}${sessionKey(session)}` } : {}) });
    if (!same) text(one.text, `${id}:to:${one.address}`, "  ");
    if (one.answer !== undefined) text(one.answer, `${id}:answer:${one.address}`, "    ");
  }

  if (missed.length) {
    rows.push({ line: "" });
    say(ROLE.secondary, `Not told · ${missed.length} open session${missed.length === 1 ? "" : "s"}`);
    const press = `${id}:missed`;
    const open = all.has(press);
    for (const x of open ? missed : missed.slice(0, MISSED_MOST)) button(titleOf(x, sessions, width), `${NOTICE_PRESS}${sessionKey(x)}`);
    if (missed.length > MISSED_MOST) button(open ? "Show fewer" : `${missed.length - MISSED_MOST} more`, press);
  }
  return rows;
}
