// New sessions from the box, as GPUI's main has them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asking, KEY, open, session, subagent } from "./harness.ts";

const sideStart = (cols: number) => (cols >= 116 ? cols - Math.min(64, Math.max(46, Math.floor(cols * 0.32))) + 1 : 0);
const panelOf = (screen: string) => {
  const rows = screen.split("\n");
  const cols = Math.max(0, ...rows.map((l) => l.length));
  const start = sideStart(cols);
  return rows.map((l) => (start > 0 ? l.slice(start) : l)).join("\n");
};

test("each message with nobody chosen starts another session, and nobody stays chosen", async () => {
  const ui = open([session("alpha")]);
  for (const [i, goal] of ["ask what each is doing", "then tell me"].entries()) {
    ui.type(goal);
    ui.hit(KEY.enter);
    await ui.finishStart({ ok: true, tabId: `w1:t${i + 2}`, paneId: `w1:p${i + 2}` });
    assert.match(ui.screen(), /Sent to a new session in here/);
    assert.match(ui.screen(), /New session in here ⌄/);
  }
  assert.deepEqual(ui.started.map((s) => s.text), ["ask what each is doing", "then tell me"]);
});

test("the panel's Close goes back to nobody chosen", () => {
  const ui = open([session("alpha")], { cols: 150 });
  ui.screen();
  ui.card("alpha-repo");
  assert.match(ui.screen(), /alpha ⌄/);
  ui.click("Close");
  assert.match(ui.screen(), /New session in here ⌄/);
});

test("its subagents fold, as GPUI's", () => {
  const ui = open([session("alpha", { state: "blocked", subagents: [subagent("worker")], activeSubagents: 1 })], { cols: 150, rows: 50 });
  ui.screen();
  ui.card("alpha-repo");
  ui.click("Hide its subagents");
  assert.doesNotMatch(panelOf(ui.screen()), /editing/);
  ui.click("Show its subagents");
  assert.match(panelOf(ui.screen()), /editing/);
});

const part = (question: string, labels: string[], extra = {}) => ({ question, header: null, options: labels.map((label) => ({ label, description: null })), multi: false, custom: true, ...extra });

test("a question of several parts is walked one at a time, several marks where it takes them", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const parts = [part("Which parser?", ["old", "new"]), part("Which checks?", ["lint", "types", "tests"], { multi: true })];
  const ui = open([asking("alpha", { parts, ...parts[0] })], { cols: 150, rows: 50 });
  ui.hit("1");
  assert.match(ui.screen(), /Question 1 of 2/);
  assert.doesNotMatch(ui.screen(), /Which checks\?/);
  ui.hit("2", KEY.enter);
  assert.match(ui.screen(), /Question 2 of 2/);
  assert.match(ui.screen(), /Which checks\?/);
  ui.hit("1", KEY.enter, "3", KEY.enter);
  assert.equal((ui.screen().match(/chosen/g) ?? []).length, 2);
  t.mock.timers.tick(1000);
  ui.click("Answer these");
  assert.match(ui.screen(), /Review answers/);
  t.mock.timers.tick(1000);
  ui.click("Send answers ⏎");
  // Until the whole question can be sent from here, nothing is, and it says where it can be answered.
  assert.equal(ui.sent.length, 0);
  assert.match(ui.screen(), /Only its own tab can take this answer\./);
});

test("a profile is applied with two clicks, and one short line says the model did not change", async () => {
  const profiles = { active: "balanced", default: null, items: [{ name: "balanced", about: "usual" }, { name: "deep", about: "slow" }], truncated: false };
  const ui = open([session("alpha", { profiles, capabilities: { sendMessage: true, answerQuestion: false, cancelSubagent: false, abortTurn: true, applyProfile: true } })], { cols: 150, rows: 50 });
  ui.screen();
  ui.card("alpha-repo");
  ui.click("balanced");
  ui.screen();
  ui.click("slow");
  assert.deepEqual(ui.sent.map((s) => s.request), [{ kind: "apply_profile", name: "deep" }]);
  const long = "A very long explanation of everything that was saved for this profile and what was not.";
  await ui.settle({ status: "accepted", data: { status: "applied", notes: [{ text: long }, { text: "\nwriter claude-opus is not in the model catalog; this session keeps its current model." }] } });
  assert.match(ui.screen(), /Profile deep applied, but the model stays gpt-x: writer claude-opus is not in the model catalog/);
  assert.doesNotMatch(ui.screen(), /very long explanation/);
  ui.click("Show all of it");
  assert.match(ui.screen(), /very long explanation/);
});
