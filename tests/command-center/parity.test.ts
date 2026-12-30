// Rows of docs/parity.md: what GPUI's Command Center does, as far as a terminal and the published data allow.
import assert from "node:assert/strict";
import { test } from "node:test";
import { newDrafts } from "../../src/command-center/view.ts";
import type { QuestionView } from "../../src/protocol/index.ts";
import { asking, KEY, open, question, session, subagent } from "./harness.ts";

const context = { happening: "Migrating the users table", done: "Backup taken", risk: "Rows could be lost", recommendation: "Say yes", ifUnanswered: "It stays stopped" };
const told = (parts: Partial<typeof context> = context, q: Partial<QuestionView> = {}) => {
  const asked = question(q);
  asked.parts = [{ ...asked.parts[0]!, context: { happening: null, done: null, risk: null, recommendation: null, ifUnanswered: null, ...parts } }];
  return asking("a", asked);
};
const LABELS = ["What is happening", "What was done", "What can go wrong", "What it recommends", "If you don’t answer"].map((label) => label.toUpperCase());
const at = (screen: string, text: string) => screen.indexOf(text);

/** The chosen session's title: the panel's first words under where it stands among those that wait. */
const chosenTitle = (lines: string[]) => lines.slice(lines.findIndex((l) => /^\s*(Context|\d+ of \d+ for you)/.test(l)) + 1).find((l) => l.trim() !== "")!;

test("C2 the panel tells the question, then its context with GPUI's labels in order, then the options", () => {
  const h = open([told()], { rows: 60 });
  h.press("\t", KEY.enter);
  const panel = h.screen().slice(h.screen().indexOf("1 of 1 for you"));
  const places = ["Proceed?", ...LABELS, "Or answer above"].map((label) => at(panel, label));
  assert.ok(places.every((place) => place >= 0), panel);
  assert.deepEqual(places, [...places].sort((a, b) => a - b));
  for (const text of Object.values(context)) assert.ok(panel.includes(text), text);
});


test("C2 an absent part of the context is left out", () => {
  const h = open([told({ risk: "Rows could be lost" })], { rows: 60 });
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /WHAT CAN GO WRONG/);
  assert.doesNotMatch(h.screen(), /WHAT WAS DONE|WHAT IS HAPPENING/);
});


test("C2 beside the map the list stands until a session is chosen, whose long context is whole on demand", () => {
  const h = open([told({ happening: `${"word ".repeat(40)}theend` })], { cols: 120, rows: 60 });
  assert.match(h.screen(), /1 session needs you/);
  assert.doesNotMatch(h.screen(), /WHAT IS HAPPENING/);
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /WHAT IS HAPPENING/);
  h.click("Show more");
  assert.match(h.screen(), /theend/);
});


test("C2 on a short screen the question and what is typed stay, whatever the context takes", () => {
  const h = open([told()], { rows: 40 });
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /WHAT CAN GO WRONG[^\n]*\n[^\n]*Rows could be lost/);
  h.state.rows = 12;
  h.state.cols = 40;
  h.type("typed text");
  assert.match(h.screen(), /Proceed\?/);
  assert.match(h.screen(), /❯ typed text/);
  assert.equal(h.lines().length, 12);
});


test("C3 a question or a permission needs you; background agents or jobs are background work, not a question", () => {
  const h = open([
    asking("ask"),
    session("perm", { state: "blocked" }),
    session("two", { state: "waiting", activeSubagents: 2, subagents: [subagent("x"), subagent("y")] }),
    session("one", { state: "waiting", activeSubagents: 1, subagents: [subagent("z")] }),
    session("job", { state: "waiting" }),
  ], { cols: 200, rows: 60 });
  const screen = h.screen();
  assert.match(screen, /■ needs you/);
  assert.match(screen, /◆ 2 subagents working/);
  assert.match(screen, /◆ 1 subagent working/);
  // GPUI map.rs:339: background work is "working".
  assert.match(screen, /job-repo · ◆ working/);
  assert.match(h.screen(), /2 need you · 3 working/);
});

test("C3 the colours: needs you warns, background work is accented", () => {
  // The colour's name travels as a control string of no width, so that nothing is clipped by the marking itself.
  const theme = { fg: (color: string, text: string) => `\x1b_${color}\x07${text}`, bold: (text: string) => text };
  const h = open([session("w", { state: "waiting" }), session("b", { state: "blocked" })], { cols: 200, theme });
  const raw = h.center.render(200).join("\n");
  assert.match(raw, /\x1b_accent\x07◆ working/);
  assert.match(raw, /\x1b_warning\x07■ needs you/);
});

test("C3 n goes to the sessions that need you, a permission too, and never to background work", () => {
  const h = open([session("a"), session("b", { state: "waiting" }), session("c", { state: "blocked" })]);
  h.press("\x1be");
  assert.match(chosenTitle(h.lines()), /^\s*c\b/);
});

