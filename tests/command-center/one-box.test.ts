import assert from "node:assert/strict";
import { test } from "node:test";
import { carriedOver, newDrafts } from "../../src/command-center/view.ts";
import { asking, KEY, open, session, subagent, unboxed } from "./harness.ts";

const accepted = { status: "accepted", data: {} } as const;
const TAB = "\t";

test("opens with the field focused and nobody chosen: writing starts a new session, once", async () => {
  const ui = open([session("alpha")]);
  assert.match(ui.screen(), /New session in here: write its first message/);
  assert.match(ui.screen(), /New session in here/);
  ui.type("fix the build");
  ui.hit(KEY.enter, KEY.enter);
  assert.deepEqual(ui.started, [{ cwd: "/work/here", text: "fix the build" }]);
  assert.equal(ui.sent.length, 0);
  assert.doesNotMatch(ui.screen(), /❯ fix the build/);
  assert.match(ui.screen(), /Starting a session in here: “fix the build”/);
  await ui.finishStart({ ok: true, tabId: "w1:t9", paneId: "w1:p9" });
  assert.match(ui.screen(), /Sent to a new session in here/);
  ui.update([session("alpha"), session("beta", { herdr: { paneId: "w1:p9" }, said: { text: "fix the build", at: null } })]);
  assert.doesNotMatch(ui.screen(), /Starting a session in here: “fix the build”/);
  ui.click("Open session");
  assert.deepEqual(ui.asked, ["show w1:t9"]);
});

