import assert from "node:assert/strict";
import { test } from "node:test";
import { receivedRead } from "../../src/protocol/received.ts";

test("another machine's permission prompt is never taken as a question that can be answered whole", () => {
  const asks = (kind: string) => receivedRead({ sessions: [{ id: "s", updatedAt: 1, question: { kind, toolCallId: "call-1", question: "Run it?", options: [{ label: "Yes" }], answerable: false, full: true } }] }, "laptop", (ms) => ms).sessions[0]!.question;
  assert.equal(asks("choice")?.full, true);
  assert.equal(asks("prompt")?.full, undefined);
});

test("T41a validates tool_permission fields received from another machine", () => {
  const longCmd = `cat <<EOF\n${"line\n".repeat(600)}EOF`;
  const read = (question: Record<string, unknown>, answerQuestion = true) =>
    receivedRead(
      { sessions: [{ id: "s", updatedAt: 1, capabilities: { answerQuestion }, question }] },
      "laptop",
      (ms) => ms,
    ).sessions[0]!;

  const base = {
    kind: "prompt",
    toolCallId: "dialog-2",
    question: "Allow command?",
    options: [{ label: "Allow once" }, { label: "Always allow" }, { label: "Deny" }],
    answerable: true,
    remoteKind: "tool_permission",
    actionText: longCmd,
    digest: "sha256:remote-digest",
    allowedOptions: [0, 2],
  };

  const valid = read(base);
  assert.equal(valid.question?.answerable, true);
  assert.equal(valid.capabilities.answerQuestion, true);
  assert.equal(valid.question?.remoteKind, "tool_permission");
  assert.equal(valid.question?.digest, "sha256:remote-digest");
  assert.deepEqual(valid.question?.allowedOptions, [0, 2]);
  assert.equal(valid.question?.actionText, longCmd);
  assert.equal(valid.question?.full, undefined);

  for (const [name, overrides] of Object.entries({
    missingDigest: { digest: undefined },
    badAllowed: { allowedOptions: [0, 9] },
    dupAllowed: { allowedOptions: [2, 2] },
    emptyActionText: { actionText: "" },
    wrongKind: { kind: "consent" },
    answerableFalse: { answerable: false },
  })) {
    const bad = read({ ...base, ...overrides });
    assert.equal(bad.question?.answerable, false, name);
    assert.equal(bad.capabilities.answerQuestion, false, name);
  }
});

test("T35b another machine's turn count is carried, and one that is no count stays absent", () => {
  const read = (turns: unknown) => receivedRead({ sessions: [{ id: "s", updatedAt: 1, turns }] }, "laptop", (ms) => ms).sessions[0]!;
  assert.equal(read(0).turns, 0);
  assert.equal(read(7).turns, 7);
  for (const bad of [undefined, null, -1, 1.5, "7"]) assert.equal("turns" in read(bad), false, String(bad));
});

test("what a session says is pending comes from another machine, and anything not boolean is left unknown", () => {
  const read = (pending: unknown) => receivedRead({ sessions: [{ id: "s", updatedAt: 1, pending }] }, "laptop", (ms) => ms).sessions[0]!.pending;
  assert.deepEqual(read({ messages: false, compacting: true }), { messages: false, compacting: true });
  assert.deepEqual(read({ messages: true, compacting: "yes" }), { messages: true });
  assert.equal(read({ messages: "yes" }), undefined);
  assert.equal(read(undefined), undefined);
});
