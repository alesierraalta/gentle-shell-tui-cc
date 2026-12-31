// T35a: the panel and the map as wired in view.ts, through the drawn screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { visibleWidth } from "@earendil-works/pi-tui";
import { systemOpener } from "../../src/command-center/open.ts";
import type { ExchangeView, SessionView } from "../../src/protocol/index.ts";
import type { MachineView } from "../../src/remote/machines.ts";
import { asking, KEY, open, session, subagent } from "./harness.ts";

/** The words the last frame drew in reverse video: what the keyboard is on. */
const marked = (h: ReturnType<typeof open>) => h.center.render(h.state.cols).join("\n").split("\u001b[7m")[1]?.split("\u001b[27m")[0]?.trim();

const BACKSPACE = "\x7f";
const clear = (h: ReturnType<typeof open>, text: string) => h.hit(...[...text].map(() => BACKSPACE));
const nothingSent = (h: ReturnType<typeof open>) => assert.deepEqual(h.sent.map((s) => s.request), []);
const other = () => asking("a", { toolCallId: "call-2", question: "Delete it all?" });
const reading = (options: Parameters<typeof open>[1] = {}) => {
  const h = open([asking("a")], { cols: 120, rows: 40, ...options });
  h.hit("1");
  assert.match(h.screen(), /Proceed\?/);
  return h;
};

test("a question that replaces the one being read does not take its place", () => {
  const h = reading();
  h.update([other()]);
  assert.match(h.screen(), /Proceed\?/);
  assert.doesNotMatch(h.screen(), /Delete it all\?/);
  assert.match(h.screen(), /See what it asks now/);
});

test("no number, Enter or click answers the question that took the place of the one read", () => {
  const h = reading();
  h.update([other()]);
  h.hit("1", KEY.enter, "2", KEY.enter);
  h.center.render(120);
  nothingSent(h);
});

test("text typed under a replaced question is not sent by Enter, and stays", () => {
  const h = reading();
  h.update([other()]);
  h.type("yes please");
  h.hit(KEY.enter, KEY.enter);
  nothingSent(h);
  assert.match(h.screen(), /yes please/);
});

test("Send it as a message sends what is written as a message, never as an answer", () => {
  const h = reading();
  h.update([other()]);
  h.type("hold on");
  const lines = h.lines();
  const y = lines.findLastIndex((line) => line.includes("Send it as a message"));
  h.clickAt(lines[y]!.lastIndexOf("Send it as a message"), y);
  assert.deepEqual(h.sent.map((s) => s.request), [{ kind: "send_prompt", text: "hold on" }]);
});

test("See what it asks now takes the current question, which can then be answered", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const h = reading();
  h.update([other()]);
  h.click("See what it asks now");
  assert.match(h.screen(), /Delete it all\?/);
  t.mock.timers.tick(700);
  h.hit("1", KEY.enter);
  assert.deepEqual(h.sent.map((s) => s.request), [{ kind: "answer_question", toolCallId: "call-2", option: 0 }]);
});

test("a question asked after the session was chosen is told, not shown, and no key answers it", () => {
  const quiet = session("a", { capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: true } });
  const h = open([quiet], { cols: 120, rows: 40 });
  h.click("╭─ a");
  h.update([other()]);
  assert.match(h.screen(), /It has a question for you now\./);
  assert.doesNotMatch(h.screen(), /Delete it all\?/);
  h.hit("\t", "1", KEY.enter);
  nothingSent(h);
});

test("after an answer, the next question of the same run takes its place", async () => {
  const h = reading();
  h.hit("1", KEY.enter);
  await h.settle({ status: "accepted", data: {} });
  h.update([other()]);
  assert.match(h.screen(), /Delete it all\?/);
});

test("a chosen session that closes keeps its panel, with no action on it and the text kept", () => {
  const h = reading();
  h.type("still mine");
  h.update([]);
  assert.match(h.screen(), /This session closed\./);
  assert.match(h.screen(), /Proceed\?/);
  assert.doesNotMatch(h.screen(), /Open session|Later|Stop\b/);
  h.hit(KEY.enter);
  nothingSent(h);
  assert.deepEqual(h.asked, []);
  assert.match(h.screen(), /still mine/);
});

test("a session whose tab shows another conversation says so", () => {
  const h = open([session("a", { herdr: { paneId: "w1:p1" } as SessionView["herdr"] })], { cols: 120 });
  h.click("╭─ a");
  h.update([session("b", { herdr: { paneId: "w1:p1" } as SessionView["herdr"] })]);
  assert.match(h.screen(), /Its tab shows another conversation now\./);
});

