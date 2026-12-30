// The panel's summary of a chosen chat, in GPUI's words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { summaryRows } from "../../src/command-center/summary.ts";
import type { SessionView } from "../../src/protocol/index.ts";

const paint = { fg: (_: string, text: string) => text, bold: (text: string) => text };
const session = (over: Partial<SessionView> = {}) => ({ id: "s", machine: "here", messages: [], model: { id: null, provider: null, effort: null }, contextPercent: null, recent: {}, tasks: { items: [] }, subagents: [], ...over }) as SessionView;
const rows = (over: Partial<SessionView> = {}, all: string[] = [], width = 60) => summaryRows(session(over), { paint: paint as never, width, all: new Set(all), machine: "here" });
const shown = (list: Array<{ line: string }>) => list.map((row) => row.line.trimEnd());
const step = (text: string, state: "running" | "done" | "failed") => ({ id: text, text, state });

test("what it was last asked comes before what it did lately, under GPUI's titles", () => {
  assert.deepEqual(shown(rows({ recent: { asked: "do it", steps: [step("Read a.ts", "done")] } }).before), ["", "WHAT IT WAS LAST ASKED", "do it", "", "WHAT IT DID LATELY", "Read a.ts"]);
});

test("running or failed follows a step, done says nothing", () => {
  const [, , running, failed, done] = shown(rows({ recent: { steps: [step("Bash a", "running"), step("Bash b", "failed"), step("Bash c", "done")] } }).before);
  assert.match(running!, /^Bash a +running$/);
  assert.match(failed!, /^Bash b +failed$/);
  assert.equal(done, "Bash c");
});

test("a long step wraps within the panel, its state on the first row", () => {
  const list = shown(rows({ recent: { steps: [step(`Bash ${"word ".repeat(20)}`.trim(), "failed")] } }, [], 30).before).slice(2);
  assert.ok(list.length > 1 && list.every((line) => line.length <= 30));
  assert.match(list[0]!, /failed$/);
});

test("the ask is plain text, never Markdown", () => {
  assert.deepEqual(shown(rows({ recent: { asked: "# Title\n\n**bold** `code`" } }).before).slice(2), ["# Title", "", "**bold** `code`"]);
});

test("unknown or empty sections are left out", () => {
  assert.deepEqual(shown(rows({ recent: { asked: "only", steps: [] } }).before), ["", "WHAT IT WAS LAST ASKED", "only"]);
  assert.deepEqual(rows({ recent: { asked: "only" } }).after, []);
});

test("an ask of more than 12 lines folds, with a press to show all of it and back", () => {
  const asked = Array.from({ length: 13 }, (_, i) => `line ${i}`).join("\n");
  const folded = rows({ recent: { asked } }).before;
  assert.equal(folded.length, 2 + 12 + 1);
  assert.deepEqual(folded.at(-1), { line: "Show all of it", press: "asked" });
  const whole = rows({ recent: { asked } }, ["asked"]).before;
  assert.equal(whole.length, 2 + 13 + 1);
  assert.deepEqual(whole.at(-1), { line: "Show less", press: "asked" });
  assert.equal(rows({ recent: { asked: asked.split("\n").slice(1).join("\n") } }).before.at(-1)!.press, undefined);
});

test("an ask of more than 600 characters folds, one of 600 does not", () => {
  assert.equal(rows({ recent: { asked: "a".repeat(601) } }, [], 40).before.at(-1)!.press, "asked");
  assert.equal(rows({ recent: { asked: "a".repeat(600) } }, [], 40).before.at(-1)!.press, undefined);
  // Nothing hidden at this width: there is nothing to press.
  assert.equal(rows({ recent: { asked: "a".repeat(601) } }, [], 100).before.at(-1)!.press, undefined);
});

const nothing = (over: Partial<SessionView>) => shown(rows(over).before).join(" ").trim();

test("nothing known is said so beside a to-do or subagents; alone, the panel has its own words for it", () => {
  const tasks = { items: [{ id: 1, title: "a", state: "pending", note: null }] } as never;
  assert.equal(nothing({ tasks }), "What it did isn’t known here.");
  assert.equal(nothing({ tasks, recent: undefined }), "What it did isn’t known here.");
  assert.deepEqual(rows({}).before, []);
});

test("a failed read is said so", () => {
  assert.equal(nothing({ recent: { failed: true } }), "What it is about couldn’t be read.");
});

test("an older version on the other machine gets no line about updating it", () => {
  assert.doesNotMatch(nothing({ machine: "laptop", recent: undefined }), /Update Gentle Shell/);
});

test("with words it last said, no sentence stands in for the rest", () => {
  assert.deepEqual(rows({ recent: undefined, machine: "laptop", said: { text: "done", at: null } }).before, []);
});

test("the model with its effort and the context stand at the end of the panel", () => {
  const after = shown(rows({ model: { id: "opus", provider: "p", effort: "high" }, contextPercent: 41.6 }).after);
  assert.equal(after[0], "");
  assert.match(after[1]!, /^Model +opus · high$/);
  assert.match(after[2]!, /^Context +42%$/);
  assert.equal(after.length, 3);
  assert.match(shown(rows({ model: { id: "opus", provider: null, effort: null } }).after)[1]!, /^Model +opus$/);
});
