// S11, S12: what each chat is doing, states instead of "unknown", progress and colours that explain themselves.
import assert from "node:assert/strict";
import { test } from "node:test";
import { noteFinished } from "../../src/command-center/fleet.ts";
import { asking, KEY, open, session, busy } from "./harness.ts";

const tagged = { fg: (color: string, text: string) => `\x1b_${color}\x07${text}`, bold: (text: string) => text };
/** The colour of the last paint before the first `what` on the first raw line that holds it. */
function colorOf(h: ReturnType<typeof open>, what: string): string | undefined {
  const raw = h.center.render(h.state.cols).find((l) => l.includes(what));
  const painted = raw?.slice(0, raw.indexOf(what)).split("\x1b_");
  return painted && painted.length > 1 ? painted.at(-1)!.split("\x07")[0] : undefined;
}
const agentSaid = (text: string) => ({ said: { text, at: 1 } });
const idle = (id: string, overrides: object = {}) => session(id, { state: "idle", activityLabel: "", ...overrides });
/** The card's rows, borders included. */
function cardRows(lines: string[]): number {
  const top = lines.findIndex((l) => /[╭┏][─━] a /.test(l));
  return lines.findIndex((l, i) => i > top && /[╰┗][─━]{10}/.test(l)) + 1 - top;
}
const tasks = (states: string[]) => ({
  items: states.map((state, id) => ({ id, title: `task ${id}`, state, note: null })),
  done: states.filter((s) => s === "done").length, total: states.length, open: 0, current: null,
});

test("the card names the task under way and never what the session last said, as GPUI", () => {
  const h = open([session("a", { tasks: tasks(["done", "in_progress", "pending"]), ...agentSaid("old words") })]);
  assert.match(h.screen(), /[│┃] task 1 +1 of 3 [│┃]/);
  assert.doesNotMatch(h.screen().split("What it last said")[0]!, /[│┃] old words/);
  assert.equal(cardRows(open([idle("a", agentSaid("words"))]).lines()), 3);
});

test("the panel shows what it last said from the transcript, twelve lines at most", () => {
  const h = open([idle("a", agentSaid(Array.from({ length: 20 }, (_, i) => `said ${i}.`).join("\n")))], { cols: 140, rows: 60 });
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /WHAT IT LAST SAID[\s\S]*said 0\.[\s\S]*said 11\./);
  assert.doesNotMatch(h.screen(), /said 12\./);
});

// GPUI's session_state (core command_center.rs:105-133) has no such state: with nothing to report it is idle.
test("a session nobody can tell the state of is idle, as GPUI reads it", () => {
  const h = open([session("a", { state: "unknown", activeAt: Date.now() - 3 * 3_600_000 })]);
  assert.match(h.screen(), /a-repo · ○ idle/);
  assert.doesNotMatch(h.screen(), /unknown|active 3 h/);
  assert.match(h.screen(), /1 idle/);
});

test("an inferred state never announces a session as finished, nor folds it", () => {
  const known = new Map<string, "busy" | "unseen">();
  noteFinished(known, [session("a", { state: "working", inferred: true })], null, () => true);
  noteFinished(known, [idle("a", { inferred: true })], null, () => true);
  noteFinished(known, [session("b")], null, () => true);
  noteFinished(known, [idle("b", { inferred: true })], null, () => true);
  assert.deepEqual([known.get(JSON.stringify(["pc", "a"])), known.get(JSON.stringify(["pc", "b"]))], [undefined, "busy"]);
  const h = open(Array.from({ length: 14 }, (_, i) => idle(`s${String(i).padStart(2, "0")}`, { inferred: true })), { cols: 200, rows: 100 });
  assert.doesNotMatch(h.screen(), /Show/);
});

test("task progress is one line of one thickness whose tones tell the tasks apart, and a count", () => {
  const part = open([session("a", { tasks: tasks(["done", "in_progress", "blocked", "pending"]) })], { theme: tagged });
  const bar = open([session("a", { tasks: tasks(["done", "in_progress", "blocked", "pending"]) })]).lines().find((l) => /━ ━/.test(l))!;
  assert.match(bar, /[│┃] ━+ ━+ ━+ ━+ [│┃]/);
  const tones = part.center.render(120).map((l) => [...l.matchAll(/_(\w+)\x07━+/g)].map((m) => m[1])).find((found) => found.includes("dim"));
  assert.deepEqual(tones, ["accent", "muted", "dim", "dim"]);
  const done = open([idle("a", { tasks: tasks(Array<string>(12).fill("done")) })]).screen();
  assert.match(done, /━ ━/);
  assert.match(done, /[│┃] +12 of 12 [│┃]/);
  assert.match(open([idle("a", { tasks: tasks(Array<string>(18).fill("done")) })]).screen(), /[│┃] ━+ [│┃]/);
  for (const screen of [done, part.screen()]) assert.doesNotMatch(screen, /[╍╳⊘✓] /);
});

