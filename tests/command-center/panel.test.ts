// The panel as the user asked for it: no raw Markdown, short, something to do, only when there is something.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { MessageView } from "../../src/protocol/index.ts";
import { asking, KEY, open, session, subagent } from "./harness.ts";

const said = (text: string): MessageView => ({ from: "agent", to: null, text, at: 1_800_000_000_000 });
const TABLE = "| Chat | What it is doing | Collides with |\n|---|---|---|\n| **alpha** | rewriting the reader of the hub | beta |\n| beta | the same reader | alpha |";
const WORDS = `**Two** chats collide.\n\n${TABLE}\n\nAn unfinished **bold and \`src/**/*.ts\` stays.`;
const choose = (h: ReturnType<typeof open>) => h.press("\t", KEY.enter);
const panelOf = (h: ReturnType<typeof open>) => {
  const lines = h.lines();
  const cols = Math.max(0, ...lines.map((l) => l.length));
  const side = Math.min(64, Math.max(46, Math.floor(cols * 0.32)));
  const start = cols >= 116 ? cols - side + 1 : 0;
  return lines.map((line) => (start > 0 ? line.slice(start) : line));
};

for (const cols of [120, 60]) {
  test(`what a session said is drawn, never as raw Markdown, at ${cols} columns`, () => {
    const h = open([session("aaa", { state: "idle", said: said(WORDS) })], { cols, rows: 60 });
    choose(h);
    if (h.screen().includes("Show all of it")) h.click("Show all of it");
    const screen = h.screen();
    assert.doesNotMatch(screen, /\|---|\*\*(?!\/)/);
    assert.match(screen, /Two/);
    assert.match(screen, /src\/\*\*\/\*\.ts/);
    // Whole words of every cell are there, whatever the width.
    for (const word of ["rewriting", "Collides", "alpha", "beta"]) assert.match(screen, new RegExp(word));
    for (const line of h.lines()) assert.ok(visibleWidth(line) <= cols);
  });
}

test("a question, its options and the to-do show no raw Markdown either", () => {
  const h = open([asking("aaa", { question: "Merge **now**?", options: [{ label: "**Yes**", description: "run `make`" }] })], { cols: 120, rows: 40 });
  choose(h);
  assert.doesNotMatch(panelOf(h).join("\n"), /\*\*|`/);
});

test("what it last said takes twelve lines at most, with Show all of it, and is written once", () => {
  const long = Array.from({ length: 30 }, (_, i) => `- point number ${i + 1}`).join("\n");
  const h = open([session("aaa", { state: "idle", said: said(long), messages: [said(long)] })], { cols: 120, rows: 60 });
  choose(h);
  const screen = stripTerminalSequences(h.screen());
  assert.equal((screen.match(/point number/g) ?? []).length, 12, screen);
  assert.match(screen, /Show all of it/);
  assert.doesNotMatch(screen, /Last message|No session publishes/);
});

const caps = { sendMessage: true, answerQuestion: true, cancelSubagent: true, abortTurn: true, applyProfile: true };
const profiles = { active: "claude", items: [{ name: "claude", model: "m" }] } as never;
for (const [name, state, wanted] of [
  ["works", { state: "working" as const }, [/Open session/, /claude/]],
  ["rests", { state: "idle" as const }, [/Open session/, /claude/]],
] as const) {
  test(`at 120x35 a session that ${name} offers what can be done without scrolling`, () => {
    const h = open([session("aaa", { ...state, capabilities: caps, profiles, said: said("word\n\n".repeat(30)) })], { cols: 120, rows: 35 });
    choose(h);
    for (const words of wanted) assert.match(panelOf(h).join("\n"), words);
  });
}

// As GPUI (view.rs:1371-1383): the answers, then the buttons, in one column that scrolls.
test("at 120x35 a session that asks has its answers first and what can be done under them", () => {
  const about = "because ".repeat(60);
  const question = asking("aaa", { options: [{ label: "Yes", description: about }, { label: "No", description: about }] }).question;
  const h = open([session("aaa", { state: "blocked", question, capabilities: caps, profiles, said: said("word\n\n".repeat(30)) })], { cols: 120, rows: 35 });
  choose(h);
  assert.match(panelOf(h).join("\n"), /Yes/);
  let seen = panelOf(h).join("\n");
  for (let page = 0; page < 4 && !seen.includes("Open session"); page++) { const { x, y } = h.at("because"); h.wheel(x, y, 20); seen = panelOf(h).join("\n"); }
  for (const words of [/Open session/, /Later/, /claude/]) assert.match(seen, words);
  assert.ok(seen.indexOf("No") < seen.indexOf("Open session"));
});

test("a session with nothing to decide shows no subagents and no resources", () => {
  const h = open([session("aaa", { state: "idle", subagents: [subagent("w1")] })], { cols: 120, rows: 50 });
  choose(h);
  assert.doesNotMatch(panelOf(h).join("\n"), /Subagents|Resources/);
});

// view.rs beside-panel, design-system.md:316: the panel stays beside the map.
test("with nobody chosen and nobody waiting the panel stays beside the map", () => {
  const h = open([session("aaa"), session("bbb", { state: "idle" })], { cols: 160, rows: 40 });
  const box = h.lines().find((line) => line.includes("╭─ This computer"))!;
  assert.ok(visibleWidth(box.slice(0, box.indexOf("╮") + 1)) < 160 - 46, box);
  const waits = open([asking("aaa"), session("bbb")], { cols: 160, rows: 40 });
  const waitBox = waits.lines().find((line) => line.includes("╭─ This computer"))!;
  const waitClose = waitBox.slice(0, waitBox.indexOf("╮") + 1);
  assert.ok(visibleWidth(waitClose) < 120, waitClose);
  assert.match(waits.screen(), /1 session needs you/);
});

test("no line under the box speaks for a session that was started, as GPUI has none", async () => {
  const h = open([session("aaa")], { cols: 120, rows: 40 });
  h.type("make the two chats agree");
  h.press(KEY.enter);
  await h.finishStart({ ok: true, tabId: "w1:t2", paneId: "w1:p2" });
  const born = { herdr: { paneId: "w1:p2" }, name: "agree" };
  for (const state of ["working", "idle"] as const) {
    h.update([session("aaa"), session("new", { ...born, state, said: said("On it.") })]);
    assert.doesNotMatch(h.screen(), /took your message|“agree” finished|Open its panel/);
  }
});

test("copying a file of another machine gives its full path", () => {
  const h = open([session("a", { machine: "far", files: ["src/x.ts"] })], { cols: 150, rows: 50 });
  h.screen();
  h.card("a-repo");
  h.click("src/x.ts");
  assert.deepEqual(h.copied, ["/work/a-repo/src/x.ts"]);
});
