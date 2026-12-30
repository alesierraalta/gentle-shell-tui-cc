// The panel's rows for a failed session, the list of them and a chosen subagent, in GPUI's words and order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { failedListRows, failedOf, failedWords, failureRows, type SummaryRow, subagentSections } from "../../src/command-center/outcomes.ts";
import { sessionKey } from "../../src/protocol/sessions.ts";
import type { SessionView, SubagentView } from "../../src/protocol/types.ts";

const paint = { fg: (_role: string, text: string) => text, bold: (text: string) => text };
const state = (all: string[] = [], width = 60) => ({ paint, width, all: new Set(all), machine: "desk" });
const lines = (rows: SummaryRow[]) => rows.map((row) => row.line.trimEnd());

const session = (id: string, more: Partial<SessionView> = {}) => ({
  id, name: `name-${id}`, machine: "desk", project: { cwd: "/work/app", branch: null, dirty: null }, state: "idle", question: null,
  subagents: [], messages: [], ...more,
}) as unknown as SessionView;
const agent = (more: Partial<SubagentView> = {}): SubagentView => ({ id: "t1", name: "worker", state: "completed", step: "", model: "", thinking: null, tokens: 0, cost: 0, running: false, ...more });
const sections = (a: SubagentView, all: string[] = [], messages: SessionView["messages"] = []) => subagentSections(session("s", { subagents: [a], messages }), a.id, "Fix it", state(all));
const of = (a: SubagentView, ...rest: [string[]?, SessionView["messages"]?]) => lines(sections(a, ...rest));
const titles = (out: string[]) => out.filter((line) => /^[A-Z“”]{4}/.test(line) || /^(WHAT|ITS|WHY) /.test(line));

test("a session has failed only when nothing else comes first", () => {
  const failure = "boom";
  assert.equal(failedOf(session("a", { failure })), "boom");
  assert.equal(failedOf(session("a", { failure, state: "waiting" })), "boom");
  assert.equal(failedOf(session("a")), null);
  for (const first of [{ state: "working" as const }, { state: "blocked" as const }, { unreachable: true }]) assert.equal(failedOf(session("a", { failure, ...first })), null);
});

test("the words for the card and the totals line", () => {
  assert.equal(failedWords(1), "1 failed");
  assert.equal(failedWords(4), "4 failed");
});

test("a failed session's rows are its state word and its reason, six lines of it at most", () => {
  assert.deepEqual(lines(failureRows(session("a", { failure: "429 too many requests" }), state())), ["failed", "429 too many requests"]);
  const long = lines(failureRows(session("a", { failure: "word ".repeat(80).trim() }), state([], 20)));
  assert.equal(long.length, 7);
  assert.ok(long.at(-1)!.endsWith("…"));
  assert.ok(long.every((line) => visibleWidth(line) <= 20));
  assert.deepEqual(failureRows(session("a"), state()), []);
});

test("with nobody chosen: how many failed, each with its reason and a press that chooses it", () => {
  const one = session("a", { failure: "boom" });
  const rows = failedListRows([one, session("b")], state());
  assert.deepEqual(lines(rows), ["1 FAILED", "name-a · app", "  boom"]);
  assert.deepEqual(rows.map((row) => row.press), [undefined, sessionKey(one), sessionKey(one)]);
  assert.deepEqual(failedListRows([session("b")], state()), []);
});

test("the list shows three, then how many more until asked for", () => {
  const five = ["a", "b", "c", "d", "e"].map((id) => session(id, { failure: `why ${id}` }));
  const short = failedListRows(five, state());
  assert.equal(lines(short)[0], "5 FAILED");
  assert.equal(short.filter((row) => row.line.startsWith("name-")).length, 3);
  assert.deepEqual([short.at(-1)!.line, short.at(-1)!.press], ["2 more", "all-failed"]);
  const whole = failedListRows(five, state(["all-failed"]));
  assert.equal(whole.filter((row) => row.line.startsWith("name-")).length, 5);
  assert.ok(!lines(whole).includes("2 more"));
});

test("a subagent's sections come in the reference's words and order", () => {
  const out = of(agent({ asked: "Review the diff", step: "read file.ts", result: "All good" }));
  assert.deepEqual(titles(out), ["WHAT IT NEEDS", "WHAT “FIX IT” ASKED IT TO DO", "WHAT IT DID", "ITS RESULT"]);
  for (const line of ["Nothing. It finished.", "Review the diff", "Only its latest steps are here.", "All good"]) assert.ok(out.includes(line), line);
  assert.ok(out.some((line) => line.endsWith("read file.ts")));
  const broke = of(agent({ state: "failed", failure: "it broke" }));
  assert.deepEqual(titles(broke), ["WHAT IT NEEDS", "WHAT “FIX IT” ASKED IT TO DO", "WHAT IT DID", "WHY IT FAILED"]);
  assert.ok(broke.includes("Nothing. It stopped because it failed.") && broke.includes("it broke"));
});