test("a blocked task is marked in the panel", () => {
  const h = open([session("a", { tasks: tasks(["done", "blocked", "pending"]) })], { cols: 140 });
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /⊘ task 1 blocked/);
});

test("the chosen card is marked by the border colour, not the working one; attention alone is warning", () => {
  const h = open([session("a"), session("b")], { theme: tagged, cols: 100 });
  h.press("\t");
  assert.equal(colorOf(h, "┏"), "border");
  assert.equal(colorOf(h, "● working"), "accent");
  const waiting = open([asking("w"), session("a")], { theme: tagged, cols: 100 });
  assert.equal(colorOf(waiting, "■ needs you"), "warning");
  const help = open([session("a")], { theme: tagged });
  help.press("\x1bh");
  assert.equal(colorOf(help, "Keys"), "text");
});

test("a message that was not sent is a failure, not attention", async () => {
  const h = open([session("a")], { theme: tagged });
  h.press("\t", KEY.enter);
  h.type("hello");
  h.screen();
  h.press(KEY.enter);
  await h.settle({ status: "rejected", code: "x", message: "no" });
  assert.equal(colorOf(h, "rejected"), "error");
});

test("the help explains states, progress and colours", () => {
  const h = open([session("a")], { cols: 100, rows: 80 });
  h.press("\x1bh");
  assert.match(h.screen(), /States[\s\S]*○ idle[\s\S]*Task progress[\s\S]*━ done[\s\S]*━ under way[\s\S]*━ the rest[\s\S]*Colours[\s\S]*needs you/);
});

// ---- Writing with the mouse (S7) ----

test("a click anywhere on the message box, borders included, gives it the keyboard and sends nothing", () => {
  for (const spot of [{ x: 0, y: 0 }, { x: 79, y: 3 }, { x: 10, y: 1 }]) {
    const h = open([session("a"), session("b")]);
    h.press("\t");
    h.screen();
    h.clickAt(spot.x, spot.y);
    h.type("hi");
    assert.match(h.screen(), /❯ hi/);
    assert.match(h.screen(), /New session in here ⌄/);
    assert.equal(h.sent.length + h.started.length, 0);
  }
});

test("the unframed message box takes the click too, and never cuts who it writes to", () => {
  const h = open([session("a-session-with-a-very-long-name-indeed")], { cols: 40, rows: 16 });
  h.press("\t", KEY.enter);
  assert.match(h.lines()[0]!, /^❯ Write to “/);
  h.clickAt(3, 0);
  h.type("hi");
  assert.match(h.screen(), /❯ hi/);
  assert.match(h.screen(), /a-session-with-a-very-/);
  assert.equal(h.sent.length, 0);
});

test("while writing, a click on the box keeps the draft and never sends; on the text it places the cursor", () => {
  const h = open([session("a")]);
  h.press("\t", KEY.enter);
  h.type("helo world");
  h.screen();
  h.clickAt(0, 0, 1);
  h.clickAt(60, 2);
  assert.equal(h.sent.length, 0);
  const { x, y } = h.at("o world");
  h.clickAt(x, y);
  h.type("l");
  assert.match(h.screen(), /❯ hello world/);
  assert.equal(h.sent.length, 0);
});

test("with a close question open, a click on the box leaves it asked and loses nothing", async () => {
  const h = open([busy("a")]);
  h.press("\t", KEY.enter);
  h.click("Close session");
  await h.tick();
  h.screen();
  h.click("Write to “a”");
  assert.match(h.screen(), /Close “a”\?/);
  assert.equal(h.closed.length, 0);
});

test("where the chosen session takes no message, its name lists who does, and Enter says why there is none", () => {
  const mute = { capabilities: { sendMessage: false, answerQuestion: false, cancelSubagent: false, abortTurn: false } };
  const some = open([session("a", mute), session("b")]);
  some.press("\t", KEY.enter);
  some.click("a ⌄");
  assert.match(some.screen(), /\n(› |✓ |  )b · b-repo/);
  assert.match(some.screen(), /up\/down choose/);
  const none = open([session("a", mute)]);
  none.press("\t", KEY.enter);
  none.click("a ⌄");
  assert.match(none.screen(), /\n(› |✓ |  )a · a-repo/);
  none.press(KEY.esc);
  none.type("hi");
  none.press(KEY.enter);
  assert.match(none.screen(), /a cannot receive messages from here/);
  assert.equal(none.sent.length, 0);
});
