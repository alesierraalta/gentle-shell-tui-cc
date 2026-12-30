// T51: the panel and the box as GPUI draws them (main d1859146).
import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { asking, busy, KEY, open, session, subagent } from "./harness.ts";

test("the right panel is in a box, chosen or not, and what is in it still takes a click", () => {
  const h = open([asking("aaa")], { cols: 160, rows: 40 });
  for (const chosen of [false, true]) {
    if (chosen) h.card("aaa");
    const lines = h.lines();
    const side = Math.floor(160 * 0.32);
    const left = 160 - side;
    const top = lines.findIndex((line) => line[left] === "╭" && line.endsWith("╮"));
    const bottom = lines.findIndex((line, y) => y > top && line[left] === "╰" && line.endsWith("╯"));
    assert.ok(top >= 0 && bottom > top, h.screen());
    for (const line of lines.slice(top + 1, bottom)) assert.match(line.slice(left), /^│ .* │$/);
    for (const line of lines) assert.ok(visibleWidth(line) <= 160);
  }
  h.click("Later");
  assert.doesNotMatch(h.screen(), /1 of 1 for you/);
});

const sending = async (h: ReturnType<typeof open>, text: string) => { h.type(text); h.press(KEY.enter); h.screen(); };

test("the latest-message line says You → who, as GPUI", async () => {
  const h = open([session("alpha")], { cols: 120 });
  h.card("alpha");
  await sending(h, "go on");
  await h.settle({ status: "accepted", data: {} });
  assert.match(h.screen(), /You → alpha +go on/);
  assert.doesNotMatch(h.screen(), /From you →/);
});

const task = { from: { sessionId: "alpha", label: null }, to: { sessionId: null, label: "scout" }, text: "check the reader of the hub and say what it does wrong", at: 1, subagent: { kind: "task" as const, direction: "to" as const, taskId: "w" } };
const finished = () => session("alpha", { messages: [task], subagents: [subagent("w", { name: "scout", running: false, state: "completed" })] });

test("the recipient menu lists every session and every subagent, as title · place and ↳ name · task", () => {
  const h = open([finished(), session("mute", { capabilities: { sendMessage: false, answerQuestion: false, cancelSubagent: false, abortTurn: false } })], { cols: 120 });
  h.press("\x1bw");
  const screen = h.screen();
  assert.match(screen, /alpha · alpha-repo/);
  assert.match(screen, /mute · mute-repo/);
  assert.match(screen, /↳ Scout · check the reader of the hub and say what…/);
});

test("a message about a finished subagent goes to its session, naming it and its task", () => {
  const h = open([finished()], { cols: 120, rows: 50 });
  h.card("alpha");
  h.click("Scout");
  sending(h, "and then?");
  assert.deepEqual(h.sent.map((s) => s.request), [{ kind: "send_prompt", text: "About your subagent scout (check the reader of the hub and say what it does wrong): and then?" }]);
});

test("Answer goes with the line that says its question still waits", async () => {
  const h = open([asking("alpha", { custom: false })], { cols: 120 });
  h.card("alpha");
  await sending(h, "meanwhile");
  await h.settle({ status: "accepted", data: {} });
  assert.match(h.screen(), /Its question still waits for your answer\.\s+Answer/);
  h.click("Answer");
  assert.doesNotMatch(h.screen(), /Its question still waits/);
  assert.match(h.screen(), /alpha ⌄/);
});

test("a message that came back says for whom and why, with Open session and Put it back", async () => {
  const h = open([session("alpha", { herdr: { paneId: "w1:p1" } }), session("beta")], { cols: 120 });
  h.card("alpha");
  await sending(h, "take this");
  h.press(KEY.esc);
  h.type("something else");
  await h.settle({ status: "rejected", code: "busy", message: "Busy now" });
  const screen = h.screen();
  assert.match(screen, /alpha: .*Busy now/);
  assert.match(screen, /“take this” +Open session +Put it back/);
  h.click("Put it back");
  assert.match(h.screen(), /❯ take this/);
  assert.match(h.screen(), /“something else”/);
});

test("with a card chosen by the keys, Start typing to write to it stands where the totals were", () => {
  const h = open([session("alpha"), session("beta")], { cols: 120 });
  assert.match(h.screen(), /2 working/);
  h.press(KEY.down, KEY.enter);
  assert.match(h.screen(), /Start typing to write to “alpha”\. Esc goes back\./);
  assert.doesNotMatch(h.screen(), /2 working/);
  h.type("a");
  assert.match(h.screen(), /2 working/);
});

test("the close question has GPUI's words", async () => {
  const h = open([busy("alpha")], { cols: 160 });
  h.card("alpha");
  h.click("Close session");
  await h.tick();
  assert.match(h.screen().replace(/\s+/g, " "), /Close “alpha”\? It is working: closing stops what it is doing\. The conversation is kept\./);
  assert.match(h.screen(), /y Close session +n Cancel/);
});

test("About the question shows each part in one line of 96 letters until Show more", () => {
  const risk = `${"word ".repeat(40)}end`;
  const h = open([asking("alpha", { parts: [{ question: "Proceed?", header: null, options: [{ label: "Yes", description: null }], multi: false, custom: true, context: { happening: null, done: null, risk, recommendation: null, ifUnanswered: null } }] })], { cols: 160, rows: 45 });
  h.card("alpha");
  assert.match(h.screen(), /…/);
  assert.doesNotMatch(h.screen(), /word end/);
  h.click("Show more");
  assert.match(h.screen(), /end/);
  assert.match(h.screen(), /Show less/);
});
