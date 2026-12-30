import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readAllSessions } from "../../src/protocol/index.ts";
import { choiceQuestion, hubDirOf, publish, publishTower, snapshot, towerSnapshot } from "../protocol/fixtures.ts";
import { answer, ANSWERS, PARAMS, pi, read, realTool, ROWS, SID, standIn } from "./harness.ts";

const ours = (agentDir: string) => join(agentDir, "desktop", "pi-command-center-answers");
const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name) : []);
const ACCEPTED = { status: "accepted", data: {} };

async function asking(tool = standIn, params: any = PARAMS) {
  const session = pi({ real: tool !== standIn });
  await session.start();
  const { result } = await session.open(tool, params);
  return { session, result, view: read(session.agentDir, "call-1", params) };
}

test("an open question with several parts is marked answerable in full, with what each step shows", async () => {
  const { session, view } = await asking();
  assert.equal(view.question!.full, true);
  assert.equal(view.capabilities.answerFull, true);
  // What gentle-pi's own inbox takes is unchanged.
  assert.equal(view.question!.answerable, false);
  assert.equal(view.capabilities.answerQuestion, false);
  assert.equal(view.answersDir, session.agentDir);
  assert.deepEqual(view.question!.parts.map((p) => [p.header, p.multi, p.custom, p.options.map((o) => o.label)]), [["One", false, true, ["Red", "Blue"]], ["Extras", true, true, ["Bell", "Light", "Flag"]]]);
  assert.deepEqual(view.question!.parts[0]!.options[0], { label: "Red", description: "warm", preview: "```\nred\n```" });
  await session.shutdown();
});

test("one request answers every part and the ask tool gets the rows its own list builds", async () => {
  const { result, view } = await asking();
  assert.deepEqual(await answer(view, ANSWERS), ACCEPTED);
  assert.deepEqual((await result).details, { cancelled: false, answers: ROWS });
});

test("own words answer a part, next to the toggled options of a multiple choice one", async () => {
  const { session, result, view } = await asking();
  assert.deepEqual(await answer(view, [{ text: "green" }, { options: [1], text: "a horn" }]), ACCEPTED);
  assert.deepEqual((await result).details.answers, [
    { questionIndex: 0, question: "Which one?", kind: "custom", answer: "green" },
    { questionIndex: 1, question: "Which extras?", kind: "custom", answer: "a horn", selected: ["Light"] },
  ]);
  await session.shutdown();
});

test("an option with a preview carries it into its answer", async () => {
  const { result, view } = await asking();
  await answer(view, [{ options: [0] }, { options: [1] }]);
  assert.equal((await result).details.answers[0].preview, "```\nred\n```");
});

test("an answer that does not fit the question is refused and the question stays open", async () => {
  const { session, view } = await asking();
  const bad: unknown[] = [
    [{ options: [0] }],
    [...ANSWERS, { options: [0] }],
    [{ options: [2] }, { options: [0] }],
    [{ options: [0, 1] }, { options: [0] }],
    [{ options: [0], text: "both" }, { options: [0] }],
    [{}, { options: [0] }],
    [{ options: [0] }, { options: [] }],
    [{ options: [0] }, { options: [0, 0] }],
    [{ options: [0] }, { options: [0.5] }],
    [{ text: "   " }, { options: [0] }],
    [{ text: "two\nlines" }, { options: [0] }],
    [{ text: "x".repeat(2001) }, { options: [0] }],
  ];
  for (const answers of bad) assert.equal((await answer(view, answers)).status, "rejected", JSON.stringify(answers).slice(0, 80));
  assert.equal(session.screens[0]!.closed(), false);
  assert.deepEqual(await answer(view, ANSWERS), ACCEPTED);
});

test("a request for another call is not applied", async () => {
  const { session, view } = await asking();
  assert.equal((await answer(view, ANSWERS, "call-0")).status, "unavailable");
  assert.equal(session.screens[0]!.closed(), false);
  await session.shutdown();
});

test("a question is answered once", async () => {
  const { session, view } = await asking();
  const both = await Promise.all([answer(view, ANSWERS), answer(view, [{ options: [0] }, { options: [1] }])]);
  assert.equal(both.filter((o) => o.status === "accepted").length, 1);
  assert.notEqual((await answer(view, ANSWERS)).status, "accepted");
  await session.shutdown();
});