test("a start that fails gives the text back with why", async () => {
  const ui = open([session("alpha")]);
  ui.type("fix the build");
  ui.hit(KEY.enter);
  await ui.finishStart({ ok: false, unknown: false, why: "pi is not on the PATH" });
  assert.match(ui.screen(), /couldn't start.*still\s+here/s);
  assert.match(ui.screen(), /fix the build/);
});

test("outside Herdr nothing starts, it says so and the text stays", () => {
  const ui = open([session("alpha")], { herdr: false });
  ui.type("fix the build");
  ui.hit(KEY.enter);
  assert.match(ui.screen(), /doesn't run inside Herdr/);
  assert.match(ui.screen(), /fix the build/);
});

test("letters write; none of the old letter keys does anything else", () => {
  const ui = open([asking("alpha")]);
  ui.hit(..."msluotwq?nfpx");
  assert.match(ui.screen(), /msluotwq\?nfpx/);
  assert.equal(ui.state.closed, 0);
  assert.equal(ui.sent.length, 0);
});

test("a card writes to its session; again, or Escape, leaves nobody chosen; the text stays", () => {
  const ui = open([session("alpha"), session("beta")], { cols: 150 });
  ui.type("hello");
  ui.screen();
  ui.card("alpha");
  assert.match(ui.screen(), /alpha ⌄/);
  assert.match(ui.screen(), /hello/);
  ui.card("alpha-repo");
  assert.match(ui.screen(), /New session in here/);
  ui.card("beta-repo");
  assert.match(ui.screen(), /beta ⌄/);
  ui.hit(KEY.esc);
  assert.match(ui.screen(), /New session in here/);
  assert.match(ui.screen(), /hello/);
  ui.hit(KEY.esc);
  assert.equal(ui.state.closed, 1);
});

test("with a text written Tab gives the arrows to the map, and typing gives the keyboard back", () => {
  const ui = open([session("alpha"), session("beta")], { cols: 150 });
  ui.type("ab");
  ui.hit(TAB, KEY.right, KEY.enter);
  assert.match(ui.screen(), /beta ⌄/);
  assert.match(ui.screen(), /Start typing to write to “beta”\. Esc goes back\./);
  ui.hit("c");
  assert.match(ui.screen(), /abc/);
});

test("an empty field gives the arrows to the map", () => {
  const ui = open([session("alpha"), session("beta")], { cols: 150 });
  ui.hit(KEY.right, KEY.enter);
  assert.match(ui.screen(), /beta ⌄/);
});

test("a chosen session gets the message, once", async () => {
  const ui = open([session("alpha")]);
  ui.screen();
  ui.card("alpha-repo");
  assert.match(ui.screen(), /Write to “alpha”/);
  ui.type("status?");
  ui.hit(KEY.enter, KEY.enter);
  assert.deepEqual(ui.sent.map((s) => s.request), [{ kind: "send_prompt", text: "status?" }]);
  await ui.settle(accepted);
  assert.match(ui.screen(), /Sent to “alpha”/);
  assert.match(ui.screen(), /alpha ⌄/);
});

test("a session that asks is answered in the user's own words", async () => {
  const ui = open([asking("alpha")]);
  ui.hit("1");
  assert.match(ui.screen(), /1 of 1 for you/);
  ui.hit(KEY.esc);
  ui.screen();
  ui.card("alpha-repo");
  assert.match(ui.screen(), /Answer “alpha” in your own words/);
  ui.type("do both");
  ui.hit(KEY.enter, KEY.enter);
  assert.deepEqual(ui.sent.map((s) => s.request), [{ kind: "answer_question", toolCallId: "call-1", text: "do both" }]);
});

test("a number focuses an option and Enter sends it, once", () => {
  const ui = open([asking("alpha")]);
  ui.hit("1", "2");
  assert.equal(ui.sent.length, 0);
  ui.hit(KEY.enter, KEY.enter);
  assert.deepEqual(ui.sent.map((s) => s.request), [{ kind: "answer_question", toolCallId: "call-1", option: 1 }]);
});

test("a click on an option answers it, once", () => {
  const ui = open([asking("alpha")], { cols: 150 });
  ui.hit("1");
  const { x, y } = ui.at("stop here");
  ui.clickAt(x, y);
  ui.screen();
  ui.clickAt(x, y);
  assert.deepEqual(ui.sent.map((s) => s.request), [{ kind: "answer_question", toolCallId: "call-1", option: 1 }]);
});

test("with text in the field a number is text", () => {
  const ui = open([asking("alpha")]);
  ui.type("room 1");
  assert.match(ui.screen(), /room 1/);
  assert.doesNotMatch(ui.screen(), /1 of 1 for you/);
});

test("a question that arrives under a written message is not answered by that Enter", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const ui = open([session("alpha")]);
  ui.screen();
  ui.card("alpha-repo");
  ui.type("go on");
  ui.update([asking("alpha")]);
  ui.hit(KEY.enter, KEY.enter);
  assert.equal(ui.sent.length, 0);
  assert.match(ui.screen(), /It has a question for you now/);
  ui.click("See what it asks now");
  t.mock.timers.tick(1000);
  ui.hit(KEY.enter);
  assert.deepEqual(ui.sent.map((s) => s.request), [{ kind: "answer_question", toolCallId: "call-1", text: "go on" }]);
});

test("a refused message comes back to the field", async () => {
  const ui = open([session("alpha")]);
  ui.screen();
  ui.card("alpha-repo");
  ui.type("status?");
  ui.hit(KEY.enter);
  await ui.settle({ status: "rejected", code: "no", message: "not signed in" });
  assert.match(ui.screen(), /status\?/);
  assert.match(ui.screen(), /not signed in/);
});

test("drafts the installed version kept survive a reload: one goes to the field with its recipient", () => {
  const input = (value: string) => ({ getValue: () => value, setValue: () => {} });
  const kept = { composers: new Map([["message:alpha", { kind: "message", sessionId: "alpha", name: "alpha", question: null, row: 0, input: input("half written"), sending: false }]]) };
  const ui = open([session("alpha")], { drafts: carriedOver(kept as never, "pc") });
  assert.match(ui.screen(), /half written/);
  assert.match(ui.screen(), /alpha ⌄/);
});

test("several kept drafts are each offered back", () => {
  const input = (value: string) => ({ getValue: () => value, setValue: () => {} });
  const composer = (id: string, text: string) => [`message:${id}`, { kind: "message", sessionId: id, name: id, question: null, row: 0, input: input(text), sending: false }] as const;
  const kept = { composers: new Map([composer("alpha", "first text"), composer("beta", "second text")]) };
  const ui = open([session("alpha"), session("beta")], { drafts: carriedOver(kept as never, "pc") });
  assert.match(ui.screen(), /New session in here/);
  assert.match(ui.screen(), /Not sent to alpha: “first text”.*Put it back/);
  assert.match(ui.screen(), /Not sent to beta: “second text”/);
  ui.click("Put it back");
  assert.match(ui.screen(), /alpha ⌄/);
  assert.match(ui.screen(), /first text/);
});

test("reopening with an empty field has nobody chosen; with a text, its recipient", () => {
  const drafts = newDrafts();
  const first = open([session("alpha")], { drafts });
  first.screen();
  first.card("alpha-repo");
  first.center.dispose();
  const second = open([session("alpha")], { drafts });
  assert.match(second.screen(), /New session in here/);
  second.card("alpha-repo");
  second.type("later");
  second.center.dispose();
  assert.match(open([session("alpha")], { drafts }).screen(), /alpha ⌄/);
});

test("from a chosen session, the recipient's list goes back to a new session where cc was opened", () => {
  const ui = open([session("alpha")]);
  ui.screen();
  ui.card("alpha-repo");
  ui.click("alpha ⌄");
  ui.click("New session in here");
  ui.type("go");
  ui.hit(KEY.enter);
  assert.deepEqual(ui.started, [{ cwd: "/work/here", text: "go" }]);
});

test("the panel shows state, to-do, last words, subagents, and no chat or facts", () => {
  const ui = open([session("alpha", {
    said: { text: "The tests pass.", at: 1 },
    tasks: { items: [{ id: 1, title: "find it", state: "done", note: null }, { id: 2, title: "agree", state: "blocked", note: "Protocol schema" }], done: 1, total: 2, open: 1, current: null },
    subagents: [subagent("worker")], activeSubagents: 1,
    messages: [{ from: "user", to: null, text: "please do it", at: 1 }] as never,
  })], { cols: 150, rows: 50 });
  ui.screen();
  ui.card("alpha-repo");
  const screen = ui.screen();
  for (const words of ["Context", "Close", "Open session", "WHAT IT LAST SAID", "The tests pass.", "ITS TO-DO", "1 of 2", "Waits for: Protocol schema"]) assert.ok(screen.includes(words), words);
  assert.ok(screen.includes("SUBAGENTS"));
  for (const words of ["please do it", "Messages", "Exchanged", "folder", "cost", "context"]) assert.ok(!panelOf(screen.replace("Context", "")).includes(words), words);
});

test("Open session brings the pane to the front and closes", async () => {
  const ui = open([session("alpha", { herdr: { paneId: "w1:p4" } })]);
  ui.screen();
  ui.card("alpha-repo");
  ui.click("Open session");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(ui.asked, ["focus here w1:p4 1"]);
  assert.equal(ui.state.closed, 1);
});

test("Open session on an unverified pane says where it is instead", async () => {
  const ui = open([session("alpha", { herdr: { paneId: "w1:p4" } })], { focus: "not-that-session" });
  ui.screen();
  ui.card("alpha-repo");
  ui.click("Open session");
  await new Promise((r) => setImmediate(r));
  assert.match(ui.screen(), /It is open in \/work\/alpha-repo/);
  assert.equal(ui.state.closed, 0);
});

test("Open session on the own session only closes", () => {
  const ui = open([session("alpha")], { current: "alpha" });
  ui.screen();
  ui.card("alpha-repo");
  ui.click("Open session");
  assert.equal(ui.state.closed, 1);
  assert.deepEqual(ui.asked, []);
});

const sideStart = (cols: number) => (cols >= 116 ? cols - Math.min(64, Math.max(46, Math.floor(cols * 0.32))) + 1 : 0);
const panelLines = (screen: string) => {
  const rows = screen.split("\n");
  const cols = Math.max(0, ...rows.map((l) => l.length));
  const start = sideStart(cols);
  return rows.map((l) => (start > 0 ? unboxed(l.slice(start)) : l));
};
const panelOf = (screen: string) => panelLines(screen).join("\n");

test("what it last said is Markdown: no marks, code and tables clipped at the edge, never wrapped", () => {
  const long = `┌${"─".repeat(120)}┐`;
  const text = `## Result\n\nIt is **done**.\n\n\`\`\`\n${long}\n  kept  spaces\n\`\`\`\n\n| name | ${"x".repeat(90)} |\n|---|---|\n| a | b |`;
  const ui = open([session("alpha", { said: { text, at: 1 } })], { cols: 150, rows: 50 });
  ui.screen();
  ui.card("alpha-repo");
  const panel = panelOf(ui.screen()).split("\n").slice(6).join("\n");
  assert.match(panel, /Result/);
  assert.match(panel, /It is done\./);
  assert.match(panel, /  kept  spaces/);
  assert.doesNotMatch(panel, /\*\*|```|## /);
  // One row for the long box line and none for its overflow.
  assert.equal(panel.split("\n").filter((l) => /─{10}/.test(l) && !/[┬┼┴]/.test(l)).length, 1);
});

test("twelve lines of it, the rest on demand", () => {
  const ui = open([session("alpha", { said: { text: Array.from({ length: 20 }, (_, i) => `line ${i + 1}.`).join("\n\n"), at: 1 } })], { cols: 150, rows: 60 });
  ui.screen();
  ui.card("alpha-repo");
  assert.doesNotMatch(ui.screen(), /line 9\./);
  ui.click("Show all of it");
  assert.match(ui.screen(), /line 20\./);
});

const profiles = { active: "balanced", default: null, items: [{ name: "balanced", about: "usual" }, { name: "deep", about: "slow" }], truncated: false };

test("the panel's profile button says the profile in use and opens the list", () => {
  const ui = open([session("alpha", { profiles, capabilities: { sendMessage: true, answerQuestion: false, cancelSubagent: false, abortTurn: true, applyProfile: true } as never })], { cols: 150 });
  ui.screen();
  ui.card("alpha-repo");
  assert.match(panelOf(ui.screen()), /Open session.*balanced/s);
  ui.click("balanced");
  assert.match(ui.screen(), /Profile of/);
});

test("See all on the first line of the panel is a button", () => {
  const ui = open([asking("alpha"), asking("beta")], { cols: 150 });
  ui.hit("1");
  ui.click("See all 2");
  assert.match(ui.screen(), /2 sessions need you/);
  assert.match(ui.screen(), /New session in here/);
});

test("on a narrow screen the panel's buttons wrap and none is dropped", () => {
  const ui = open([session("alpha", { profiles: { ...profiles, active: "a-rather-long-profile-name" }, capabilities: { sendMessage: true, answerQuestion: false, cancelSubagent: false, abortTurn: true, applyProfile: true } as never })], { cols: 40 });
  ui.screen();
  ui.card("alpha-repo");
  for (const words of ["Open session", "a-rather-long-profile-name"]) assert.ok(ui.screen().includes(words), words);
});

test("an action that may have run is never called not sent, nor put back by itself", async () => {
  const ui = open([session("alpha")]);
  ui.screen();
  ui.card("alpha-repo");
  ui.type("deploy");
  ui.hit(KEY.enter);
  await ui.settle({ status: "timeout", retracted: false });
  assert.match(ui.screen(), /may have arrived/);
  assert.match(ui.screen(), /May have arrived at alpha: “deploy”/);
  assert.doesNotMatch(ui.screen(), /Not sent/);
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 1);
  ui.click("Write it again");
  assert.match(ui.screen(), /❯ deploy/);
});

test("Enter sends nothing until a frame has shown the text and who it is for", () => {
  const ui = open([session("alpha")]);
  ui.screen();
  ui.card("alpha-repo");
  ui.screen();
  for (const char of "now") ui.center.handleInput(char);
  ui.press(KEY.enter);
  assert.equal(ui.sent.length, 0);
  ui.screen();
  ui.press(KEY.enter);
  assert.equal(ui.sent.length, 1);
});

test("a text written for a session that ended goes to nobody else unless the user chooses", () => {
  const ui = open([session("alpha"), session("beta")]);
  ui.screen();
  ui.card("alpha-repo");
  ui.type("for alpha only");
  ui.update([session("beta")]);
  ui.hit(KEY.enter, KEY.enter);
  assert.equal(ui.sent.length + ui.started.length, 0);
  assert.match(ui.screen(), /alpha — This session closed\./);
  assert.match(ui.screen(), /for alpha only/);
  ui.hit(KEY.esc);
  assert.match(ui.screen(), /“alpha” closed\.\s+What is written would now start a new\s+session\./);
});

test("the box names the machine and the session, whole, down to 40x12", () => {
  const twin = (machine: string) => asking("s1-" + machine, {});
  const sessions = ["pc", "a-machine-with-a-long-name"].map((machine) => ({ ...twin(machine), id: "s1", name: "deploy the service", machine, project: { cwd: "/w/app", branch: "main", dirty: 0 } }));
  const ui = open(sessions, { cols: 40, rows: 12 });
  ui.hit("2");
  const top = ui.screen().split("\n").slice(0, 6).join(" ").replace(/\s+/g, " ");
  assert.match(top, /deploy the service.*⌄/);
  ui.hit("1", KEY.enter);
  if (ui.sent.length) {
    const machine = ui.sent[0]!.target.machine!;
    assert.ok(machine === "pc" || top.includes(machine), top);
  }
});

test("Open session on another machine says how to get there", async () => {
  const ui = open([session("alpha", { machine: "laptop", herdr: { paneId: "w1:p4" } })], { focus: "no-machine", cols: 150 });
  ui.screen();
  ui.card("alpha-repo");
  ui.click("Open session");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(ui.asked, ["focus laptop w1:p4 1"]);
  assert.match(ui.screen(), /on laptop, in \/work\/alpha-repo, in Herdr pane w1:p4/);
});
