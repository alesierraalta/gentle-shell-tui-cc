import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { ActionOutcome } from "../../src/protocol/index.ts";
import { asking, KEY, open, question, session, subagent, busy } from "./harness.ts";

const lineWith = (lines: string[], text: string) => lines.find((l) => l.includes(text)) ?? assert.fail(`no line with ${JSON.stringify(text)} in\n${lines.join("\n")}`);
/** The chosen session's title: the panel's first words under where it stands among those that wait. */
const chosenTitle = (lines: string[]) => lines.slice(lines.findIndex((l) => /^\s*(Context|\d+ of \d+ for you)/.test(l)) + 1).find((l) => l.trim() !== "")!;

test("an empty fleet shows the question of the day over the box", () => {
  assert.match(open([]).screen(), /What are you going to do today\?/);
});

test("the map shows each session in its machine's box with its state, project, model, tasks and running subagents", () => {
  const h = open([
    session("api", {
      tasks: { items: [], done: 2, total: 5, open: 3, current: "Merge readers" },
      subagents: [subagent("worker"), subagent("old", { state: "completed", running: false }), subagent("bad", { state: "failed", running: false })],
    }),
    session("web", { state: "unknown" }),
  ], { current: "web" });
  const lines = h.lines();
  lineWith(lines, "╭─ This computer ");
  assert.match(lineWith(lines, "api-repo"), /working/);
  assert.doesNotMatch(lines.join("\n"), /gpt-x/);
  assert.match(lineWith(lines, "Merge readers"), /[│┃] Merge readers/);
  assert.match(lineWith(lines, "2 of 5"), /2 of 5 [│┃]/);
  assert.match(lineWith(lines, "Bad"), /├─.*Bad +failed/);
  assert.match(lineWith(lines, "Old   "), /Old +finished/);
  assert.match(lineWith(lines, "Worker"), /╰─.*Worker +working/);
  assert.match(lineWith(lines, "editing"), /│ +editing/);
  // GPUI has no "active N ago" (core command_center.rs:105-133) and no "you" on a card (map.rs:1340-1370).
  assert.match(lineWith(lines, "web-repo"), /○ idle/);
  assert.doesNotMatch(lineWith(lines, " web "), /you/);
});

test("cards stand side by side when wide and in one column when narrow", () => {
  const sameRow = (cols: number) => open([session("api"), session("web")], { cols }).lines().some((l) => l.includes("api-repo") && l.includes("web-repo"));
  assert.equal(sameRow(80), true);
  assert.equal(sameRow(60), false);
});

test("a terminal that is too small gets a message, and Escape still closes", () => {
  const h = open([session("api")], { cols: 30, rows: 8 });
  assert.match(h.screen(), /at\s+least 40x12/);
  h.press(KEY.esc);
  assert.equal(h.state.closed, 1);
});

test("every line fits and the screen is exactly filled, in every view, at every width", () => {
  const long = "🧪漢字 e\u0301 a very long text\twith\ntabs ".repeat(8);
  const colored = { fg: (_c: string, t: string) => `\x1b[31m${t}\x1b[39m`, bold: (t: string) => `\x1b[1m${t}\x1b[22m` };
  const nasty = session("漢字漢字", {
    name: long, project: { cwd: `/w/${long}`, branch: long, dirty: 3 }, model: { id: long, provider: long, effort: long }, activityLabel: long, phase: long, blockedLabel: long,
    state: "waiting", question: question({ question: long, header: long, options: [{ label: long, description: long }, { label: long, description: null }] }),
    tasks: { items: [{ id: 1, title: long, state: "done", note: long }], done: 9, total: 3, open: -1, current: long },
    subagents: [subagent("a", { name: long, step: long }), subagent("b", { running: false, state: "failed" })],
    jobs: { running: [{ id: "j", label: long, status: "running", startedAt: 0, endedAt: null, exitCode: null }], recent: [] },
    messages: [{ from: "agent", to: null, text: long, at: 1e300 }, { from: { sessionId: null, label: long }, to: { sessionId: "漢字漢字", label: long }, text: long, at: 1 }], notice: { text: long, ok: false, at: 5 },
    capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: true, abortTurn: true },
  });
  const fleet = [nasty, session("nap", { name: long, state: "idle" }), session("nap2", { state: "idle" })];
  const paths: Array<[string, string[]]> = [["map", []], ["unfolded", ["\x1b[F", KEY.right]], ["detail", ["\t", KEY.enter]], ["subagent", [KEY.down, KEY.enter]], ["traffic", ["\x1bt"]], ["help", ["\x1bh"]], ["message", ["m", "漢", "字"]], ["answer", ["a", KEY.down, KEY.down, "漢"]], ["confirm", ["s"]]];
  for (const [name, keys] of paths) {
    const h = open(fleet, { theme: colored, rows: 24, skipped: [{ file: long, reason: "corrupt", source: "tower" }] });
    h.press(...keys);
    for (let cols = 1; cols <= 220; cols++) {
      const lines = h.center.render(cols);
      assert.equal(lines.length, 24, `${name} at ${cols}`);
      for (const line of lines) assert.ok(visibleWidth(line) <= cols && !line.includes("\n"), `${name} at ${cols}: ${JSON.stringify(line)}`);
    }
  }
});