test("C3 the help names the states as GPUI does", () => {
  const h = open([session("a")], { rows: 60 });
  h.press("\x1bh");
  assert.match(h.screen(), /■ needs you/);
  assert.match(h.screen(), /◆ working.*subagents working/);
});

const idle = (n: number) => Array.from({ length: n }, (_, i) => session(`s${String(i).padStart(2, "0")}`, { state: "idle" }));

test("C4 idle sessions keep their card, twelve to a box", () => {
  const h = open(idle(12), { rows: 200 });
  assert.equal((h.screen().match(/╭─ s\d\d |┏━ s\d\d /g) ?? []).length, 12);
  assert.doesNotMatch(h.screen(), /Show/);
});

test("C4 only the ones past twelve fold, and the busy ones keep a card however late they come", () => {
  const h = open([...idle(14), session("zz")], { rows: 200 });
  assert.match(h.screen(), /3 idle  Show/);
  assert.match(h.screen(), /╭─ zz /);
  assert.doesNotMatch(h.screen(), /s13-repo/);
  h.click("3 idle");
  assert.match(h.screen(), /3 idle  Fold/);
  assert.match(h.screen(), /s13/);
  h.click("3 idle");
  assert.doesNotMatch(h.screen(), /s13-repo/);
});

test("C5 what is written, a message or an answer, is there with its recipient when opened again", () => {
  for (const [id, words, button] of [["a", "half a message", "Send"], ["b", "half an answer", "Answer"]] as const) {
    const drafts = newDrafts();
    const first = open([session("a"), asking("b")], { drafts });
    first.card(`${id}-repo`);
    first.type(words);
    first.center.dispose();
    const again = open([session("a"), asking("b")], { drafts });
    assert.match(again.screen(), new RegExp(`❯ ${words}`));
    assert.match(again.screen(), new RegExp(`${id} ⌄ +Attach +Voice dictation +${button}`));
    assert.equal(again.sent.length, 0);
  }
});


test("C5 the text of an ended session says whose it was before it can go to another", () => {
  const drafts = newDrafts();
  const first = open([session("a"), session("b")], { drafts });
  first.press("\t", KEY.enter);
  first.type("for a only");
  first.center.dispose();
  const again = open([session("b")], { drafts });
  assert.match(again.screen(), /a — This session closed\./);
  assert.match(again.screen(), /❯ for a only/);
  again.press(KEY.enter);
  assert.equal(again.sent.length + again.started.length, 0);
  again.card("b-repo");
  assert.match(again.screen(), /b ⌄/);
  assert.equal(again.sent.length, 0);
});


test("C5 a message whose outcome came after closing is kept with what happened to it", async () => {
  const drafts = newDrafts();
  const first = open([session("a")], { drafts });
  first.press("\t", KEY.enter);
  first.type("did it run");
  first.press(KEY.enter);
  first.center.dispose();
  await first.settle({ status: "timeout", retracted: false } as never);
  const again = open([session("a")], { drafts });
  assert.match(again.screen(), /May have arrived at a: “did it run”/);
  assert.equal(again.sent.length, 0);
});

const askedAt = (id: string, openedAt: number) => asking(id, { openedAt });

test("C6 after an accepted answer comes the next session waiting, oldest first and round", async () => {
  const fleet = [askedAt("a", 3000), askedAt("b", 1000), askedAt("c", 2000), session("d")];
  const h = open(fleet, { cols: 60 });
  h.press("\x1be", "1");
  assert.match(h.screen(), /Answer “b” in your own words/);
  h.press(KEY.enter);
  await h.settle({ status: "accepted" } as never);
  // The next one is chosen: its question is the panel's title, its name the recipient.
  assert.match(h.screen(), /c ⌄/);
  assert.match(h.screen(), /Sent to “b”: Yes/);
  assert.equal(h.sent.length, 1);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 1, "no second answer goes out unasked");
});

test("C6 nothing moves when the user has gone on to something else, or the answer was refused", async () => {
  const fleet = () => [askedAt("a", 1000), askedAt("b", 2000), session("d")];
  const busy = open(fleet());
  busy.press("\t", KEY.enter, "1");
  busy.screen();
  busy.press(KEY.enter, KEY.esc, KEY.down, KEY.enter);
  busy.type("something else");
  await busy.settle({ status: "accepted" } as never);
  assert.match(busy.screen(), /❯ something else/);
  assert.match(busy.screen(), /d ⌄/);
  const refused = open(fleet(), { cols: 60 });
  refused.press("\t", KEY.enter, "1");
  refused.screen();
  refused.press(KEY.enter);
  await refused.settle({ status: "rejected", code: "busy", message: "busy" });
  assert.match(refused.screen(), /Answer “a”/);
});
