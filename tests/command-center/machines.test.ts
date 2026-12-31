// The Command Center with several machines (S9), through keys, clicks and rendered lines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Input, visibleWidth } from "@earendil-works/pi-tui";
import { carriedOver, newDrafts } from "../../src/command-center/view.ts";
import { asking, KEY, open, question, session } from "./harness.ts";
import { FOUR, lost, machine, off, on, thirty } from "./fleet-fixtures.ts";

const key = (machine: string, id: string) => JSON.stringify([machine, id]);
const twins = () => [on("pc", "same", { name: "twin" }), on("laptop", "same", { name: "twin" })];

test("one box per machine, this one first and then by name, with its state and count", () => {
  const h = open([on("pc", "a"), on("server-b", "b"), lost("box-d", "c")], { machines: FOUR(), cols: 150, rows: 40 });
  const screen = h.screen();
  const at = (pattern: RegExp) => { const found = pattern.exec(screen); assert.ok(found, `${pattern}\n${screen}`); return found.index; };
  // GPUI core command_center.rs:651-654 orders by name; map.rs:343,1778 words a lost machine and its sessions.
  const order = [at(/This computer .*1 session/), at(/╭─ box-d\s+1 session · not reachable/), at(/╭─ laptop\s+0 sessions /), at(/╭─ server-b\s+1 session /)];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(screen, /3 sessions · 3 machines/);
  // Not opened takes card room after the idle ones (core command_center.rs:478-485).
  assert.match(screen, /c-repo · ○ not reachable/);
});

test("a machine that is connecting, incompatible or never seen is told in words", () => {
  const h = open([on("pc", "a")], { cols: 150, rows: 40, machines: [machine("pc"), machine("laptop", { status: "connecting" }),
    machine("server-b", { status: "incompatible", since: 1, reason: "it speaks protocol version 9, this side 1" }),
    machine("box-d", { status: "offline", since: Date.now(), reason: "no answer for 30 s" })] });
  const screen = h.screen();
  assert.match(screen, /laptop\s+0 sessions · connecting…/);
  // GPUI map.rs:1776-1779: the head says only that it is not reachable.
  assert.match(screen, /server-b\s+0 sessions · not reachable/);
  assert.doesNotMatch(screen, /incompatible version|protocol version/);
  assert.match(screen, /box-d\s+0 sessions · not reachable/);
});

test("an empty box can be reached by the arrows alone at 80x24", () => {
  const h = open([on("pc", "a")], { machines: FOUR(), cols: 80, rows: 24 });
  h.lines();
  h.press(KEY.down, KEY.down, KEY.down);
  assert.match(h.screen(), /box-d\s+0 sessions · not reachable/);
});

test("an unreachable machine keeps its sessions, offers no action and says why", () => {
  const h = open([on("pc", "a"), lost("box-d", "old", { question: question(), state: "blocked" })], { machines: FOUR(), cols: 150, rows: 40 });
  // A card with room for it, never one that needs you (core command_center.rs:478-485).
  assert.match(h.screen(), /old-repo · ○ not reachable/);
  assert.doesNotMatch(h.screen(), /[0-9] needs? you/);
  h.click("old-repo");
  const screen = h.screen();
  assert.match(screen, /Its machine is out of reach\./);
  assert.match(screen, /box-d · /);
  assert.doesNotMatch(screen, /Stop|Later alt\+r/);
  h.press("1", KEY.enter);
  h.type("hello");
  h.press(KEY.enter);
  assert.match(h.screen(), /box-d is not reachable\. Nothing was sent; your text is still here\./);
  assert.equal(h.sent.length, 0);
});

test("the same id on two machines: the message goes to the one chosen, and only that draft keeps it", async () => {
  const h = open(twins(), { machines: [machine("pc"), machine("laptop")], cols: 150, rows: 40 });
  h.press(KEY.down, KEY.down, KEY.enter);
  h.type("hello");
  h.lines();
  h.press(KEY.enter);
  assert.deepEqual([h.sent[0]!.target.machine, h.sent[0]!.target.id], ["laptop", "same"]);
  await h.settle({ status: "accepted", data: {} });
  h.press(KEY.up, KEY.enter);
  assert.doesNotMatch(h.screen().replace(/You → .*/g, ""), /hello/);
});

