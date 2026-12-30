// Against the real gentle-agents and its real daemon on 127.0.0.1, in a disposable agent home.
import assert from "node:assert/strict";
import test from "node:test";
import { daemon, home, session, skip, sleep, until } from "./harness.ts";

async function on(options: Parameters<typeof session>[0]) {
  const s = await session({ gentle: true, ...options });
  await s.start();
  return s;
}

test("session start makes it reachable, with no notice", { skip }, async () => {
  const agentHome = home();
  const d = await daemon(agentHome);
  const s = await on({ agentHome, name: "alpha" });
  await until(async () => await s.alias() === "alpha");
  assert.deepEqual(s.notices.filter((n) => /intercom/i.test(n)), []);
  await s.stop();
  await d.close();
});

test("a taken alias gets a number, and a new session opts in again", { skip }, async () => {
  const agentHome = home();
  const d = await daemon(agentHome);
  const one = await on({ agentHome });
  await until(async () => await one.alias() === "app");
  const two = await on({ agentHome });
  await until(async () => await two.alias() === "app 2");
  await two.emit("session_start", { reason: "resume" });
  await until(async () => await two.alias() === "app 2");
  await one.stop();
  await two.stop();
  await d.close();
});

test("turned off by hand, it stays off, also after a reload", { skip }, async () => {
  const agentHome = home();
  const d = await daemon(agentHome);
  const s = await on({ agentHome });
  await until(async () => await s.alias() === "app");
  await sleep(100);
  await s.command("off");
  await sleep(200);
  assert.equal(await s.alias(), null);
  await s.emit("session_start", { reason: "reload" });
  await sleep(200);
  assert.equal(await s.alias(), null);
  await s.stop();
  await d.close();
});

test("an alias the person chose is left as it is, also after a new name", { skip }, async () => {
  const agentHome = home();
  const d = await daemon(agentHome);
  const s = await session({ agentHome, gentle: true });
  await s.emit("session_start", { reason: "startup" });
  await until(async () => await s.alias() === "app");
  await s.command("off");
  await s.command("on mine");
  s.named.name = "other";
  await s.emit("session_info_changed", { name: "other" });
  await sleep(200);
  assert.equal(await s.alias(), "mine");
  await s.stop();
  await d.close();
});

test("no daemon yet: it tries again until there is one", { skip }, async () => {
  const agentHome = home();
  const s = await on({ agentHome });
  await sleep(300);
  assert.equal(await s.alias(), null);
  const d = await daemon(agentHome);
  await until(async () => await s.alias() === "app");
  assert.deepEqual(s.notices.filter((n) => /intercom/i.test(n)), []);
  await s.stop();
  await d.close();
});

test("a daemon that stops and comes back is joined again, with no notice", { skip }, async () => {
  const agentHome = home();
  let d = await daemon(agentHome);
  const s = await on({ agentHome });
  await until(async () => await s.alias() === "app");
  await d.close();
  await sleep(300);
  assert.equal(await s.alias(), null);
  d = await daemon(agentHome);
  await until(async () => await s.alias() === "app");
  assert.deepEqual(s.notices.filter((n) => /intercom/i.test(n)), []);
  await s.stop();
  await d.close();
});