test("the arrows walk cards, subagents and columns, and Enter opens the detail of the selected session", () => {
  const h = open([session("a", { subagents: [subagent("w1"), subagent("w2")] }), session("b"), session("c")], { cols: 80 });
  // Tab gives the keyboard to the map.
  h.press("\t");
  const selected = () => { h.press(KEY.enter); const line = chosenTitle(h.lines()).trim(); h.press(KEY.esc); return line; };
  assert.match(selected(), /^a\b/);
  h.press(KEY.right);
  assert.match(selected(), /^b\b/);
  h.press(KEY.left, KEY.down);
  assert.match(lineWith(h.lines(), "W2"), /▸/);
  h.press(KEY.down, KEY.down);
  assert.match(selected(), /^c\b/);
  h.press(KEY.up);
  assert.match(lineWith(h.lines(), "W1"), /▸/);
});

test("the map scrolls to keep the selection in sight", () => {
  const h = open(Array.from({ length: 12 }, (_, i) => session(`s${String(i).padStart(2, "0")}`)), { cols: 60, rows: 14 });
  assert.doesNotMatch(h.screen(), /s11-repo/);
  for (let i = 0; i < 12; i++) h.press(KEY.down);
  assert.match(h.screen(), /s11-repo/);
  assert.doesNotMatch(h.screen(), /s00-repo/);
});

test("n goes from one waiting session to the next", () => {
  const h = open([session("a"), asking("b"), session("c"), asking("d")]);
  h.press("\x1be");
  assert.match(h.screen(), /Answer “b”/);
  h.press("\x1be");
  assert.match(h.screen(), /Answer “d”/);
});

test("the panel shows the question, tasks and subagents, and no jobs, messages or notice", () => {
  const h = open([session("api", {
    tasks: { items: [{ id: 1, title: "Read hub", state: "done", note: null }, { id: 2, title: "Merge", state: "in_progress", note: "soon" }], done: 1, total: 2, open: 1, current: "Merge" },
    subagents: [subagent("explorer", { running: false, state: "completed", step: "mapped it" })],
    jobs: { running: [{ id: "j", label: "npm test", status: "running", startedAt: 0, endedAt: null, exitCode: null }], recent: [{ id: "k", label: "build", status: "failed", startedAt: 0, endedAt: 1, exitCode: 2 }] },
    messages: [{ from: "user", to: null, text: "ship it", at: Date.now() }, { from: "agent", to: null, text: "on it", at: null }],
    question: question({ question: "Which one?", answerable: false }), state: "waiting", notice: { text: "Stopped worker", ok: true, at: 1000 },
  })], { rows: 60 });
  h.press("\t", KEY.enter);
  const screen = h.screen();
  for (const expected of [/Which one\?/, /Only its own tab can take this answer\./, /✓ Read hub/, /◐ Merge/, /soon/, /Explorer +finished/, /mapped it/]) assert.match(screen, expected);
  const panel = screen.slice(screen.indexOf("Context"), screen.indexOf("╭─ This computer "));
  assert.doesNotMatch(panel, /npm test|ship it|Stopped worker|exit 2/);
});

test("a message goes to the selected session once, whatever Enter does, and the UI stays usable meanwhile", async () => {
  const h = open([session("a"), session("b")]);
  h.press("\t", KEY.enter, "\t", KEY.enter);
  assert.equal(h.sent.length, 0, "an empty message is not sent");
  h.type("hello m?");
  h.press(KEY.enter, KEY.enter);
  assert.deepEqual(h.sent, [{ target: { id: "a", machine: "pc", agentDir: "/a", hubDir: "/h" }, request: { kind: "send_prompt", text: "hello m?" } }]);
  assert.match(h.screen(), /sending/);
  h.press(KEY.esc, KEY.right, KEY.enter);
  h.type("other");
  h.press(KEY.enter);
  assert.deepEqual(h.sent[1]?.request, { kind: "send_prompt", text: "other" });
  h.press(KEY.esc, KEY.left, KEY.enter, KEY.enter);
  assert.equal(h.sent.length, 2, "the first is still in flight");
  await h.settle({ status: "consumed" }, 0);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 2, "a delivered draft is gone");
  assert.doesNotMatch(h.screen(), /Put it back/);
});