test("what it needs follows how it stands", () => {
  const needs = (a: Partial<SubagentView>, messages?: SessionView["messages"]) => of(agent(a), [], messages)[1];
  assert.equal(needs({ state: "running", running: true }), "Nothing. It is working.");
  assert.equal(needs({ state: "queued", running: true }), "Nothing. It waits for its turn to start.");
  assert.equal(needs({ state: "cancelled" }), "Nothing. It was stopped before it finished.");
  for (const state of ["timed_out", "error", "interrupted"]) assert.equal(needs({ state }), "Nothing. It stopped because it failed.");
  assert.equal(needs({ state: "waiting", running: true }), "It waits for an answer. “Fix it” knows which one.");
});

const letter = (kind: "task" | "query" | "reply", text: string, at: number, taskId = "t1") => ({
  from: { sessionId: null, label: "worker" }, to: { sessionId: "s", label: null }, text, at, subagent: { kind, direction: kind === "query" ? "from" as const : "to" as const, taskId },
});

test("a waiting subagent's question is told while unanswered, and only its own", () => {
  const waiting = agent({ state: "waiting", running: true });
  const asks = of(waiting, [], [letter("query", "Which file?", 1), letter("query", "Not mine", 2, "t2")]);
  assert.deepEqual(asks.slice(1, 3), ["It asked “Fix it” and waits for the answer:", "Which file?"]);
  assert.equal(of(waiting, [], [letter("query", "Which file?", 1), letter("reply", "a.ts", 2)])[1], "It waits for an answer. “Fix it” knows which one.");
});

test("without a longer task the last one sent is told, else that it isn't known", () => {
  assert.ok(of(agent(), [], [letter("task", "Old task", 1), letter("task", "Other", 2, "t2")]).includes("Old task"));
  assert.ok(of(agent()).includes("Its task isn't known here."));
  assert.ok(of(agent()).includes("There is nothing to read of what it did."));
});

test("its task and its reason are clamped to six lines", () => {
  const out = of(agent({ state: "failed", asked: "ask\n".repeat(20), failure: "why\n".repeat(20) }));
  assert.equal(out.filter((line) => line.startsWith("ask")).length, 6);
  assert.equal(out.filter((line) => line.startsWith("why")).length, 6);
  assert.equal(out.filter((line) => line.endsWith("…")).length, 2);
});

test("a long result folds by its own press id", () => {
  const a = agent({ result: Array.from({ length: 30 }, (_, i) => `- item ${i}`).join("\n") });
  const shut = sections(a);
  assert.deepEqual([shut.at(-1)!.line, shut.at(-1)!.press], ["Show all of it", "result:t1"]);
  assert.equal(shut.filter((row) => row.line.includes("item ")).length, 12);
  const open = sections(a, ["result:t1"]);
  assert.deepEqual([open.at(-1)!.line, open.at(-1)!.press], ["Show less", "result:t1"]);
  assert.equal(open.filter((row) => row.line.includes("item ")).length, 30);
  assert.ok(sections(agent({ result: "short" })).every((row) => !row.press));
});

test("a result is Markdown with no terminal link, and no other text is", () => {
  const out = of(agent({ asked: "**ask** [x](https://a.example)", result: "**bold** [here](https://b.example)", failure: "**why**" }));
  assert.ok(out.includes("**ask** [x](https://a.example)") && out.includes("**why**"));
  assert.ok(out.some((line) => line.includes("bold") && !line.includes("**") && line.includes("https://b.example")));
  assert.ok(out.every((line) => !line.includes("\u001b]8")));
});

test("no line is wider than the panel, and a subagent the session no longer lists has none", () => {
  const long = "x".repeat(300);
  const s = session("s", { subagents: [agent({ asked: long, step: long, result: long, failure: long })] });
  assert.ok(subagentSections(s, "t1", long, state([], 24)).every((row) => visibleWidth(row.line) <= 24));
  assert.deepEqual(subagentSections(s, "nope", "Fix it", state()), []);
});

test("Show all of it is clamped to narrow panel widths", () => {
  const long = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
  const s = session("s", { subagents: [agent({ result: long })] });
  const rows = subagentSections(s, "t1", "Fix it", state([], 8));
  assert.ok(rows.every((row) => visibleWidth(row.line) <= 8));
});
