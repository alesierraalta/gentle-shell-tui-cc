// Close session from the panel: it asks when it cuts something short, and the undo is a wait (T35b, L126).
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { newDrafts } from "../../src/command-center/view.ts";
import { open, question, session, subagent } from "./harness.ts";

const UNDO = 5 * 60_000;
const quiet = (overrides: Parameters<typeof session>[1] = {}) => session("alpha", { state: "idle", herdr: { paneId: "w1:p1" }, pid: 41, ...overrides });
const beta = () => session("beta", { state: "idle" });

async function panel(t: TestContext, sessions = [quiet(), beta()], options: Parameters<typeof open>[1] = {}) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  const ui = open(sessions, { cols: 150, rows: 50, ...options });
  ui.screen();
  ui.card("alpha-repo");
  t.mock.timers.tick(1000);
  return ui;
}
const close = async (ui: ReturnType<typeof open>) => { ui.click("Close session"); await ui.tick(); await ui.tick(); ui.screen(); };
const wait = async (ui: ReturnType<typeof open>, t: TestContext, ms = UNDO) => { t.mock.timers.tick(ms); await ui.tick(); await ui.tick(); };
const yes = async (ui: ReturnType<typeof open>, t: TestContext) => { t.mock.timers.tick(700); ui.hit("y"); await ui.tick(); };

test("a quiet session closes without asking: its card goes, and the pane is closed only after 5 minutes", async (t) => {
  const ui = await panel(t);
  await close(ui);
  assert.match(ui.screen(), /Closed “alpha” +Undo/);
  assert.doesNotMatch(ui.screen(), /alpha-repo/);
  await wait(ui, t, UNDO - 1000);
  assert.equal(ui.closed.length, 0);
  await wait(ui, t, 1000);
  assert.deepEqual(ui.closed, [{ paneId: "w1:p1", pid: 41, machine: null }]);
  await ui.finishClose("closed");
  assert.match(ui.screen(), /“alpha” is closed/);
});

test("Undo brings the card back and nothing is closed", async (t) => {
  const ui = await panel(t);
  await close(ui);
  ui.click("Undo");
  assert.match(ui.screen(), /alpha-repo/);
  await wait(ui, t, UNDO * 2);
  assert.equal(ui.closed.length, 0);
});

for (const [name, sessions, words] of [
  ["works", [quiet({ state: "working" })], /It is working: closing stops what it is doing\./],
  ["has subagents running", [quiet({ subagents: [subagent("worker")], activeSubagents: 1 })], /Its subagents are working: closing stops them too\./],
  ["waits for an answer", [quiet({ state: "blocked", question: question() })], /It waits for your answer\./],
] as const) {
  test(`it asks first when the session ${name}, and a late or early yes does not close`, async (t) => {
    const ui = await panel(t, [...sessions, beta()]);
    await close(ui);
    assert.match(ui.screen(), words);
    assert.match(ui.screen(), /Close “alpha”\?/);
    ui.hit("y");
    await wait(ui, t);
    assert.equal(ui.closed.length, 0);
    assert.doesNotMatch(ui.screen(), /Closed “alpha”/);
  });
}

test("a yes after the question has been on screen closes it", async (t) => {
  const ui = await panel(t, [quiet({ state: "working" }), beta()]);
  await close(ui);
  await yes(ui, t);
  assert.match(ui.screen(), /Closed “alpha” +Undo/);
});