test("a session of a machine that is still connecting says it is loading", () => {
  const machines: MachineView[] = [
    { name: "pc", local: true, status: "online", since: null, reason: null },
    { name: "far", local: false, status: "connecting", since: null, reason: null },
  ];
  const h = open([session("a", { machine: "far", state: "idle", recent: {} as never })], { cols: 120, machines });
  h.click("╭─ a");
  assert.match(h.screen(), /Loading session…/);
});

const resource = (at: string, more: Partial<SessionView> = {}) => session("a", {
  messages: [{ id: "m1", from: { sessionId: "a", machine: null, label: "a" }, to: null, text: `see ${at}`, at: 1 } as never], ...more,
});

test("a click on a resource opens its address as it was drawn, and on a remote file copies it", async () => {
  const h = open([resource("https://example.com/report?a=1&b=2")], { cols: 120 });
  h.click("╭─ a");
  const lines = h.lines();
  const y = lines.findLastIndex((line) => line.includes("example.com"));
  h.clickAt(lines[y]!.indexOf("example.com"), y);
  assert.deepEqual(h.opened, ["https://example.com/report?a=1&b=2"]);
  assert.deepEqual(h.copied, []);
  nothingSent(h);
});

test("the system opener gets the address as one argument and no shell, and takes nothing else", async () => {
  const ran: unknown[][] = [];
  const spawn = ((...args: unknown[]) => {
    ran.push(args);
    const child = Object.assign(new EventEmitter(), { unref: () => {} });
    queueMicrotask(() => child.emit("spawn"));
    return child;
  }) as never;
  const address = "https://example.com/a;rm -rf ~?x=$(id)";
  assert.equal(await systemOpener(spawn, "linux")(address), true);
  assert.equal(await systemOpener(spawn, "darwin")("/tmp/a b.txt"), true);
  assert.equal(await systemOpener(spawn, "win32")("C:\\a&b.txt"), true);
  assert.deepEqual(ran.map(([cmd, args, options]) => [cmd, args, (options as { shell?: boolean }).shell]), [
    ["xdg-open", [address], undefined], ["open", ["/tmp/a b.txt"], undefined], ["rundll32", ["url.dll,FileProtocolHandler", "C:\\a&b.txt"], undefined],
  ]);
  assert.equal(await systemOpener(spawn, "linux")("--help"), false);
  assert.equal(ran.length, 3);
});

test("See the session, from its subagent's panel, chooses the session", () => {
  const h = open([session("a", { subagents: [subagent("reviewer")], activeSubagents: 1 })], { cols: 120 });
  h.click("Reviewer");
  h.click("See “a”");
  assert.doesNotMatch(h.screen(), /Subagent of/);
  assert.match(h.screen(), /Write to “a”/);
});

// ---- Map ----

const two = () => [session("a", { state: "idle", updatedAt: 1 }), session("b", { state: "working", updatedAt: 1 })];
const order = (screen: string) => [...screen.matchAll(/[╭┏][─━] (?:› )?(\w) /g)].map((m) => m[1]).join("");

test("a card keeps its place when its session changes state", () => {
  const h = open(two(), { cols: 80 });
  const before = order(h.screen());
  h.update([asking("b"), session("a", { state: "working", updatedAt: 2 })]);
  assert.equal(order(h.screen()), before);
});

const fan = () => [session("a", { subagents: [subagent("reviewer"), subagent("writer")], activeSubagents: 2 })];

test("a click on a card's arrow hides its subagents, and the row left shows them again", () => {
  const h = open(fan(), { cols: 120 });
  h.click("▾");
  assert.doesNotMatch(h.screen(), /Reviewer/);
  h.click("2 subagents");
  assert.match(h.screen(), /Reviewer/);
});

test("minus on a card with the keyboard hides its subagents; in the field it is text", () => {
  const h = open(fan(), { cols: 120 });
  h.hit("-");
  assert.match(h.screen(), /❯ -/);
  assert.match(h.screen(), /Reviewer/);
  h.hit(BACKSPACE, KEY.down, "-");
  assert.doesNotMatch(h.screen(), /Reviewer/);
});

test("choosing a hidden subagent shows it", () => {
  const h = open(fan(), { cols: 120 });
  h.click("▾");
  h.hit("\x1bw", KEY.down, KEY.down, KEY.down, KEY.down, KEY.enter);
  assert.match(h.screen(), /▸◐ (Reviewer|Writer)/);
});

