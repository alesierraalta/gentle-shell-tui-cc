import assert from "node:assert/strict";
import { test } from "node:test";
import { createOpenSessionController } from "../../src/open-session/controller.ts";

const REPOS = [
  { path: "/work/AcmeShop", name: "AcmeShop", label: "AcmeShop" },
  { path: "/work/beta", name: "beta", label: "beta" },
];

test("opens in matched repo, deduplicates same request in one turn, caps at 3 per turn", async () => {
  const starts: Array<{ cwd: string; text: string | null }> = [];
  const ctrl = createOpenSessionController({
    env: {},
    home: "/home/u",
    listRepos: async () => ({ repos: REPOS, incomplete: false }),
    createHerdr: () => ({
      async start(cwd: string, text: string | null) {
        starts.push({ cwd, text });
        return { ok: true as const, tabId: `w1:t${starts.length}` };
      },
    }),
  });

  const r1 = await ctrl.execute({ repository: "acme shop", message: "hello" });
  assert.equal(r1.isError, false);
  assert.match(r1.text, /AcmeShop/);
  assert.equal(starts.length, 1);

  const r1dup = await ctrl.execute({ repository: "acme shop", message: "hello" });
  assert.equal(r1dup.isError, false);
  assert.equal(starts.length, 1);

  assert.equal((await ctrl.execute({ repository: "AcmeShop", message: "second" })).isError, false);
  assert.equal((await ctrl.execute({ repository: "beta", message: "third" })).isError, false);
  assert.equal(starts.length, 3);

  const r4 = await ctrl.execute({ repository: "beta", message: "fourth" });
  assert.equal(r4.isError, true);
  assert.match(r4.text, /3/);
  assert.equal(starts.length, 3);

  // Any later input (including cc's source "extension") resets the turn budget
  ctrl.onInput();
  const r5 = await ctrl.execute({ repository: "beta", message: "after reset" });
  assert.equal(r5.isError, false);
  assert.equal(starts.length, 4);
});

test("session opened by open_session with a message ignores the first input event as its own prompt", async () => {
  const starts: string[] = [];
  const ctrl = createOpenSessionController({
    env: { PCC_OPENED_BY_TOOL: "message" },
    home: "/home/u",
    listRepos: async () => ({ repos: REPOS, incomplete: false }),
    createHerdr: () => ({
      async start(cwd: string) {
        starts.push(cwd);
        return { ok: true as const, tabId: "w1:t1" };
      },
    }),
  });

  assert.equal((await ctrl.execute({ repository: "AcmeShop" })).isError, true);
  // First input is the launch message from session.prompt() -> still blocked
  ctrl.onInput();
  assert.equal((await ctrl.execute({ repository: "AcmeShop" })).isError, true);
  assert.equal(starts.length, 0);
  // Second input is a real user message -> allowed
  ctrl.onInput();
  assert.equal((await ctrl.execute({ repository: "AcmeShop" })).isError, false);
  assert.equal(starts.length, 1);
});

test("session opened by open_session without a message lifts the block on the first input event", async () => {
  const starts: string[] = [];
  const ctrl = createOpenSessionController({
    env: { PCC_OPENED_BY_TOOL: "empty" },
    home: "/home/u",
    listRepos: async () => ({ repos: REPOS, incomplete: false }),
    createHerdr: () => ({
      async start(cwd: string) {
        starts.push(cwd);
        return { ok: true as const, tabId: "w1:t1" };
      },
    }),
  });

  assert.equal((await ctrl.execute({ repository: "AcmeShop" })).isError, true);
  ctrl.onInput();
  assert.equal((await ctrl.execute({ repository: "AcmeShop" })).isError, false);
  assert.equal(starts.length, 1);
});

test("without Herdr says it cannot; uncertain start is reported as uncertain and not retried", async () => {
  const noHerdr = createOpenSessionController({
    env: {},
    home: "/home/u",
    listRepos: async () => ({ repos: REPOS, incomplete: false }),
    createHerdr: () => null,
  });
  const r1 = await noHerdr.execute({ repository: "AcmeShop" });
  assert.equal(r1.isError, true);
  assert.match(r1.text, /Herdr/i);

  let attempts = 0;
  const uncertain = createOpenSessionController({
    env: {},
    home: "/home/u",
    listRepos: async () => ({ repos: REPOS, incomplete: false }),
    createHerdr: () => ({
      async start() {
        attempts++;
        return { ok: false as const, unknown: true, why: "Herdr didn't answer" };
      },
    }),
  });
  const r2 = await uncertain.execute({ repository: "AcmeShop" });
  assert.equal(r2.isError, true);
  assert.match(r2.text, /uncertain/i);
  assert.equal(attempts, 1);
});

test("not-found message warns when the repository list may be incomplete", async () => {
  const ctrl = createOpenSessionController({
    env: {},
    home: "/home/u",
    listRepos: async () => ({ repos: REPOS, incomplete: true }),
    createHerdr: () => null,
  });
  const r = await ctrl.execute({ repository: "missing" });
  assert.equal(r.isError, true);
  assert.match(r.text, /incomplete/i);
});

test("refuses messages over 4,000 characters with guidance", async () => {
  const ctrl = createOpenSessionController({
    env: {},
    home: "/home/u",
    listRepos: async () => ({ repos: REPOS, incomplete: false }),
    createHerdr: () => ({
      async start() {
        return { ok: true as const, tabId: "w1:t1" };
      },
    }),
  });
  const r = await ctrl.execute({ repository: "AcmeShop", message: "a".repeat(4_001) });
  assert.equal(r.isError, true);
  assert.match(r.text, /4000 characters|4,000 characters/i);
});