test("each outcome is told in its own words, and only an undelivered text stays as a draft", async () => {
  const cases: Array<[ActionOutcome, RegExp, boolean]> = [
    [{ status: "accepted", data: {} }, /Sent to “a”/, false],
    [{ status: "consumed" }, /picked up by the session; the result is unknown/, false],
    [{ status: "queued" }, /queued/, false],
    [{ status: "rejected", code: "busy", message: "Not now" }, /rejected: Not now(?! \()/, true],
    [{ status: "timeout", retracted: true }, /no answer in time.*will not run/, true],
    [{ status: "timeout", retracted: false }, /no answer in time.*may have arrived/, true],
    [{ status: "unavailable", reason: "The session has ended" }, /not sent: The session has ended/, true],
  ];
  for (const [outcome, words, kept] of cases) {
    const h = open([session("a")], { cols: 40 });
    h.press("\t", KEY.enter);
    h.type("payload");
    h.press(KEY.enter);
    await h.settle(outcome);
    assert.match(h.screen().replace(/\s+/g, " "), words);
    assert.equal(h.screen().replace(/You → .*/g, "").includes("payload"), kept, outcome.status);
  }
});

test("a question is answered with the chosen option or a typed text", () => {
  const h = open([asking("a")]);
  h.press("\t", KEY.enter, "2");
  h.screen();
  h.press(KEY.enter);
  assert.deepEqual(h.sent[0]?.request, { kind: "answer_question", toolCallId: "call-1", option: 1 });

  const typed = open([asking("a")]);
  typed.press("\t", KEY.enter);
  typed.type("maybe");
  typed.screen();
  typed.press(KEY.enter, KEY.enter);
  assert.deepEqual(typed.sent.map((s) => s.request), [{ kind: "answer_question", toolCallId: "call-1", text: "maybe" }]);

  const closed = open([asking("a", { custom: false })]);
  closed.press("\t", KEY.enter, "1", KEY.down, KEY.down, KEY.down);
  closed.screen();
  closed.press(KEY.enter);
  assert.deepEqual(closed.sent[0]?.request, { kind: "answer_question", toolCallId: "call-1", option: 1 }, "no typed answer is offered");
});

test("a question that cannot be answered from here says where to answer it", () => {
  const h = open([asking("a", { answerable: false })]);
  h.press("\t", KEY.enter);
  assert.match(h.screen(), /Only its own tab can take this answer\./);
  assert.match(h.screen(), /Open session/);
  h.press("1", KEY.enter);
  assert.equal(h.sent.length, 0);
});


test("nothing is sent when the target or its question changed before Enter, and the draft stays", () => {
  const stale = open([asking("a")]);
  stale.press("\t", KEY.enter);
  stale.type("draft");
  stale.publishQuietly([asking("a", { toolCallId: "call-2", question: "Another?" })]);
  stale.press(KEY.enter);
  assert.equal(stale.sent.length, 0);
  assert.match(stale.screen(), /asks\s+something\s+else\s+now\.\s+Nothing\s+was\s+sent/);
  assert.match(stale.screen(), /draft/);

  const gone = open([session("a"), session("b")]);
  gone.press("\t", KEY.enter);
  gone.type("precious");
  gone.publishQuietly([session("b")]);
  gone.press(KEY.enter);
  assert.equal(gone.sent.length, 0);
  assert.match(gone.screen(), /Nothing was sent\. “a” — This session closed\./);
  gone.press(KEY.esc, "\t", KEY.enter);
  assert.match(gone.screen(), /b ⌄/);
  assert.match(gone.screen(), /❯ precious/, "the text can still go to another session");
});

test("selection and draft survive live updates", () => {
  const h = open([session("b"), session("c")]);
  h.press(KEY.right, KEY.enter);
  h.type("half a tho");
  h.update([session("a"), session("b"), session("c", { state: "idle" })]);
  h.type("ught");
  assert.match(h.screen(), /❯ half a thought/);
  assert.match(h.screen(), /c ⌄/);
  h.press(KEY.esc, "\t", KEY.enter);
  assert.match(chosenTitle(h.lines()), /^\s*c\b/);
});

test("when the session in the detail view ends, the map comes back instead of another session's detail", () => {
  const h = open([session("a"), session("b")]);
  h.press("\t", KEY.enter);
  h.update([session("b")]);
  assert.match(h.screen(), /“a” — This session closed\./);
  assert.match(h.screen(), /╭─ This computer /);
});

test("there is no Stop and no messages view, as GPUI has neither", () => {
  const h = open([session("a", { subagents: [subagent("w1")], capabilities: { sendMessage: true, answerQuestion: false, cancelSubagent: true, abortTurn: true } })]);
  h.press(KEY.down, KEY.enter);
  assert.doesNotMatch(h.screen(), /Stop/);
  h.press("\x1bx", "y", "\x1bt");
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /❯ y/);
  h.press(KEY.esc, KEY.esc, "\x1bh");
  // alt+t was the messages view's; it dictates now.
  assert.doesNotMatch(h.screen(), /alt\+x\b|alt\+t(?! +dictate)/);
});