test("the terminal's own answer wins over a request still waiting", async () => {
  const { session, result, view } = await asking();
  const pending = answer(view, ANSWERS);
  session.screens[0]!.component.done({ cancelled: true, answers: [] });
  assert.equal((await pending).status, "rejected");
  assert.deepEqual((await result).details, { cancelled: true, answers: [] });
});

test("a late finish of the terminal list after a remote answer changes nothing", async () => {
  const { session, result, view } = await asking();
  await answer(view, ANSWERS);
  session.screens[0]!.component.done({ cancelled: true, answers: [] });
  assert.deepEqual((await result).details.answers, ROWS);
});

test("nothing is left behind when the question closes, and the session's folder goes at shutdown", async () => {
  const { session, result, view } = await asking();
  await answer(view, ANSWERS);
  await result;
  assert.deepEqual(files(ours(session.agentDir)), []);
  await session.shutdown();
  assert.deepEqual(readdirSync(ours(session.agentDir)), []);
});

test("closing the session withdraws the open question; a reload finds nothing of the old one", async () => {
  const { session, view } = await asking();
  await session.shutdown();
  assert.deepEqual(readdirSync(ours(session.agentDir)), []);
  assert.equal(read(session.agentDir).question!.full, undefined);
  assert.equal((await answer(view, ANSWERS)).status, "unavailable");
  assert.equal(session.screens[0]!.closed(), false);
});

// Screens that are never ours: each opens while the ask tool's call is running, and stays in its terminal.
const KINDS: Array<[string, unknown]> = [
  ["a permission request", { blocked: { kind: "permission", message: "Allow this command?" } }],
  ["a consent", { blocked: { kind: "consent", message: "Authorize maintenance" } }],
  ["a token prompt", { blocked: { kind: "question", message: "Paste the token" } }],
  ["an editor", undefined],
  ["another extension's screen", { overlay: true }],
];
for (const [kind, options] of KINDS) {
  test(`${kind} is left to its terminal`, async () => {
    const session = pi();
    await session.start();
    await session.emit("tool_call", { toolName: "ask_user_question", toolCallId: "call-1", input: PARAMS });
    let finished = false;
    void session.ui.custom((_t: unknown, _th: unknown, _k: unknown, done: () => void) => ({ done }), options).then(() => { finished = true; });
    const view = read(session.agentDir);
    assert.equal(view.question!.full, undefined);
    assert.equal((await answer(view, ANSWERS)).status, "unavailable");
    assert.deepEqual(files(ours(session.agentDir)), []);
    assert.equal(finished, false);
    assert.equal(session.screens[0]!.options, options);
  });
}

test("a list with the ask signature outside an ask call is left alone", async () => {
  const session = pi();
  await session.start();
  for (const name of ["ask_user_choice", "bash"]) await session.open(standIn, PARAMS, { name, id: `call-${name}` });
  assert.deepEqual(files(ours(session.agentDir)), []);
});

test("two open questions are refused, both", async () => {
  const session = pi();
  await session.start();
  await session.open(standIn, PARAMS, { id: "call-1" });
  await session.open(standIn, PARAMS, { id: "call-2" });
  for (const id of ["call-1", "call-2"]) {
    const view = read(session.agentDir, id);
    assert.equal(view.question!.full, undefined);
    assert.equal((await answer(view, ANSWERS, id)).status, "unavailable");
  }
  assert.equal(session.screens.some((s) => s.closed()), false);
  await session.shutdown();
});

test("a question of a shape this package does not know is not published", async () => {
  const odd = [
    { questions: [{ ...PARAMS.questions[0], required: false }] },
    { questions: [{ ...PARAMS.questions[0], multiSelect: "true" }] },
    { questions: [{ question: "?", header: "h", options: [{ label: "a", value: "secret" }] }] },
    { questions: [] },
    { ...PARAMS, mode: "consent" },
  ];
  for (const params of odd) {
    const session = pi();
    await session.start();
    await session.open(standIn, params);
    assert.deepEqual(files(ours(session.agentDir)), [], JSON.stringify(params).slice(0, 60));
    await session.shutdown();
  }
});

test("a session that is not an interactive terminal publishes nothing", async () => {
  const session = pi({ mode: "rpc" });
  await session.start();
  await session.open();
  assert.equal(session.ui.custom, session.custom);
  assert.deepEqual(files(ours(session.agentDir)), []);
});

