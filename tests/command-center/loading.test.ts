// A session that ended, or was closed from here, can be started again from its own file (T35b, L126).
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { open, session } from "./harness.ts";

const UNDO = 5 * 60_000;
const alpha = (overrides: Parameters<typeof session>[1] = {}) => session("alpha", { state: "idle", herdr: { paneId: "w1:p1" }, pid: 41, ...overrides });
const beta = () => session("beta", { state: "idle" });
const file = (id: string) => `/sessions/${id}.jsonl`;

function ended(t: TestContext, options: Parameters<typeof open>[1] = {}, overrides: Parameters<typeof session>[1] = {}) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  const ui = open([alpha(overrides), beta()], { cols: 150, rows: 50, file, ...options });
  ui.screen();
  ui.card("alpha-repo");
  ui.update([beta()]);
  t.mock.timers.tick(1000);
  return ui;
}

test("an ended session restarts from its own file, once until it publishes itself", async (t) => {
  const ui = ended(t);
  ui.click("Restart");
  assert.deepEqual(ui.resumed, [{ cwd: "/work/alpha-repo", file: "/sessions/alpha.jsonl", live: ["beta"] }]);
  assert.match(ui.screen(), /Loading session…/);
  assert.doesNotMatch(ui.screen(), /Restart/);
  await ui.finishResume({ ok: true, tabId: "w1:t2", paneId: "w1:p2" });
  assert.match(ui.screen(), /Loading session…/);
  ui.update([alpha({ herdr: { paneId: "w1:p2" } }), beta()]);
  assert.doesNotMatch(ui.screen(), /Loading session…|This session closed/);
});

test("a failure is said in the reference's words and it can be tried again", async (t) => {
  const ui = ended(t);
  ui.click("Restart");
  await ui.finishResume({ ok: false, unknown: false, why: "gentle-shell is not on the PATH" });
  assert.match(ui.screen(), /Its tab couldn't open\. gentle-shell is not on the PATH/);
  t.mock.timers.tick(1000);
  ui.click("Try again");
  assert.equal(ui.resumed.length, 2);
});

test("a tab that goes before the session publishes itself can be tried again", async (t) => {
  const ui = ended(t, { pane: () => "gone" });
  ui.click("Restart");
  await ui.finishResume({ ok: true, tabId: "w1:t2", paneId: "w1:p2" });
  t.mock.timers.tick(2000);
  await ui.tick();
  await ui.tick();
  assert.match(ui.screen(), /Its tab couldn't open\./);
  assert.match(ui.screen(), /Try again/);
});

test("one closed from here offers Load session", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  const ui = open([alpha(), beta()], { cols: 150, rows: 50, file });
  ui.screen();
  ui.card("alpha-repo");
  t.mock.timers.tick(1000);
  ui.click("Close session");
  await ui.tick();
  t.mock.timers.tick(UNDO);
  await ui.tick();
  await ui.finishClose("closed");
  ui.update([beta()]);
  assert.match(ui.screen(), /“alpha” is closed +Load session/);
  t.mock.timers.tick(1000);
  ui.click("Load session");
  assert.deepEqual(ui.resumed, [{ cwd: "/work/alpha-repo", file: "/sessions/alpha.jsonl", live: ["beta"] }]);
  assert.match(ui.screen(), /Loading session… “alpha”/);
});

test("nothing is offered while a live session has that id", (t) => {
  const ui = ended(t);
  ui.update([beta(), alpha({ machine: "laptop" })]);
  assert.match(ui.screen(), /This session closed\./);
  assert.doesNotMatch(ui.screen(), /Restart|Load session/);
});

test("nothing is offered without its file", (t) => {
  const ui = ended(t, { file: () => null });
  assert.match(ui.screen(), /This session closed\./);
  assert.doesNotMatch(ui.screen(), /Restart|Load session/);
});

test("a session of another machine says why it can't be started from here", (t) => {
  const ui = ended(t, {}, { machine: "laptop" });
  assert.match(ui.screen(), /It ran on laptop: start it again from there\./);
  assert.doesNotMatch(ui.screen(), /Restart|Load session/);
});

test("an unknown resume result does not offer Try again or relaunch on the same file", async (t) => {
  const ui = ended(t);
  ui.click("Restart");
  await ui.finishResume({ ok: false, unknown: true, why: "no answer" });
  assert.match(ui.screen(), /Herdr didn't say whether it started/);
  assert.doesNotMatch(ui.screen(), /Try again/);
  assert.equal(ui.resumed.length, 1);
  // Once the session publishes itself, the unknown launch entry is cleared.
  ui.update([alpha({ herdr: { paneId: "w1:p2" } }), beta()]);
  assert.doesNotMatch(ui.screen(), /Herdr didn't say whether it started/);
});