test("skipped files are listed with their reasons in the help", () => {
  const h = open([session("a")], { skipped: [{ file: "x.json", reason: "corrupt", source: "tower" }] });
  assert.doesNotMatch(h.screen(), /skipped/);
  h.press("\x1bh");
  h.screen();
  h.press(KEY.pageDown);
  assert.match(h.screen(), /x\.json.*corrupt/);
});

test("leftovers of ended sessions are listed in the help", () => {
  const h = open([session("a")], { rows: 50, skipped: [{ file: "dead.json", reason: "dead-process", source: "tower" }, { file: "old.json", reason: "stale", source: "desktop" }] });
  h.press("\x1bh");
  for (const expected of [/dead\.json.*dead-process/, /old\.json.*stale/]) assert.match(h.screen(), expected);
});

test("an unchanged screen is not rebuilt; a change, a resize or a new theme rebuilds it", () => {
  const h = open([session("a")]);
  const first = h.center.render(80);
  assert.equal(h.center.render(80), first);
  const before = h.state.renders;
  h.update([session("a")]);
  assert.equal(h.state.renders, before, "the same fleet asks for no frame");
  h.update([session("a", { state: "blocked" })]);
  assert.ok(h.state.renders > before);
  const changed = h.center.render(80);
  assert.notEqual(changed, first);
  h.state.rows = 30;
  assert.equal(h.center.render(80).length, 30);
  const resized = h.center.render(80);
  h.center.invalidate();
  assert.notEqual(h.center.render(80), resized);
});

test("dispose stops the watch, and a late outcome asks for no frame", async () => {
  const h = open([session("a")]);
  h.press("\t", KEY.enter);
  h.type("x");
  h.press(KEY.enter);
  h.center.dispose();
  assert.equal(h.state.watching, false);
  const before = h.state.renders;
  await h.settle({ status: "consumed" });
  assert.equal(h.state.renders, before);
});

test("an answer never goes to a question that changed under the same id; the new one is shown and needs a new choice", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const options = [{ label: "Keep", description: null }, { label: "DELETE ALL", description: null }];
  const changes = [
    { options: [...options].reverse() },
    { options, question: "Delete instead?" },
    { options: [{ label: "Keep", description: "and delete the rest" }, options[1]!] },
    { options, parts: [question({ options, question: "Another part" }).parts[0]!] },
  ];
  for (const live of [false, true]) for (const change of changes) {
    const h = open([asking("a", { options })]);
    h.press("\t", KEY.enter, "1");
    const next = [asking("a", change)];
    if (live) h.update(next); else h.publishQuietly(next);
    h.press(KEY.enter, KEY.enter);
    const what = `${live ? "live" : "quiet"} ${JSON.stringify(change)}`;
    assert.equal(h.sent.length, 0, what);
    assert.match(h.screen(), /asks\s+something\s+else\s+now\.\s+Nothing\s+was\s+sent/, what);
    if (change.question) assert.match(h.screen(), /Delete instead\?/);
    h.press("1");
    h.screen();
    t.mock.timers.tick(700);
    h.press(KEY.enter);
    assert.deepEqual(h.sent[0]?.request, { kind: "answer_question", toolCallId: "call-1", option: 0 }, what);
  }
  for (const live of [false, true]) {
    const h = open([asking("a", { options })]);
    h.press("\t", KEY.enter, "1");
    const next = [asking("a", { options, kind: "prompt" as const })];
    if (live) h.update(next); else h.publishQuietly(next);
    h.press(KEY.enter, KEY.enter);
    assert.equal(h.sent.length, 0);
    assert.match(h.screen(), /Only its own tab can take this answer\./);
    h.press("1");
    h.screen();
    t.mock.timers.tick(700);
    h.press(KEY.enter);
    assert.deepEqual(h.sent.map((x) => x.request), [{ kind: "send_prompt", text: "1" }]);
  }

  const typed = open([asking("a", { options })]);
  typed.press("\t", KEY.enter);
  typed.type("my words");
  typed.update([asking("a", { options, question: "Delete instead?" })]);
  assert.match(typed.screen(), /asks\s+something\s+else\s+now/);
  assert.match(typed.screen(), /Delete instead\?/);
  assert.match(typed.screen(), /❯ my words/);
  typed.press(KEY.enter, KEY.enter);
  assert.equal(typed.sent.length, 0, "a repeated key is the press that was refused");
  typed.click("See what it asks now");
  t.mock.timers.tick(1000);
  typed.screen();
  typed.press(KEY.enter);
  assert.deepEqual(typed.sent[0]?.request, { kind: "answer_question", toolCallId: "call-1", text: "my words" });
});