test("a session without the extension reads as before", async () => {
  const session = pi();
  const view = read(session.agentDir);
  assert.equal(view.question!.full, undefined);
  assert.equal(view.capabilities.answerFull, undefined);
  assert.equal(view.question!.parts.length, 2);
});

test("a note whose writer is gone, or whose call is not the waiting one, marks nothing", async () => {
  const { session } = await asking();
  assert.equal(read(session.agentDir, "call-9").question!.full, undefined);
  const note = join(ours(session.agentDir), `${SID}.json`);
  const body = JSON.parse(readFileSync(note, "utf8"));
  writeFileSync(note, JSON.stringify({ ...body, pid: 2 ** 30 }), { mode: 0o600 });
  assert.equal(read(session.agentDir).question!.full, undefined);
  await session.shutdown();
});

test("a tower-only session gets the question it could only flag", async () => {
  const session = pi();
  await session.start();
  await session.open();
  const hubDir = hubDirOf(session.agentDir);
  publishTower(hubDir, towerSnapshot({ waiting: true }, SID));
  const view = readAllSessions({ agentDir: session.agentDir, hubDir }).sessions[0]!;
  assert.equal(view.source, "tower");
  assert.equal(view.question!.full, true);
  assert.equal(view.question!.toolCallId, "call-1");
  assert.deepEqual(await answer(view, ANSWERS), ACCEPTED);
});

test("a permission waiting in the feed is never replaced by a note", async () => {
  const { session } = await asking();
  publish(session.agentDir, snapshot({ pendingQuestion: choiceQuestion({ kind: "consent", toolCallId: null }) }, SID));
  assert.equal(readAllSessions({ agentDir: session.agentDir, hubDir: null }).sessions[0]!.question!.full, undefined);
  await session.shutdown();
});

test("nothing is written in gentle-pi's own subfolders or files", async () => {
  const session = pi();
  await session.start();
  const { result } = await session.open();
  const desktop = join(session.agentDir, "desktop");
  assert.deepEqual(readdirSync(desktop), ["pi-command-center-answers"]);
  const view = read(session.agentDir);
  const feed = readFileSync(join(desktop, "sessions", `${SID}.json`), "utf8");
  await answer(view, ANSWERS);
  await result;
  await session.shutdown();
  assert.deepEqual(readdirSync(desktop).sort(), ["pi-command-center-answers", "sessions"]);
  assert.deepEqual(files(join(desktop, "sessions")), [`${SID}.json`]);
  assert.equal(readFileSync(join(desktop, "sessions", `${SID}.json`), "utf8"), feed);
});

const real = await realTool("ask-user-question");

test("the real ask tool takes a two part answer with a multiple choice, own words and a preview", { skip: real.skip }, async () => {
  for (const [given, said] of [
    [ANSWERS, "1. Which one? — Blue\n2. Which extras? — selected: Bell, Flag"],
    [[{ options: [0] }, { options: [1], text: "a horn" }], "1. Which one? — Red\n   selected preview: ```\nred\n```\n2. Which extras? — (custom) a horn — selected: Light"],
  ] as const) {
    const { session, result, view } = await asking(real.tool!);
    assert.equal(view.question!.full, true, "the real list no longer has the shape this package answers");
    assert.deepEqual(await answer(view, given), ACCEPTED);
    assert.equal((await result).content[0].text, said);
    await session.shutdown();
  }
});

test("the real ask tool builds from its own keys the rows a remote answer builds", { skip: real.skip }, async () => {
  const { session, result } = await asking(real.tool!);
  const list = session.screens[0]!.component;
  // Down, Enter: Blue. Space on Bell, two down, Space on Flag, Enter.
  for (const key of ["\x1b[B", "\r", " ", "\x1b[B", "\x1b[B", " ", "\r"]) list.handleInput(key);
  assert.deepEqual((await result).details.answers, ROWS);
  assert.deepEqual(files(ours(session.agentDir)), []);
  await session.shutdown();
});

const choice = await realTool("ask-user-choice");

test("the real closed choice tool, consents and tokens included, stays in its terminal", { skip: choice.skip }, async () => {
  const session = pi();
  await session.start();
  const params = { question: "Authorize?", allowCustomResponse: false, options: [{ label: "Yes", value: "token-abc" }, { label: "No", value: "token-def" }] };
  await session.open(choice.tool!, params, { name: "ask_user_choice" });
  assert.equal(session.screens.length, 1);
  assert.deepEqual(files(ours(session.agentDir)), []);
  await session.shutdown();
});