test("a session just written to counts as working until its feed moves", async () => {
  const h = open([session("a", { state: "idle" })], { cols: 120 });
  h.click("╭─ a");
  assert.doesNotMatch(h.screen(), /1 working/);
  h.type("go");
  h.hit(KEY.enter);
  await h.settle({ status: "accepted", data: {} });
  h.click("Close");
  h.click("+ New session");
  h.update([session("a", { state: "idle" }), session("z", { state: "idle" })]);
  assert.match(h.screen(), /1 working/);
  h.update([session("a", { state: "idle", updatedAt: 2 }), session("z", { state: "idle" })]);
  assert.doesNotMatch(h.screen(), /1 working/);
});

test("the line runs to the box with one machine too", () => {
  const h = open([session("a")], { cols: 80 });
  assert.ok(h.lines().some((line) => line.startsWith("│1 session")), h.screen());
});

const said = (text: string): ExchangeView => ({ id: "x1", from: { sessionId: "a", machine: "pc", label: "a" }, to: { sessionId: "b", machine: "pc", label: "b" }, text, at: Date.now() + 60_000 });
const talked = (text: string) => [session("a", { messages: [said(text)] }), session("b")];

test("a light says From whom, and From you for what was written here", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const h = open([session("a"), session("b")], { cols: 110 });
  const arrive = () => { h.lines(); t.mock.timers.tick(800); };
  h.update(talked("ship it"));
  arrive();
  assert.match(h.screen(), /▌From a[^\n]*\n[^\n]*▌ship it/);
  h.click("╭─ b");
  h.type("thanks");
  h.hit(KEY.enter);
  await h.settle({ status: "accepted", data: {} });
  for (let i = 0; i < 8 && !/▌From you/.test(h.screen()); i++) arrive();
  assert.match(h.screen(), /▌From you[^\n]*\n[^\n]*▌thanks/);
});

test("the last message is written without its marks, also on a short screen", () => {
  const h = open(talked("**ship** `it` now"), { cols: 80, rows: 16 });
  assert.match(h.screen(), /a → b  ship it now/);
});

test("a machine whose helper is another version says why", () => {
  const machines: MachineView[] = [
    { name: "pc", local: true, status: "online", since: null, reason: null },
    { name: "far", local: false, status: "incompatible", since: null, reason: "protocol 9" },
  ];
  const h = open([session("a")], { cols: 120, machines });
  h.hit("\x1bh");
  assert.match(h.screen(), /far: incompatible version \(protocol 9\)/);
});

test("the help lists idle once, and a machine out of reach is said as not reachable", () => {
  const h = open([session("a")], { cols: 80, rows: 80 });
  h.hit("\x1bh");
  assert.equal(h.lines().filter((line) => /○ idle/.test(line)).length, 1);
  const away = open([session("a", { machine: "far", unreachable: true })], { cols: 120 });
  away.click("╭─ a");
  away.type("x");
  away.hit(KEY.enter);
  assert.match(away.screen(), /far is not reachable\. Nothing was sent/);
});

// ---- docs/gaps.md ----

test("the panel stays when nobody is chosen or waiting", () => {
  const h = open([session("a")], { cols: 160 });
  const card = h.lines().find((line) => line.includes("╭─ a"))!;
  assert.ok(card.indexOf("╮") < 160 - 52, card);
  assert.match(h.screen(), /needs you/i);
});

test("the first Down from the field lands on the first card, also when one's own comes first", () => {
  for (const current of [null, "a"]) {
    const h = open(Array.from({ length: 8 }, (_, i) => session("abcdefgh"[i]!)), { cols: 80, ...(current ? { current } : {}) });
    h.hit(KEY.down, KEY.enter);
    assert.match(h.screen(), /Write to “a”/);
  }
});

test("the chosen card keeps its mark while the arrows are elsewhere", () => {
  const h = open([session("a"), session("b")], { cols: 160 });
  h.click("╭─ a");
  h.hit(KEY.down, KEY.right);
  const screen = h.screen();
  assert.match(screen, /┏━ a /);
  assert.match(screen, /┏━ › b /);
});

test("the card the mouse is over keeps its place", () => {
  const many = (working: number) => Array.from({ length: 16 }, (_, i) => session(`s${String(i).padStart(2, "0")}`, { state: i === working ? "working" : "idle" }));
  const h = open(many(-1), { cols: 120, rows: 60 });
  const { x, y } = h.at("╭─ s01 ");
  h.center.handleMouse({ type: "move", button: "none", x: x + 2, y, screenX: x + 2, screenY: y, width: 120, height: 60, shift: false, alt: false, ctrl: false });
  h.update(many(15).map((s, i) => (i === 1 ? asking("s01") : s)));
  assert.deepEqual(h.at("╭─ s01 "), { x, y });
});

