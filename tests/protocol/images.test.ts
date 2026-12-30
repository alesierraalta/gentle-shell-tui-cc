import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { type ActionRequest, sendAction } from "../../src/protocol/actions.ts";
import { receivedRead } from "../../src/protocol/received.ts";
import { readAllSessions } from "../../src/protocol/sessions.ts";
import { readSessions } from "../../src/protocol/reader.ts";
import { inboxDir } from "../../src/protocol/wire.ts";
import { fakeInboxOwner, hubDirOf, publish, publishTower, snapshot, tempDir, towerSnapshot } from "./fixtures.ts";

const image = { path: "/tmp/x/image.png", mimeType: "image/png" as const };
const prompt = (images: unknown): ActionRequest => ({ kind: "send_prompt", text: "look", images } as ActionRequest);

function feed(capabilities: unknown) {
  const agentDir = tempDir("pcc-images-feed-");
  publish(agentDir, snapshot(capabilities === undefined ? {} : ({ capabilities } as object), "sess-1"));
  const seen: unknown[] = [];
  const owner = fakeInboxOwner(agentDir, "sess-1", (action) => { seen.push(action); return { ok: true, data: {} }; });
  return { agentDir, owner, seen, session: () => readSessions(agentDir).sessions[0]! };
}

test("sendImages is read fail-closed", () => {
  for (const [published, expected] of [[{ sendImages: true }, true], [undefined, undefined], [{ sendImages: "true" }, undefined], [{}, undefined]] as const) {
    const f = feed(published);
    assert.equal(f.session().capabilities.sendImages, expected);
    f.owner.close();
  }
});

test("a session also in the tower keeps the capability", () => {
  const f = feed({ sendImages: true });
  const hubDir = hubDirOf(f.agentDir);
  publishTower(hubDir, towerSnapshot({}, "sess-1"));
  assert.equal(readAllSessions({ agentDir: f.agentDir, hubDir }).sessions[0]!.capabilities.sendImages, true);
  f.owner.close();
});

test("another machine's capability is read fail-closed", () => {
  const can = (capabilities: object) => receivedRead({ sessions: [{ id: "s", updatedAt: 1, capabilities }], skipped: [] }, "far", (at) => at).sessions[0]!.capabilities.sendImages;
  assert.equal(can({ sendMessage: true, sendImages: true }), true);
  assert.equal(can({ sendMessage: true }), undefined);
  assert.equal(can({ sendImages: true }), undefined);
});

test("images reach the session in exactly the publisher's shape", async () => {
  const f = feed({ sendImages: true });
  const outcome = await sendAction(f.session(), prompt([{ ...image, name: "shot", size: 4 }]));
  assert.equal(outcome.status, "accepted");
  assert.deepEqual((f.seen[0] as { args: unknown }).args, { text: "look", images: [image] });
  f.owner.close();
});

test("a session without the capability gets nothing", async () => {
  const f = feed(undefined);
  const outcome = await sendAction(f.session(), prompt([image]));
  assert.deepEqual([outcome.status, outcome.status === "rejected" && outcome.code], ["rejected", "unsupported"]);
  assert.equal(f.seen.length, 0);
  assert.deepEqual(readdirSync(inboxDir(f.agentDir, "sess-1")).filter((n) => n.endsWith(".json") && n !== "owner.json"), []);
  f.owner.close();
});

test("images never go by the tower", async () => {
  const hubDir = hubDirOf(tempDir("pcc-images-tower-"));
  publishTower(hubDir, towerSnapshot({}, "sess-1"));
  const outcome = await sendAction({ id: "sess-1", hubDir, capabilities: { sendImages: true } }, prompt([image]), { timeoutMs: 100 });
  assert.equal(outcome.status, "unavailable");
});

test("a list the publisher would refuse is refused here", async () => {
  const f = feed({ sendImages: true });
  for (const images of [[], "x", [{ path: "relative.png", mimeType: "image/png" }], [{ path: "/a.bmp", mimeType: "image/bmp" }], [null]]) {
    const outcome = await sendAction(f.session(), prompt(images));
    assert.equal(outcome.status === "rejected" && outcome.code, "invalid_action", JSON.stringify(images));
  }
  assert.equal(f.seen.length, 0);
  f.owner.close();
});
