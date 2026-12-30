import assert from "node:assert/strict";
import { test } from "node:test";
import { canAnswer } from "../../src/command-center/detail.ts";
import { receivedRead } from "../../src/protocol/received.ts";
import { remoteRequest } from "../../src/remote/wire.ts";
import { pi, read, ROWS, SID } from "../answers/harness.ts";
import { machineDirs, rawHelper, until } from "./helpers.ts";

const request = { kind: "answer_questions", toolCallId: "call-1", answers: [{ options: [1] }, { options: [2, 0] }] };

test("the request travels rebuilt from its known fields", () => {
  assert.deepEqual(remoteRequest({ ...request, extra: 1, answers: [{ options: [1], junk: true }, { text: "a" }] }), { kind: "answer_questions", toolCallId: "call-1", answers: [{ options: [1] }, { text: "a" }] });
  for (const bad of [{ ...request, toolCallId: 1 }, { ...request, answers: "x" }, { ...request, answers: [null] }, { ...request, answers: [{ options: ["0"] }] }, { ...request, answers: [{ text: 2 }] }, { ...request, answers: new Array(5).fill({ text: "a" }) }]) {
    assert.equal(remoteRequest(bad), undefined, JSON.stringify(bad).slice(0, 80));
  }
});

test("the helper answers an open question of its machine", async () => {
  const dirs = machineDirs();
  const session = pi({ agentDir: dirs.agentDir });
  await session.start();
  const { result } = await session.open();
  read(dirs.agentDir);
  const helper = rawHelper(dirs);
  try {
    const published = await until(() => helper.lines.find((l) => l.type === "sessions"), 8000, "sessions");
    assert.equal(published.sessions[0].question.full, true);
    helper.say({ id: 1, sessionId: SID, request });
    const reply = await until(() => helper.lines.find((l) => l.type === "outcome"), 8000, "outcome");
    assert.deepEqual(reply.outcome, { status: "accepted", data: {} });
    assert.deepEqual((await result).details.answers, ROWS);
  } finally {
    helper.child.kill();
    await session.shutdown();
  }
});

test("receivedRead preserves full multi-part questions and answerFull from serve.ts", async () => {
  const dirs = machineDirs();
  const session = pi({ agentDir: dirs.agentDir });
  await session.start();
  await session.open();
  read(dirs.agentDir);
  const helper = rawHelper(dirs);
  try {
    const published = await until(() => helper.lines.find((l) => l.type === "sessions"), 8000, "sessions");
    const got = receivedRead(published, "laptop", (at) => at);
    const s = got.sessions[0]!;
    assert.equal(s.question?.full, true);
    assert.equal(s.capabilities.answerFull, true);
    assert.equal(canAnswer(s), true);
    assert.equal(canAnswer(s, 1), true);
  } finally {
    helper.child.kill();
    await session.shutdown();
  }
});
