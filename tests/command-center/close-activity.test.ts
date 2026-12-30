// A session used after Close was pressed stays open, also when the use is over before anyone looks (T35b).
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { Launches } from "../../src/command-center/launches.ts";
import { newDrafts } from "../../src/command-center/view.ts";
import type { SessionView } from "../../src/protocol/index.ts";
import { sessionKey } from "../../src/protocol/sessions.ts";
import { open, session } from "./harness.ts";

const UNDO = 5 * 60_000;
const before = { said: { text: "Done.", at: 100 }, recent: { asked: "first" } };
const after = { said: { text: "MANGO", at: 200 }, recent: { asked: "second" } };
const quiet = (overrides: Partial<SessionView> = {}) => session("alpha", { state: "idle", herdr: { paneId: "w1:p1" }, pid: 41, ...before, ...overrides });
const beta = () => session("beta", { state: "idle" });
const USED = /“alpha” didn't close: it is working again\. It is still here\./;
const UNCHECKED = /“alpha” didn't close: it could not be checked\. It is still here\./;

async function closing(t: TestContext, first = quiet(), confirm = false) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  const drafts = newDrafts();
  const ui = open([first, beta()], { cols: 150, rows: 50, drafts });
  ui.screen();
  ui.card("alpha-repo");
  t.mock.timers.tick(1000);
  ui.click("Close session");
  await ui.tick();
  await ui.tick();
  ui.screen();
  if (confirm) {
    t.mock.timers.tick(700);
    ui.hit("y");
    await ui.tick();
  }
  const launches = drafts.launches!;
  const launch = [...launches.all.values()][0]!;
  const wait = async (ms = UNDO) => { t.mock.timers.tick(ms); await ui.tick(); await ui.tick(); };
  /** cc is closed: only this is left to read the session. */
  const leave = (now: SessionView) => {
    const told: string[] = [];
    ui.center.dispose();
    launch.close!.now = () => now;
    launches.notify = (text) => told.push(text);
    return told;
  };
  return { ui, wait, leave };
}

test("a turn between two refreshes, with cc open, keeps it open and says why", async (t) => {
  const { ui, wait } = await closing(t);
  ui.update([quiet(after), beta()]);
  assert.match(ui.screen(), USED);
  await wait();
  assert.equal(ui.closed.length, 0);
});

test("a turn while cc is closed keeps it open", async (t) => {
  const { ui, wait, leave } = await closing(t);
  const told = leave(quiet(after));
  await wait();
  assert.equal(ui.closed.length, 0);
  assert.match(told.join("\n"), USED);
});

test("a turn just before the deadline, not yet drawn, keeps it open", async (t) => {
  const { ui, wait } = await closing(t);
  await wait(UNDO - 1);
  ui.state.sessions = [quiet(after), beta()];
  await wait(1);
  assert.equal(ui.closed.length, 0);
  assert.match(ui.screen(), USED);
});

test("a published turn counts as activity too", async (t) => {
  const turn = (text: string, at: number) => quiet({ said: null, recent: {}, messages: [{ from: "agent", to: null, text, at }] });
  const { ui, wait } = await closing(t, turn("Done.", 100));
  ui.update([turn("Done.", 200), beta()]);
  await wait();
  assert.equal(ui.closed.length, 0);
});

test("the first turn of a session that had none keeps it open", async (t) => {
  const { ui, wait } = await closing(t, quiet({ said: null, recent: {}, cost: 0 }));
  ui.update([quiet({ said: null, recent: { asked: "hello" }, cost: 0 }), beta()]);
  await wait();
  assert.equal(ui.closed.length, 0);
});

test("a republish without activity still closes", async (t) => {
  const { ui, wait } = await closing(t);
  ui.update([quiet({ updatedAt: 99_999, contextPercent: 10, project: { cwd: "/work/alpha-repo", branch: "other", dirty: 3 } }), beta()]);
  await wait();
  assert.equal(ui.closed.length, 1);
});

test("evidence gone at the deadline keeps it open", async (t) => {
  const { ui, wait, leave } = await closing(t);
  const told = leave(quiet({ said: null, recent: {} }));
  await wait();
  assert.equal(ui.closed.length, 0);
  assert.match(told.join("\n"), UNCHECKED);
});

test("a transcript that can't be read at the deadline keeps it open", async (t) => {
  const { ui, wait } = await closing(t);
  ui.update([quiet({ recent: { failed: true } }), beta()]);
  await wait();
  assert.equal(ui.closed.length, 0);
  assert.match(ui.screen(), UNCHECKED);
});

test("no evidence at all keeps it open", async (t) => {
  const nothing = () => { const s = quiet({ said: null, cost: 0 }); delete s.recent; return s; };
  const { ui, wait } = await closing(t, nothing());
  await wait();
  assert.equal(ui.closed.length, 0);
  assert.match(ui.screen(), UNCHECKED);
});