test("line breaks in ids never reach the screen, and actions still carry the exact id", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const caps = { sendMessage: true, answerQuestion: false, cancelSubagent: true, abortTurn: true };
  const id = "x\ny\tz-long";
  const bare = { name: null, project: { cwd: "", branch: null, dirty: null } };
  const h = open([
    session(id, { ...bare, capabilities: caps, subagents: [subagent("w\n1", { name: "" })], messages: [{ from: { sessionId: "p\nq", label: null }, to: { sessionId: id, label: null }, text: "hi", at: 1 }] }),
    session("\n\n\n\n\n\n\n\n\n", { ...bare, state: "idle" }),
  ], { cols: 130 });
  const clean = (when: string) => { for (const line of h.center.render(130)) assert.doesNotMatch(line, /[\n\t]/, when); };
  clean("map");
  h.press("\x1b[F", KEY.right); clean("unfolded");
  h.press("\x1b[H", KEY.enter); clean("composer");
  h.press(KEY.esc); clean("list");
  h.press(KEY.down, KEY.enter); clean("subagent");
  h.type("go on");
  t.mock.timers.tick(1000);
  h.press(KEY.enter);
  assert.deepEqual(h.sent[0]!.target, { id, machine: "pc", agentDir: "/a", hubDir: "/h" });
});

test("sessions that share a name are told apart when closing or writing, also in a narrow terminal", async () => {
  const caps = { sendMessage: true, answerQuestion: false, cancelSubagent: true, abortTurn: true };
  const twin = (id: string, cwd: string, name = "main") => busy(id, { name, capabilities: caps, subagents: [subagent("w")], project: { cwd, branch: null, dirty: null } });
  const told = async (fleet: ReturnType<typeof twin>[], i: number) => {
    const h = open(fleet, { cols: 40 });
    h.lines(); // the first frame sets the width the arrows walk
    h.press("\t");
    for (let n = 0; n < i; n++) h.press(KEY.down, KEY.down);
    h.press(KEY.enter);
    h.click("Close session");
    await h.tick();
    const closing = h.lines().slice(-8).join(" ").replace(/\s+/g, " ");
    h.press("n");
    return [closing, h.lines().slice(0, 6).join(" ")];
  };
  const titles = async (fleet: ReturnType<typeof twin>[]) => { const out = []; for (let i = 0; i < fleet.length; i++) out.push(await told(fleet, i)); return out; };
  const long = "main-session-of-the-very-long-name";
  const cases: Array<[ReturnType<typeof twin>[], string[]]> = [
    [[twin("id-1", "/w/api"), twin("id-2", "/w/web")], ["· api", "· web"]],
    [[twin("0199-aaaaaaaa", "/w/api"), twin("0199-bbbbbbbb", "/w/api")], ["· aaaaaaaa", "· bbbbbbbb"]],
    [[twin("0199-aaaaaaaa", "/w/api", `${long} one`), twin("0199-bbbbbbbb", "/w/api", `${long} two`)], ["· aaaaaaaa", "· bbbbbbbb"]],
  ];
  for (const [fleet, tags] of cases) (await titles(fleet)).forEach((shown, i) => { for (const text of shown) assert.ok(text.includes(tags[i]!), `${tags[i]} in ${text}`); });
  for (const text of (await titles([twin("id-1", "/w/api", "one"), twin("id-2", "/w/api", "two")])).flat()) assert.doesNotMatch(text, /main ·|one ·|two ·/);
});

test("closing the overlay tells an action on its way to stop waiting", () => {
  const h = open([session("a")]);
  h.press("\t", KEY.enter);
  h.type("x");
  h.press(KEY.enter);
  assert.equal(h.signals[0]?.aborted, false);
  h.center.dispose();
  assert.equal(h.signals[0]?.aborted, true);
});