test("refuses messages with a null byte and does not call herdr.start", async () => {
  let started = 0;
  const ctrl = createOpenSessionController({
    env: {},
    home: "/home/u",
    listRepos: async () => ({ repos: REPOS, incomplete: false }),
    createHerdr: () => ({
      async start() {
        started++;
        return { ok: true as const, tabId: "w1:t1" };
      },
    }),
  });
  const r = await ctrl.execute({ repository: "AcmeShop", message: "hello\0world" });
  assert.equal(r.isError, true);
  assert.equal(started, 0);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("four parallel calls to different folders open only three, resolving out of order", async () => {
  const repos = [
    { path: "/work/r1", name: "r1", label: "r1" },
    { path: "/work/r2", name: "r2", label: "r2" },
    { path: "/work/r3", name: "r3", label: "r3" },
    { path: "/work/r4", name: "r4", label: "r4" },
  ];
  const starts: Array<{ cwd: string; gate: ReturnType<typeof deferred<{ ok: true; tabId: string }>> }> = [];
  const ctrl = createOpenSessionController({
    env: {},
    home: "/home/u",
    listRepos: async () => ({ repos, incomplete: false }),
    createHerdr: () => ({
      async start(cwd: string) {
        const gate = deferred<{ ok: true; tabId: string }>();
        starts.push({ cwd, gate });
        return gate.promise;
      },
    }),
  });

  const p1 = ctrl.execute({ repository: "r1" });
  const p2 = ctrl.execute({ repository: "r2" });
  const p3 = ctrl.execute({ repository: "r3" });
  const p4 = ctrl.execute({ repository: "r4" });

  // Wait for listRepos() microtasks to run and starts to be dispatched
  await new Promise((r) => setImmediate(r));
  assert.equal(starts.length, 3);

  // Resolve out of order: 3, 1, 2
  starts[2]!.gate.resolve({ ok: true, tabId: "w1:t3" });
  starts[0]!.gate.resolve({ ok: true, tabId: "w1:t1" });
  starts[1]!.gate.resolve({ ok: true, tabId: "w1:t2" });

  const results = await Promise.all([p1, p2, p3, p4]);
  assert.equal(results.filter((r) => !r.isError).length, 3);
  assert.equal(results[3]!.isError, true);
  assert.match(results[3]!.text, /3/);
});

test("two identical parallel calls open only one session", async () => {
  const gate = deferred<{ ok: true; tabId: string }>();
  let calls = 0;
  const ctrl = createOpenSessionController({
    env: {},
    home: "/home/u",
    listRepos: async () => ({ repos: REPOS, incomplete: false }),
    createHerdr: () => ({
      async start() {
        calls++;
        return gate.promise;
      },
    }),
  });

  const p1 = ctrl.execute({ repository: "AcmeShop", message: "hi" });
  const p2 = ctrl.execute({ repository: "acme shop", message: "hi" });
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 1);

  gate.resolve({ ok: true, tabId: "w1:t1" });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.isError, false);
  assert.equal(r2.isError, false);
  assert.equal(r1.text, r2.text);
  assert.equal(calls, 1);
});

test("a new user turn during a pending failed start does not alter the new turn count", async () => {
  type StartOutcome = { ok: true; tabId: string } | { ok: false; unknown: boolean; why: string };
  const gates = [
    deferred<StartOutcome>(),
    deferred<StartOutcome>(),
    deferred<StartOutcome>(),
    deferred<StartOutcome>(),
    deferred<StartOutcome>(),
  ];
  let idx = 0;
  const ctrl = createOpenSessionController({
    env: {},
    home: "/home/u",
    listRepos: async () => ({
      repos: [
        { path: "/work/r1", name: "r1", label: "r1" },
        { path: "/work/r2", name: "r2", label: "r2" },
        { path: "/work/r3", name: "r3", label: "r3" },
        { path: "/work/r4", name: "r4", label: "r4" },
      ],
      incomplete: false,
    }),
    createHerdr: () => ({
      async start() {
        return gates[idx++]!.promise as Promise<any>;
      },
    }),
  });

  // Turn 1: start a request that stays pending
  const oldReq = ctrl.execute({ repository: "r1" });
  await new Promise((r) => setImmediate(r));
  assert.equal(idx, 1);

  // User starts Turn 2 while Turn 1's start is still pending
  ctrl.onInput();
  const t2p1 = ctrl.execute({ repository: "r1" });
  const t2p2 = ctrl.execute({ repository: "r2" });
  const t2p3 = ctrl.execute({ repository: "r3" });
  await new Promise((r) => setImmediate(r));
  assert.equal(idx, 4);

  // Old Turn 1 start fails definitely during Turn 2: must NOT free a slot in Turn 2
  gates[0]!.resolve({ ok: false, unknown: false, why: "boom" });
  const oldRes = await oldReq;
  assert.equal(oldRes.isError, true);

  // Turn 2 must still be capped at 3
  const t2p4 = await ctrl.execute({ repository: "r4" });
  assert.equal(t2p4.isError, true);
  assert.match(t2p4.text, /3/);
  assert.equal(idx, 4);

  gates[1]!.resolve({ ok: true, tabId: "w1:t1" });
  gates[2]!.resolve({ ok: true, tabId: "w1:t2" });
  gates[3]!.resolve({ ok: true, tabId: "w1:t3" });
  const t2Results = await Promise.all([t2p1, t2p2, t2p3]);
  assert.equal(t2Results.every((r) => !r.isError), true);
});