test("confirmed while working, its own answer doesn't call the close off", async (t) => {
  const { ui, wait } = await closing(t, quiet({ state: "working" }), true);
  ui.update([quiet({ said: after.said, cost: 2 }), beta()]);
  await wait();
  assert.equal(ui.closed.length, 1);
});

test("confirmed while working, a new prompt calls it off", async (t) => {
  const { ui, wait } = await closing(t, quiet({ state: "working" }), true);
  ui.update([quiet(after), beta()]);
  await wait();
  assert.equal(ui.closed.length, 0);
});

const unsaid = (turns: number, overrides: Partial<SessionView> = {}) => {
  const s = quiet({ turns, said: null, cost: 0, ...overrides });
  delete s.recent;
  return s;
};

test("a new session, with no turn and no transcript, closes", async (t) => {
  const { ui, wait } = await closing(t, unsaid(0));
  await wait();
  assert.equal(ui.closed.length, 1);
});

test("a turn that leaves the same last words keeps it open", async (t) => {
  const { ui, wait, leave } = await closing(t, quiet({ turns: 3 }));
  const told = leave(quiet({ turns: 4 }));
  await wait();
  assert.equal(ui.closed.length, 0);
  assert.match(told.join("\n"), USED);
});

test("fewer turns than at Close counts as used", async (t) => {
  const { ui, wait } = await closing(t, quiet({ turns: 3 }));
  ui.update([quiet({ turns: 2 }), beta()]);
  await wait();
  assert.equal(ui.closed.length, 0);
  assert.match(ui.screen(), USED);
});

test("the same count closes though the transcript can't be read", async (t) => {
  const { ui, wait } = await closing(t, quiet({ turns: 3 }));
  ui.update([quiet({ turns: 3, said: null, recent: { failed: true } }), beta()]);
  await wait();
  assert.equal(ui.closed.length, 1);
});

test("a prompt not yet answered, so not counted, keeps it open", async (t) => {
  const { ui, wait } = await closing(t, quiet({ turns: 3 }));
  ui.update([quiet({ turns: 3, recent: after.recent }), beta()]);
  await wait();
  assert.equal(ui.closed.length, 0);
});

for (const [side, then, is] of [["at Close", undefined, 4], ["now", 3, undefined]] as const) {
  test(`with no count ${side}, the evidence decides`, async (t) => {
    const { ui, wait } = await closing(t, unsaid(0, { turns: then }));
    ui.update([unsaid(0, { turns: is }), beta()]);
    await wait();
    assert.equal(ui.closed.length, 0);
    assert.match(ui.screen(), UNCHECKED);
  });
}

test("confirmed while working, the turns it goes on to count don't call the close off", async (t) => {
  const { ui, wait } = await closing(t, quiet({ state: "working", turns: 3 }), true);
  ui.update([quiet({ turns: 6, said: after.said, cost: 2 }), beta()]);
  await wait();
  assert.equal(ui.closed.length, 1);
});

test("confirmed while working, fewer turns calls it off", async (t) => {
  const { ui, wait } = await closing(t, quiet({ state: "working", turns: 3 }), true);
  ui.update([quiet({ turns: 2 }), beta()]);
  await wait();
  assert.equal(ui.closed.length, 0);
});

// A prompt counts only when it was written after Close: `pressed` is the clock just after it was.
const userTurn = (text: string, at: number | null) => ({ from: "user" as const, to: null, text, at });
const reply = { from: "agent" as const, to: null, text: "Done.", at: 0 };
const bare = (overrides: Partial<SessionView>) => { const s = quiet({ said: null, cost: 0, updatedAt: 0, ...overrides }); if (!overrides.recent) delete s.recent; return s; };
const asked = (text: string, askedAt: number) => ({ recent: { asked: text, askedAt } });

async function working(t: TestContext, first: SessionView, open: boolean) {
  const c = await closing(t, first, true);
  const pressed = Date.now();
  /** The deadline, with this published by then, and cc open or shut. */
  const deadline = async (now: SessionView) => {
    let told: string[] | undefined;
    if (open) c.ui.update([now, beta()]);
    else told = c.leave(now);
    await c.wait();
    return { closed: c.ui.closed.length, said: told ? told.join("\n") : c.ui.screen() };
  };
  return { pressed, deadline };
}