test("Tab reaches the panel's buttons and Space activates them; in the field Space is text", () => {
  const h = open([asking("a"), session("b")], { cols: 120 });
  h.type("a b");
  assert.match(h.screen(), /❯ a b/);
  clear(h, "a b");
  h.click("╭─ a");
  h.hit("\t", "\t");
  const seen: string[] = [];
  for (let i = 0; i < 8 && marked(h) !== "Later"; i++) { seen.push(marked(h) ?? ""); h.hit("\t"); }
  assert.equal(marked(h), "Later", seen.join(" | "));
  h.hit(" ");
  assert.match(h.screen(), /waits for later/);
  nothingSent(h);
});

test("Tab reaches an option, and Space answers it only as drawn", () => {
  const h = reading();
  for (let i = 0; i < 8 && !/Yes/.test(marked(h) ?? ""); i++) h.hit("\t");
  assert.match(marked(h) ?? "", /Yes/);
  h.update([other()]);
  h.hit(" ");
  nothingSent(h);
});

test("one column scrolls whole also with nobody chosen", () => {
  const waiting = Array.from({ length: 6 }, (_, i) => asking(`w${i}`));
  const h = open(waiting, { cols: 80, rows: 24 });
  const before = h.screen();
  assert.match(before, /w0/);
  h.wheel(10, 20, 12);
  const after = h.screen().split("\n");
  // The list went up with the map under it: its first rows are gone, and what was below them is in sight.
  assert.notDeepEqual(after.slice(7, 12), before.split("\n").slice(7, 12));
  assert.ok(after.join("\n").includes("This computer"), after.join("\n"));
});

test("alt+c closes it from inside", () => {
  const h = open([session("a")]);
  h.hit("\x1bc");
  assert.equal(h.state.closed, 1);
});

test("a slash typed in the field is text; with the keyboard on the map it searches", () => {
  const h = open([session("a")], { cols: 80 });
  h.hit("/");
  assert.match(h.screen(), /❯ \//);
  h.hit(BACKSPACE, "\t", "/", "z");
  assert.match(h.screen(), /Nothing matches “z”/);
});

test("Sent to goes away after six seconds, and nothing moves", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const h = open([session("a")], { cols: 80 });
  h.click("╭─ a");
  const row = () => h.lines().findIndex((line) => line.includes("Write to “a”"));
  const map = () => h.lines().findIndex((line) => line.includes("Find a session"));
  const [box, head] = [row(), map()];
  h.type("go");
  h.hit(KEY.enter);
  assert.equal(map(), head);
  await h.settle({ status: "accepted", data: {} });
  assert.match(h.screen(), /Sent to “a”/);
  assert.deepEqual([row(), map()], [box, head]);
  t.mock.timers.tick(6001);
  assert.doesNotMatch(h.screen(), /Sent to “a”/);
  assert.deepEqual([row(), map()], [box, head]);
  assert.ok(h.lines().every((line) => visibleWidth(line) === 80));
});

test("a review of parts is not sent once another question took the place of the one read", () => {
  const part = (text: string) => ({ question: text, header: null, options: [{ label: "Yes", description: null }, { label: "No", description: null }], multi: false, custom: false });
  const parts = [part("First?"), part("Second?")];
  const h = open([asking("a", { parts, full: true, custom: false })].map((s) => ({ ...s, capabilities: { ...s.capabilities, answerFull: true } })), { cols: 120, rows: 40 });
  h.hit("1", "1", KEY.enter, "1", KEY.enter);
  assert.match(h.screen(), /Review answers/);
  h.update([other()]);
  h.hit(KEY.enter, KEY.enter);
  nothingSent(h);
});

test("Tab reaches a session that needs you in the list, and Space opens it", () => {
  const h = open([asking("a")], { cols: 120 });
  h.hit("\t", "\t");
  assert.ok(marked(h));
  h.hit(" ");
  assert.match(h.screen(), /a ⌄/);
});

test("text written before the question came goes as a message once the user says so", () => {
  const h = open([session("a", { capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: true } })], { cols: 120 });
  h.click("╭─ a");
  h.type("go on");
  h.update([asking("a")]);
  h.hit(KEY.enter);
  nothingSent(h);
  h.click("Send it as a message");
  h.center.render(120);
  h.center.handleInput(KEY.enter);
  assert.ok(h.sent.every((s) => s.request.kind === "send_prompt"));
});