test("it asks when a text of yours is unsent, and the text does not move to a new session", async (t) => {
  const ui = await panel(t);
  ui.type("half a thought");
  await close(ui);
  assert.match(ui.screen(), /A message still waits for it: closing doesn't send it\./);
  await yes(ui, t);
  assert.match(ui.screen(), /Closed “alpha”/);
  assert.match(ui.screen(), /Not sent to alpha: “half a thought”/);
  assert.match(ui.screen(), /New session in here: write/);
});

test("a shell the user started Pi in closes too, and the question says so", async (t) => {
  const ui = await panel(t, undefined, { inspect: "shell" });
  await close(ui);
  assert.match(ui.screen(), /Its terminal, and whatever runs there, closes too\./);
  await wait(ui, t);
  assert.equal(ui.closed.length, 0);
});

test("a pane that can't be made sure to be its own is not closed", async (t) => {
  const ui = await panel(t, undefined, { inspect: "not-that-session" });
  await close(ui);
  assert.match(ui.screen(), /“alpha” didn't close: its Herdr pane could not be made sure to be this session's/);
  await wait(ui, t);
  assert.equal(ui.closed.length, 0);
});

for (const [result, words] of [
  ["may-have-closed", /It isn't known whether “alpha” closed: Herdr didn't say\./],
  ["unavailable", /“alpha” didn't close\. It is still here\./],
  ["not-that-session", /could not be made sure to be this session's/],
  ["no-machine", /“alpha” didn't close: no saved Herdr machine/],
] as const) {
  test(`${result} is said in plain words and the card comes back`, async (t) => {
    const ui = await panel(t);
    await close(ui);
    await wait(ui, t);
    await ui.finishClose(result);
    assert.match(ui.screen(), words);
    assert.match(ui.screen(), /alpha-repo/);
  });
}

test("it starting to work during the wait keeps it open", async (t) => {
  const ui = await panel(t);
  await close(ui);
  ui.update([quiet({ state: "working" }), beta()]);
  assert.match(ui.screen(), /“alpha” didn't close: it is working again\. It is still here\./);
  await wait(ui, t);
  assert.equal(ui.closed.length, 0);
});

test("only a session with a Herdr pane offers it, and never the one this Pi runs", async (t) => {
  const ui = await panel(t, [quiet({ herdr: null }), beta()]);
  assert.doesNotMatch(ui.screen(), /Close session/);
  const own = open([quiet({ turns: 1 })], { cols: 150, rows: 50, current: "alpha" });
  own.screen();
  own.card("alpha-repo");
  assert.doesNotMatch(own.screen(), /Close session/);
});

test("a double click closes nothing", async (t) => {
  const ui = await panel(t);
  ui.click("Close session", 2);
  await ui.tick();
  assert.doesNotMatch(ui.screen(), /Closed “alpha”/);
});

test("leaving cc keeps the wait, and says when it closes", async (t) => {
  const drafts = newDrafts();
  const ui = await panel(t, undefined, { drafts });
  await close(ui);
  const told: string[] = [];
  ui.center.dispose();
  const launch = [...drafts.launches!.all.values()][0]!;
  launch.close!.now = () => quiet();
  drafts.launches!.notify = (text) => told.push(text);
  await wait(ui, t);
  assert.equal(ui.closed.length, 1);
  await ui.finishClose("closed");
  assert.match(told.join("\n"), /“alpha” is closed/);
});

test("quitting Pi during the wait closes it then, and says so", async (t) => {
  const drafts = newDrafts();
  const ui = await panel(t, undefined, { drafts });
  await close(ui);
  const finished = drafts.launches!.finish();
  await ui.tick();
  await ui.finishClose("closed");
  assert.deepEqual(await finished, ["“alpha” is closed"]);
  await wait(ui, t);
  assert.equal(ui.closed.length, 1);
});

test("a yes pressed again and again never closes it", async (t) => {
  const ui = await panel(t, [quiet({ state: "working" }), beta()]);
  await close(ui);
  for (let i = 0; i < 5; i++) {
    ui.hit("y");
    t.mock.timers.tick(400);
  }
  assert.doesNotMatch(ui.screen(), /Closed “alpha”/);
});

test("alt+j takes the close back from the keyboard", async (t) => {
  const ui = await panel(t);
  await close(ui);
  ui.hit("\x1bj");
  await wait(ui, t);
  assert.equal(ui.closed.length, 0);
  assert.match(ui.screen(), /alpha ⌄/);
});

test("does not close blind when session state cannot be verified", async (t) => {
  const drafts = newDrafts();
  const ui = await panel(t, undefined, { drafts });
  await close(ui);
  const launch = [...drafts.launches!.all.values()][0]!;
  launch.close!.now = () => undefined;
  await wait(ui, t);
  assert.equal(ui.closed.length, 0);
  assert.match(ui.screen(), /“alpha” didn't close: it could not be checked\. It is still here\./);
});

test("cancels a waiting close when a working session goes idle and starts working again", async (t) => {
  const ui = await panel(t, [quiet({ state: "working" }), beta()]);
  await close(ui);
  await yes(ui, t);
  ui.update([quiet({ state: "idle" }), beta()]);
  ui.update([quiet({ state: "working" }), beta()]);
  assert.match(ui.screen(), /“alpha” didn't close: it is working again\. It is still here\./);
  await wait(ui, t);
  assert.equal(ui.closed.length, 0);
});

test("two sessions that close while cc is not open are both said", async (t) => {
  const drafts = newDrafts();
  const gamma = () => session("gamma", { state: "idle", herdr: { paneId: "w1:p2" }, pid: 42 });
  const ui = await panel(t, [quiet(), gamma()], { drafts });
  await close(ui);
  ui.card("gamma-repo");
  t.mock.timers.tick(1000);
  await close(ui);
  const told: string[] = [];
  ui.center.dispose();
  for (const launch of drafts.launches!.all.values()) launch.close!.now = () => (launch.name === "alpha" ? quiet() : gamma());
  drafts.launches!.notify = (text) => told.push(text);
  await wait(ui, t);
  await ui.finishClose("closed", 0);
  await ui.finishClose("closed", 1);
  assert.equal(told.at(-1), "“alpha” is closed\n“gamma” is closed");
});