for (const cc of ["open", "shut"] as const) {
  const is = cc === "open";

  test(`cc ${cc}: the hub showing the turn's own prompt only when it ends doesn't call the close off`, async (t) => {
    const { pressed, deadline } = await working(t, bare({ state: "working", messages: [reply] }), is);
    const { closed } = await deadline(bare({ messages: [reply, userTurn("do it", pressed - 500), reply] }));
    assert.equal(closed, 1);
  });

  test(`cc ${cc}: without a hub, a working session closes after its own turn`, async (t) => {
    const { pressed, deadline } = await working(t, quiet({ state: "working", ...asked("do it", 10) }), is);
    const { closed } = await deadline(quiet({ said: after.said, cost: 2, ...asked("do it", Math.min(10, pressed)) }));
    assert.equal(closed, 1);
  });

  for (const [when, state, turns] of [["finished", "idle", 4], ["still running", "working", 3]] as const) {
    test(`cc ${cc}: the same text sent again, ${when}, keeps it open`, async (t) => {
      const { pressed, deadline } = await working(t, quiet({ state: "working", turns: 3, ...asked("continue", 10) }), is);
      const { closed, said } = await deadline(quiet({ state, turns, ...asked("continue", pressed + 1) }));
      assert.equal(closed, 0);
      assert.match(said, USED);
    });
  }

  test(`cc ${cc}: the same text sent again, shown by the hub, keeps it open`, async (t) => {
    const { pressed, deadline } = await working(t, bare({ state: "working", messages: [userTurn("continue", 10)] }), is);
    const { closed } = await deadline(bare({ messages: [userTurn("continue", 10), reply, userTurn("continue", pressed + 1)] }));
    assert.equal(closed, 0);
  });

  for (const [side, off, closes] of [["before", -1, 1], ["after", 1, 0]] as const) {
    test(`cc ${cc}: a prompt sent a moment ${side} Close, seen only later`, async (t) => {
      const { pressed, deadline } = await working(t, quiet({ state: "working", ...asked("first", 10) }), is);
      const { closed } = await deadline(quiet(asked("second", pressed + off)));
      assert.equal(closed, closes);
    });
  }
}

test("a prompt with no time is compared by its text, though the hub's carry theirs", async (t) => {
  const { deadline } = await working(t, quiet({ state: "working", messages: [userTurn("first", 10)] }), true);
  const { closed } = await deadline(quiet({ messages: [userTurn("first", 10)], recent: after.recent }));
  assert.equal(closed, 0);
});

test("a hub prompt with no time still calls the close off", async (t) => {
  const { deadline } = await working(t, bare({ state: "working", messages: [reply] }), true);
  const { closed } = await deadline(bare({ messages: [userTurn("go", null)] }));
  assert.equal(closed, 0);
});

/** A close of another machine's session, whose times are all off cc's clock by `skew`. */
async function away(t: TestContext, skew: number, was: Partial<SessionView>, now: Partial<SessionView>) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000_000 });
  const published = (over: Partial<SessionView>) => quiet({ machine: "laptop", said: null, updatedAt: 10_000_000 + skew, ...over });
  const then = published({ state: "working", ...was });
  const launches = new Launches();
  const closed: unknown[] = [];
  launches.close({ key: sessionKey(then), id: then.id, name: "alpha", away: "laptop", cwd: then.project.cwd, file: null }, {
    target: { paneId: "w1:p1", pid: 41, machine: "laptop" }, cuts: ["working"], was: then, drafts: newDrafts(), machine: "pc",
    herdr: { close: async (target: unknown) => { closed.push(target); return "closed"; } } as never,
    now: () => published(now),
  });
  await launches.finish();
  return closed.length;
}

for (const [clock, skew] of [["an hour ahead", 3_600_000], ["an hour behind", -3_600_000]] as const) {
  const t0 = 10_000_000 + skew;
  test(`another machine ${clock}: its own turn's prompt doesn't call the close off`, async (t) => {
    const known = asked("do it", t0 - 1000);
    assert.equal(await away(t, skew, { updatedAt: t0 - 2000, ...known }, { state: "idle", ...known, messages: [userTurn("do it", t0 - 1000)] }), 1);
  });

  test(`another machine ${clock}: a later prompt calls it off`, async (t) => {
    assert.equal(await away(t, skew, asked("continue", t0 - 1000), asked("continue", t0 + 1)), 0);
  });
}

// What the session holds and no transcript shows: it stays, and cc says why.
for (const cc of ["open", "shut"] as const) {
  for (const [pending, why] of [[{ messages: true }, "a message is waiting in it"], [{ compacting: true }, "it is compacting"]] as const) {
    test(`cc ${cc}: at the deadline ${why} keeps it open`, async (t) => {
      const c = await closing(t);
      const held = quiet({ pending });
      let told: string[] | undefined;
      if (cc === "open") c.ui.update([held, beta()]);
      else told = c.leave(held);
      await c.wait(1000);
      assert.doesNotMatch(told ? told.join("\n") : c.ui.screen(), /didn't close/);
      await c.wait();
      assert.equal(c.ui.closed.length, 0);
      assert.match(told ? told.join("\n") : c.ui.screen().replace(/\s+/g, " "), new RegExp(`“alpha” didn't close: ${why}\\. It is still here\\.`));
    });
  }
}

test("nothing pending, or nothing said of it, closes", async (t) => {
  const c = await closing(t, quiet({ pending: { messages: false, compacting: false } }));
  await c.wait();
  assert.equal(c.ui.closed.length, 1);
});
