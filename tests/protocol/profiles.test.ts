// The `profiles` section and `apply_profile` follow gentle-pi lib/desktop-feed.ts and lib/desktop-feed-actions.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readAllSessions, sendAction } from "../../src/protocol/index.ts";
import { fakeInboxOwner, hubDirOf, publish, publishTower, snapshot, tempDir, towerSnapshot } from "./fixtures.ts";

const item = (name: string) => ({ name, tier: "fast", mode: "standard", orchestrator: { model: "openai/gpt-x", thinking: "high", tier: "fast" }, roles: [], truncated: false });
const profiles = { active: "fast one", default: "careful", items: [item("fast one"), item("careful")], truncated: false };

test("a session's published profiles are read, and can be applied only where its inbox listens", async () => {
  const agentDir = tempDir();
  publish(agentDir, { ...snapshot(), profiles } as never);
  const hubDir = hubDirOf(tempDir());
  publishTower(hubDir, towerSnapshot({}, "tower-only"));
  const before = readAllSessions({ agentDir, hubDir: null }).sessions[0]!;
  assert.ok(!before.capabilities.applyProfile, "nobody listens yet");

  const owner = fakeInboxOwner(agentDir, "sess-1", (action) => ({ ok: true, data: { profile: "careful", mode: "session", status: "applied", notes: [], echo: action.args } }));
  try {
    const [session] = readAllSessions({ agentDir, hubDir: null }).sessions;
    assert.deepEqual(session!.profiles, { active: "fast one", default: "careful", truncated: false, items: [{ name: "fast one", about: "openai/gpt-x · high · fast" }, { name: "careful", about: "openai/gpt-x · high · fast" }] });
    assert.equal(session!.capabilities.applyProfile, true);
    assert.equal(readAllSessions({ agentDir: null, hubDir }).sessions[0]!.profiles, null);
    assert.ok(!readAllSessions({ agentDir: null, hubDir }).sessions[0]!.capabilities.applyProfile);

    const outcome = await sendAction(session!, { kind: "apply_profile", name: "careful", confirmation: "tok" });
    assert.equal(outcome.status, "accepted");
    assert.deepEqual((outcome as { data: Record<string, unknown> }).data.echo, { name: "careful", confirmation: "tok" });
    const refused = await sendAction(session!, { kind: "apply_profile", name: "x".repeat(129) });
    assert.equal(refused.status === "rejected" && refused.code, "invalid_action");
  } finally { owner.close(); }
});

test("a feed with no readable profile store offers none", () => {
  const agentDir = tempDir();
  publish(agentDir, { ...snapshot(), profiles: null } as never);
  assert.equal(readAllSessions({ agentDir, hubDir: null }).sessions[0]!.profiles, null);
});