test("the same id on two machines: drafts, put-off, finished and the current mark stay apart", () => {
  const drafts = newDrafts();
  const fleet = [on("pc", "same", { name: "twin", state: "idle" }), asking("same", {})].slice(0, 1);
  const h = open([...fleet, on("laptop", "same", { name: "twin", state: "blocked", question: question(), capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: false } })],
    { machines: [machine("pc"), machine("laptop")], drafts, current: "same", cols: 150, rows: 40 });
  h.press("\x1be", "\x1br");
  assert.deepEqual([...drafts.later.keys()], [key("laptop", "same")]);
  h.update([on("pc", "same", { name: "twin", state: "idle" }), on("laptop", "same", { name: "twin", state: "working" })]);
  h.update([on("pc", "same", { name: "twin", state: "idle" }), on("laptop", "same", { name: "twin", state: "idle" })]);
  assert.deepEqual([...drafts.finished].filter(([, state]) => state === "unseen").map(([id]) => id), [key("laptop", "same")]);
});

test("drafts, put-off and finished kept without a machine survive into this version", () => {
  const input = new Input({ prompt: "❯ " });
  input.setValue("PRECIOUS");
  const kept = carriedOver({
    composers: new Map([["message:web", { kind: "message" as const, sessionId: "web", name: "web", input, sending: false }]]),
    later: new Map([["web", "[null,null]"]]), finished: new Map([["web", "unseen" as const]]),
  }, "pc");
  assert.deepEqual([[...kept.later.keys()], [...kept.finished.keys()]], [[key("pc", "web")], [key("pc", "web")]]);
  assert.deepEqual([...carriedOver(kept, "pc").later.keys()], [key("pc", "web")]);
  const h = open([on("laptop", "web"), on("pc", "web")], { drafts: kept, machines: [machine("pc"), machine("laptop")], cols: 150, rows: 40 });
  // Restored for the session of this machine, never its namesake: Enter alone says to whom it goes.
  assert.match(h.screen(), /PRECIOUS/);
  h.press(KEY.enter);
  assert.deepEqual(h.sent.map((s) => [s.target.machine, s.target.id]), [["pc", "web"]]);
});

test("a draft for a machine still connecting is not offered to another session", () => {
  const drafts = newDrafts();
  const first = open([on("pc", "a"), on("laptop", "b")], { drafts, machines: [machine("pc"), machine("laptop")] });
  first.press(KEY.down, KEY.down, KEY.enter);
  first.type("for b");
  first.center.dispose();
  const again = open([on("pc", "a")], { drafts, machines: [machine("pc"), machine("laptop", { status: "connecting" })] });
  assert.match(again.screen(), /b — Its machine is out of reach\./);
  again.press(KEY.enter);
  assert.equal(again.sent.length + again.started.length, 0);
  assert.match(again.screen(), /b — Its machine is out of reach\./);
});

test("a machine that drops between the drawn frame and Enter gets nothing, and the draft stays", () => {
  const h = open([on("pc", "a"), on("laptop", "b")], { machines: [machine("pc"), machine("laptop")], cols: 150, rows: 40 });
  h.press(KEY.down, KEY.down, KEY.enter);
  h.type("keep me");
  h.lines();
  h.publishQuietly([on("pc", "a"), lost("laptop", "b")], [machine("pc"), off("laptop", 0)]);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /Nothing was sent; your text is still here/);
  assert.match(h.screen(), /keep me/);
});

test("an action whose machine went away is said as maybe run, and is not sent again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = open([on("laptop", "b")], { machines: [machine("pc"), machine("laptop")], cols: 150, rows: 40 });
  h.press(KEY.down, KEY.enter);
  h.type("go on");
  t.mock.timers.tick(1000);
  h.press(KEY.enter);
  await h.settle({ status: "timeout", retracted: false });
  assert.match(h.screen(), /it may have arrived/);
  h.update([lost("laptop", "b")], [machine("pc"), off("laptop", 0)]);
  h.update([on("laptop", "b")], [machine("pc"), machine("laptop")]);
  assert.equal(h.sent.length, 1);
});

