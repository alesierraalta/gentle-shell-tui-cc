// T40 UI wiring: failed sessions on cards/totals/panels and subagent details in the subagent panel.
import assert from "node:assert/strict";
import { test } from "node:test";
import { open, session, subagent } from "./harness.ts";

test("card shows failed state and totals line counts N failed", () => {
  const ui = open([
    session("a", { state: "idle", failure: "429 rate limited" }),
    session("b", { state: "idle", failure: "network down" }),
    session("c", { state: "working", failure: "ignored while working" }),
    session("d", { state: "blocked", failure: "ignored while blocked" }),
  ], { cols: 140, rows: 40 });
  const screen = ui.screen();
  assert.match(screen, /2 failed/);
  assert.match(screen, /✗ failed/);
});

test("chosen failed session panel shows failure word and reason", () => {
  const ui = open([
    session("alpha", { state: "idle", failure: "model overloaded, try again later" }),
  ], { cols: 140, rows: 40 });
  ui.screen();
  ui.card("alpha");
  const screen = ui.screen();
  assert.match(screen, /failed/);
  assert.match(screen, /model overloaded, try again later/);
});

test("nobody-chosen panel lists failed sessions, supports click select and all-failed expansion", () => {
  const five = ["s1", "s2", "s3", "s4", "s5"].map((id) => session(id, { state: "idle", failure: `reason-${id}` }));
  const ui = open(five, { cols: 140, rows: 45 });
  const initial = ui.screen();
  assert.match(initial, /5 FAILED/);
  assert.match(initial, /reason-s1/);
  assert.match(initial, /reason-s3/);
  assert.doesNotMatch(initial, /reason-s4/);
  assert.match(initial, /2 more/);

  ui.click("2 more");
  const expanded = ui.screen();
  assert.match(expanded, /reason-s4/);
  assert.match(expanded, /reason-s5/);

  ui.click("reason-s4");
  const chosen = ui.screen();
  assert.match(chosen, /s4/);
  assert.match(chosen, /Write to “s4”/);
});

test("subagent panel renders sections from subagentSections with result toggle", () => {
  const result = Array.from({ length: 20 }, (_, i) => `Result line ${i + 1}`).join("\n");
  const ui = open([
    session("alpha", {
      state: "idle",
      subagents: [
        subagent("t1", {
          name: "worker",
          state: "failed",
          running: false,
          asked: "Inspect the logs",
          step: "grep error.log",
          failure: "timed out reading file",
          result,
        }),
      ],
    }),
  ], { cols: 140, rows: 60 });
  ui.screen();
  ui.card("Worker");
  const shut = ui.screen();
  assert.match(shut, /WHAT IT NEEDS/);
  assert.match(shut, /WHAT “ALPHA” ASKED IT TO DO/);
  assert.match(shut, /Inspect the logs/);
  assert.match(shut, /WHAT IT DID/);
  assert.match(shut, /grep error\.log/);
  assert.match(shut, /WHY IT FAILED/);
  assert.match(shut, /timed out reading file/);
  assert.match(shut, /ITS RESULT/);
  assert.match(shut, /Result line 1/);
  assert.doesNotMatch(shut, /Result line 20/);
  assert.match(shut, /Show all of it/);

  ui.click("Show all of it");
  const expanded = ui.screen();
  assert.match(expanded, /Result line 20/);
  assert.match(expanded, /Show less/);

  ui.click("Show less");
  const folded = ui.screen();
  assert.doesNotMatch(folded, /Result line 20/);
  assert.match(folded, /Show all of it/);
});
