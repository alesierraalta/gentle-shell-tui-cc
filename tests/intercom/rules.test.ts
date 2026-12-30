// The rules that need no intercom: who asks, when, and how often.
import assert from "node:assert/strict";
import test from "node:test";
import { CHANNEL, home, type Request, session, sleep, until } from "./harness.ts";

/** An owner that answers like gentle-pi's, without a daemon. */
function owner(s: Awaited<ReturnType<typeof session>>) {
  const state = { alias: null as string | null };
  s.events.on(CHANNEL, ({ action, respond }: Request) => {
    if (action.action === "on") state.alias = action.alias!;
    respond(Promise.resolve({ state: { on: state.alias !== null, alias: state.alias, activationId: null } }));
  });
  return state;
}

async function quiet(options: Parameters<typeof session>[0]) {
  const s = await session(options);
  const state = owner(s);
  await s.start();
  await sleep(150);
  await s.stop();
  assert.equal(s.asked.length, 0);
  assert.equal(state.alias, null);
}

test("off unless the config says true: absent, invalid or anything else asks nothing", async () => {
  for (const text of [null, "not json", "{}", '{"reachable":"true"}', '{"reachable":false}', "null"]) await quiet({ agentHome: home(text) });
});

test("only an interactive session: print, json and RPC ask nothing", async () => {
  for (const mode of ["print", "json", "rpc"]) await quiet({ mode });
});

test("only a root session: a subagent asks nothing", async () => {
  await quiet({ child: true });
});

test("the session's name is the alias, else its folder", async () => {
  for (const [options, alias] of [[{ name: "Plan día" }, "Plan dia"], [{ cwd: "/work/my-app" }, "my-app"]] as const) {
    const s = await session(options);
    const state = owner(s);
    await s.start();
    await until(() => state.alias);
    await s.stop();
    assert.equal(state.alias, alias);
  }
});

test("nobody answering, as with gentle-pi 5.4.0: a few attempts, then nothing, without a word", async () => {
  const s = await session();
  await s.start();
  await sleep(500);
  const asked = s.asked.length;
  assert.ok(asked >= 2 && asked <= 5, `${asked} attempts`);
  assert.ok(s.asked.every((r) => r.action.action === "state"));
  await sleep(200);
  assert.equal(s.asked.length, asked);
  assert.deepEqual(s.notices, []);
  await s.stop();
});

test("it waits for gentle-pi to answer before asking to be on", async () => {
  const s = await session();
  await s.start();
  await until(() => s.asked.length);
  const state = owner(s);
  await until(() => state.alias);
  await s.stop();
});

test("a new name tries again when nothing is on", async () => {
  const s = await session();
  await s.start();
  await sleep(500);
  const state = owner(s);
  s.named.name = "renamed";
  await s.emit("session_info_changed", { name: "renamed" });
  await until(() => state.alias);
  assert.equal(state.alias, "renamed");
  await s.stop();
});

test("a session that ends stops asking, and it is never a tool", async () => {
  const s = await session();
  owner(s);
  await s.start();
  await until(() => s.asked.length > 2);
  await s.stop();
  const asked = s.asked.length;
  await sleep(150);
  assert.equal(s.asked.length, asked);
  assert.deepEqual(s.tools, []);
});