test("a machine that comes, floods or goes keeps the selection, the scroll and the text", () => {
  const machines = [machine("pc"), machine("laptop", { status: "connecting" }), machine("server-b")];
  const local = [on("server-b", "m1"), on("server-b", "m2"), on("server-b", "m3")];
  const h = open(local, { machines, cols: 80, rows: 22 });
  h.press(KEY.down, KEY.down, KEY.down);
  const row = () => h.lines().findIndex((line) => line.includes("m2-repo") || line.includes("› "));
  const chosen = () => h.lines().findIndex((line) => line.includes("┏") );
  h.lines();
  const before = chosen();
  assert.ok(before >= 0, h.screen());
  const laptop = Array.from({ length: 6 }, (_, i) => on("laptop", `l${i}`));
  h.update([...local, ...laptop], [machine("pc"), machine("laptop"), machine("server-b")]);
  assert.equal(chosen(), before, h.screen());
  h.update([...local, ...laptop.map((s) => ({ ...s, unreachable: true }))], [machine("pc"), off("laptop"), machine("server-b")]);
  assert.equal(chosen(), before, h.screen());
  h.press("\t", KEY.enter);
  h.type("still here");
  h.update(local, machines);
  assert.match(h.screen(), /still here/);
  assert.ok(row() >= 0);
});

test("a click just after a machine moved the cards does not reach another one", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const machines = [machine("pc"), machine("laptop"), machine("server-b")];
  const h = open([on("server-b", "target")], { machines, cols: 80, rows: 40 });
  const { x, y } = h.at("target-repo");
  h.update([on("laptop", "other"), on("server-b", "target")]);
  const moved = h.lines()[y]!;
  assert.doesNotMatch(moved, /target-repo/);
  h.clickAt(x, y);
  assert.doesNotMatch(h.screen(), /see all|close\n|of 2 for you|Context/);
  t.mock.timers.tick(2000);
  h.click("target-repo");
  assert.match(h.screen(), /Context/);
});

test("config warnings are on screen and take nothing away", () => {
  const h = open([session("a")], { warnings: ["/x/pi-command-center.json: not valid JSON"], cols: 100 });
  assert.match(h.screen(), /pi-command-center\.json: not valid JSON/);
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /Write to “a”/);
});

for (const [cols, rows] of [[150, 40], [80, 24]] as const) {
  test(`four machines and 30 sessions fit ${cols}x${rows}, every box reachable by keys`, () => {
    const h = open(thirty(), { machines: FOUR(), cols, rows });
    const seen = new Set<string>();
    let lostCard = false;
    for (let step = 0; step < 60; step++) {
      for (const line of h.lines()) {
        assert.ok(visibleWidth(line) <= cols);
        lostCard ||= line.includes("box0-repo · ○ not reachable");
        for (const name of ["This computer", "╭─ laptop", "╭─ server-b", "╭─ box-d"]) if (line.includes(name)) seen.add(name);
      }
      h.press(KEY.down);
    }
    assert.equal(seen.size, 4, [...seen].join());
    assert.ok(lostCard);
  });
}

test("the panel where a question is answered says whose it is when two sessions share a name", () => {
  const asks = (m: string) => on(m, "same", { name: "twin", state: "blocked", question: question(), capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: true } });
  const h = open([asks("pc"), asks("laptop")], { machines: FOUR(), cols: 80, rows: 16 });
  h.press("1");
  // Both the box that answers and the panel that asks name it.
  assert.match(h.screen(), /twin · [^⌄]+⌄ +Attach +Voice dictation +Answer/);
  assert.match(h.screen(), /\n +twin · /);
});

test("a message that may have arrived is never called not sent", async () => {
  const h = open([on("laptop", "api")], { machines: FOUR(), cols: 120 });
  h.press("\t", KEY.enter);
  h.type("deploy now");
  h.press(KEY.enter, KEY.esc);
  await h.settle({ status: "timeout", retracted: false });
  assert.match(h.screen(), /May have arrived at api on laptop: “deploy now”\s+Write it again/);
  assert.doesNotMatch(h.screen(), /Not sent/);
});
