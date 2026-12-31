// Parity rows C18, C21, C30, C41 and C45 (docs/parity.md), through the overlay as Pi drives it.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { ExchangeView, SessionView } from "../../src/protocol/index.ts";
import { busy, KEY, open, session } from "./harness.ts";

const tagged = { fg: (color: string, text: string) => `\u001b]8;;${color}\u0007${text}`, bold: (text: string) => text };
/** The colour the frame painted this text with. */
const colorOf = (lines: string[], text: string) => [...lines.join("\n").matchAll(/\u001b\]8;;([a-zA-Z]+)\u0007([^\u001b\n]*)/g)].filter((m) => m[2]!.includes(text)).map((m) => m[1]);
const idle = (id: string, overrides: Partial<SessionView> = {}) => session(id, { state: "idle", ...overrides });
const clock = (t: TestContext) => t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-12-28T12:00:00.000Z") });
const said = (from: string, to: string, text: string, at = Date.now()): ExchangeView => ({ from: { sessionId: from, label: null }, to: { sessionId: to, label: null }, text, at });
type Open = ReturnType<typeof open>;
/** Lets `ms` pass in frames, drawing each one asked for, as Pi does; returns how many there were. */
function pass(t: TestContext, h: Open, ms: number): number {
  const before = h.state.renders;
  for (let spent = 0; spent < ms; spent += 100) {
    const asked = h.state.renders;
    t.mock.timers.tick(100);
    if (h.state.renders > asked) h.lines();
  }
  return h.state.renders - before;
}
const fits = (h: Open) => {
  const lines = h.lines();
  assert.equal(lines.length, h.state.rows);
  for (const line of lines) assert.equal(visibleWidth(line), h.state.cols, line);
};

test("the machine's box is headed by this computer, its system and its session count (C41)", () => {
  const h = open([idle("web"), idle("api")]);
  assert.match(h.screen(), /This computer +(Linux|macOS|Windows), 2 sessions/);
  const away = open([idle("web", { machine: "laptop" })]);
  assert.match(away.screen(), /laptop +1 session/);
});

test("a working session's mark pulses in place, a few times a second at most (C45)", (t) => {
  clock(t);
  const h = open([session("web"), idle("api")], { theme: tagged });
  const first = h.center.render(80);
  const text = h.screen();
  assert.deepEqual(colorOf(first, "●"), ["accent"]);
  t.mock.timers.tick(600);
  assert.deepEqual(colorOf(h.center.render(80), "●"), ["dim"]);
  assert.equal(h.screen(), text, "nothing moves, and the word still says it");
  const frames = pass(t, h, 6000);
  assert.ok(frames >= 8 && frames <= 12, `${frames} frames in 6 s`);
});

test("nothing is redrawn while nothing moves, out of sight, or once closed (C45)", (t) => {
  clock(t);
  const still = open([idle("web"), session("api", { state: "waiting" })]);
  still.lines();
  assert.equal(pass(t, still, 10_000), 0);

  const helped = open([session("web")]);
  helped.press("\x1bh");
  helped.lines();
  assert.equal(pass(t, helped, 3000), 0);

  const small = open([session("web")], { cols: 39 });
  small.lines();
  assert.equal(pass(t, small, 3000), 0);

  const closed = open([session("web")]);
  closed.lines();
  closed.center.dispose();
  assert.equal(pass(t, closed, 3000), 0);
});

test("a message that arrives travels to its recipient's card, is told there, then leaves (C18)", (t) => {
  clock(t);
  const old = said("api", "web", "old news", Date.now() - 60_000);
  const h = open([idle("web", { messages: [old] }), idle("api", { name: "Alpha" })]);
  assert.doesNotMatch(h.screen(), /From Alpha/, "what was there on opening is not news");
  assert.equal(pass(t, h, 3000), 0);

  h.update([idle("web", { messages: [old, said("api", "web", "schema is ready")] }), idle("api", { name: "Alpha" })]);
  const card = h.screen();
  assert.doesNotMatch(card, /From Alpha/, "not there before it arrives");
  const moving = pass(t, h, 700);
  assert.ok(moving >= 2 && moving <= 5, `${moving} frames on the way`);
  assert.doesNotMatch(h.screen(), /From Alpha/, "not drawn before the next shared frame");
  assert.equal(pass(t, h, 100), 1, "one shared frame delivers it");
  const arrived = h.screen();
  assert.match(arrived, /From Alpha/);
  assert.match(arrived, /schema is ready/);
  fits(h);
  assert.equal(pass(t, h, 1200), 0, "a note and a whole trail stand still and ask for no frame");
  const clearing = pass(t, h, 1100);
  assert.ok(clearing >= 3 && clearing <= 7, `${clearing} frames of the trail clearing`);
  assert.equal(pass(t, h, 3000), 0, "then the note alone stands still");
  assert.equal(pass(t, h, 1000), 1, "one frame takes it away");
  assert.doesNotMatch(h.screen(), /From Alpha/);
  assert.equal(pass(t, h, 5000), 0);
});

test("messages to one card are counted in its note, and no light runs where it cannot be seen (C18)", (t) => {
  clock(t);
  const fleet = (...messages: ExchangeView[]) => [idle("web", { messages }), idle("api", { name: "Alpha" })];
  const h = open(fleet());
  h.lines();
  const [one, two, three] = [said("api", "web", "one"), said("api", "web", "two"), said("api", "web", "three")];
  h.update(fleet(one));
  h.lines();
  h.update(fleet(one, two));
  h.lines();
  h.update(fleet(one, two, three));
  h.lines();
  pass(t, h, 1800);
  assert.match(h.screen(), /From Alpha \(2\)/);

  const away = open(fleet());
  away.press("\x1bh");
  away.lines();
  away.update(fleet(said("api", "web", "unseen")));
  away.lines();
  assert.equal(pass(t, away, 5000), 0);

  const closed = open(fleet());
  closed.lines();
  closed.update(fleet(said("api", "web", "late")));
  closed.lines();
  closed.center.dispose();
  assert.equal(pass(t, closed, 5000), 0);
});

test("while a light moves, what is being typed keeps its place (C18)", (t) => {
  clock(t);
  const fleet = (...messages: ExchangeView[]) => [idle("web", { messages }), idle("api", { name: "Alpha" })];
  const h = open(fleet());
  h.press("\t", KEY.enter);
  h.type("half a thought");
  const at = h.at("half a thought");
  h.update(fleet(said("api", "web", "hello")));
  h.lines();
  pass(t, h, 400);
  assert.deepEqual(h.at("half a thought"), at);
});

const profiles = { active: "careful", default: "careful", truncated: false, items: [{ name: "careful", about: "opus · high" }, { name: "quick", about: "mini · low" }] };
const routed = (overrides: Partial<SessionView> = {}) => idle("web", { profiles, capabilities: { sendMessage: true, answerQuestion: false, cancelSubagent: false, abortTurn: true, applyProfile: true }, ...overrides });
const applied = (data: Record<string, unknown>) => ({ status: "accepted", data: { profile: "quick", mode: "session", ...data } } as const);

test("alt+m lists the published profiles, and the one drawn as chosen is applied, once (C30)", async () => {
  const h = open([routed()]);
  h.press("\t", KEY.enter, "\x1bm");
  assert.match(h.screen(), /careful.*current/);
  assert.match(h.screen(), /quick +mini · low/);
  h.press(KEY.down, KEY.enter);
  assert.equal(h.sent.length, 0, "not the one the frame showed as chosen");
  h.screen();
  h.press(KEY.enter, KEY.enter);
  assert.deepEqual(h.sent.map((s) => s.request), [{ kind: "apply_profile", name: "quick" }]);
  await h.settle(applied({ status: "applied", notes: [] }));
  assert.match(h.screen(), /quick.*applied/);
  fits(h);
});

test("what gentle-pi asks to confirm is shown, and confirmed only by a second yes with its token (C30)", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = open([routed()]);
  h.press("\t", KEY.enter, "\x1bm", KEY.down);
  h.lines();
  h.press(KEY.enter);
  await h.settle(applied({ status: "confirmation_required", confirmation: { title: "Costly profile", message: "It uses the priority tier.", token: "tok-1" } }));
  h.press("y");
  assert.equal(h.sent.length, 1, "not before it is drawn");
  assert.match(h.screen(), /Costly profile.*priority tier/);
  t.mock.timers.tick(1000);
  h.press("y");
  assert.deepEqual(h.sent.at(-1)!.request, { kind: "apply_profile", name: "quick", confirmation: "tok-1" });
  await h.settle(applied({ status: "not_applied", notes: [{ level: "error", text: "quota exhausted" }] }));
  assert.match(h.screen(), /not applied.*quota exhausted/);
});

test("a confirmation too long to be shown whole is not confirmed here (C30)", async () => {
  const h = open([routed()], { cols: 40, rows: 12 });
  h.press("\t", KEY.enter, "\x1bm", KEY.down);
  h.lines();
  h.press(KEY.enter);
  await h.settle(applied({ status: "confirmation_required", confirmation: { title: "Long", message: "word ".repeat(200), token: "tok" } }));
  fits(h);
  assert.match(h.screen(), /too long/i);
  h.press("y");
  assert.equal(h.sent.length, 1);
});

test("clicks repeated or beside another never confirm a profile (C30)", () => {
  const h = open([routed()]);
  h.press("\t", KEY.enter, "\x1bm");
  const { x, y } = h.at("mini · low");
  h.clickAt(x, y, 2);
  // A click on nothing under the list, then one on the item right over it.
  h.clickAt(0, y + 1);
  h.lines();
  h.clickAt(1, y);
  assert.equal(h.sent.length, 0);
});

test("nothing is offered where the session publishes no profile, or cannot be asked (C30)", () => {
  const none = open([idle("web")]);
  assert.doesNotMatch(none.screen(), /alt\+m/);
  none.press("\t", KEY.enter, "\x1bm");
  assert.match(none.screen(), /publishes no profiles/);
  assert.equal(none.sent.length, 0);

  const deaf = open([routed({ capabilities: { sendMessage: true, answerQuestion: false, cancelSubagent: false, abortTurn: false, applyProfile: false } })]);
  deaf.press("\t", KEY.enter, "\x1bm");
  assert.match(deaf.screen(), /cannot be changed from\s+here/);
  deaf.press(KEY.enter);
  assert.equal(deaf.sent.length, 0);
});

test("the profile picker fits every size and esc leaves it (C30)", () => {
  const many = { ...profiles, items: Array.from({ length: 20 }, (_, i) => ({ name: `profile-${i}`, about: "a very long description ".repeat(10) })) };
  for (const [cols, rows] of [[40, 12], [80, 24], [200, 50]] as const) {
    const h = open([routed({ profiles: many })], { cols, rows });
    h.press("\t", KEY.enter, "\x1bm", ...Array.from({ length: 15 }, () => KEY.down));
    assert.match(h.screen(), /› profile-15/);
    fits(h);
    h.press(KEY.esc);
    assert.doesNotMatch(h.screen(), /profile-15/);
    assert.equal(h.state.closed, 0);
  }
});

test("a second click where the first yes was does not accept what gentle-pi asks next (C30)", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = open([routed()]);
  h.press("\t", KEY.enter, "\x1bm", KEY.down);
  h.lines();
  h.press(KEY.enter);
  await h.settle(applied({ status: "confirmation_required", confirmation: { title: "Costly profile", message: "It uses the standard tier.", token: "tok-0" } }));
  h.lines();
  const { x, y } = h.at("y use it");
  t.mock.timers.tick(1000);
  h.clickAt(x, y);
  assert.equal(h.sent.length, 2);
  await h.settle(applied({ status: "confirmation_required", confirmation: { title: "Costly profile", message: "It uses the priority tier.", token: "tok-1" } }));
  assert.match(h.screen(), /Costly profile/);
  const next = h.at("y use it");
  for (let i = 0; i < 3; i++) h.clickAt(next.x, next.y);
  assert.equal(h.sent.length, 2);
  t.mock.timers.tick(1000);
  h.press("y");
  assert.equal(h.sent.length, 3);
});

const asksAgain = applied({ status: "confirmation_required", confirmation: { title: "Costly profile", message: "It uses the priority tier.", token: "tok-1" } });

test("one click at the same spot never answers a question asked again in the same words (C30)", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = open([routed()]);
  h.press("\t", KEY.enter, "\x1bm", KEY.down);
  h.lines();
  h.press(KEY.enter);
  await h.settle(asksAgain);
  h.screen();
  const { x, y } = h.at("y use it");
  t.mock.timers.tick(1000);
  h.clickAt(x, y);
  assert.equal(h.sent.length, 2);
  await h.settle(asksAgain);
  h.screen();
  h.clickAt(x, y);
  assert.equal(h.sent.length, 2);
});

test("what gentle-pi asks about a profile does not take the place of the open list of recipients (C30, C40)", async () => {
  const h = open([routed()]);
  h.press("\t", KEY.enter, "\x1bm", KEY.down);
  h.lines();
  h.press(KEY.enter);
  h.press("\x1bw");
  assert.match(h.screen(), /Who you are talking to/);
  await h.settle(asksAgain);
  assert.match(h.screen(), /Who you are talking to/);
  assert.doesNotMatch(h.screen(), /priority tier/);
});

test("enter twice on the list of recipients does not send what is written (C40)", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const h = open([session("aa"), session("bb")]);
  h.press("\x1bw", KEY.down, KEY.down, KEY.down, KEY.down, KEY.down, KEY.enter);
  h.type("half-written");
  h.press(KEY.esc, "\x1bw", KEY.down, KEY.down, KEY.down, KEY.down, KEY.enter);
  h.screen();
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /half-written/);
  t.mock.timers.tick(1000);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 1);
});

test("a session looked at while it worked is listed when it finishes unseen (C13)", () => {
  const h = open([session("aaa"), session("bbb")], { cols: 160 });
  h.card("aaa-repo");
  h.screen();
  h.press(KEY.esc);
  h.screen();
  h.update([session("aaa", { state: "idle" }), session("bbb")]);
  assert.match(h.screen(), /[Ff]inished/);
});

const ARROWS = /[▸▼◂▲]/;
const TRAIL = /[┈┊]/;
const mapMarks = (lines: string[]) => {
  const arrows: string[] = [];
  let trails = 0;
  for (const line of lines) {
    for (const ch of line) {
      if (ARROWS.test(ch)) arrows.push(ch);
      if (TRAIL.test(ch)) trails += 1;
    }
  }
  return { arrows, trails };
};

for (const [cols, rows] of [[80, 24], [160, 45]] as const) {
  for (const direction of ["alpha->beta", "beta->alpha"] as const) {
    test(`${cols}x${rows}: closing a peer session (${direction}) leaves no orphaned arrow or trail when selecting the survivor (S1)`, async (t) => {
      clock(t);
      const alpha = busy("alpha", { name: "Alpha", project: { cwd: "/work/alpha", branch: "main", dirty: 0 } });
      const beta = busy("beta", { name: "Beta", project: { cwd: "/work/beta", branch: "main", dirty: 0 } });
      const gamma = busy("gamma", { name: "Gamma", machine: "laptop", project: { cwd: "/work/gamma", branch: "main", dirty: 0 } });
      const machines = [
        { name: "pc", local: true, status: "online" as const, since: null, reason: null },
        { name: "laptop", local: false, status: "online" as const, since: null, reason: null },
      ];
      const h = open([alpha, beta, gamma], { cols, rows, machines });
      t.after(() => h.center.dispose());
      h.lines();

      t.mock.timers.tick(50);
      const [fromId, fromLabel, toId, toLabel] = direction === "alpha->beta"
        ? ["alpha", "Alpha", "beta", "Beta"]
        : ["beta", "Beta", "alpha", "Alpha"];
      const exchange: ExchangeView = {
        from: { machine: "pc", sessionId: fromId, label: fromLabel },
        to: { machine: "pc", sessionId: toId, label: toLabel },
        text: "checking status between chats",
        at: Date.now(),
        ssh: false,
      };
      const aMsg = { ...alpha, messages: [exchange] };
      const bMsg = { ...beta, messages: [exchange] };
      h.update([aMsg, bMsg, gamma], machines);

      t.mock.timers.tick(750);
      const before = mapMarks(h.lines());
      assert.ok(before.arrows.length > 0 || before.trails > 0, "expected live arrow/trail before closing Beta");

      // Click Beta card, click Close session, confirm with 'y'
      const bPos = h.at("Beta");
      h.clickAt(bPos.x, bPos.y);
      h.lines();
      const csPos = h.at("Close session");
      h.clickAt(csPos.x, csPos.y);
      await h.tick();
      h.lines();
      if (h.lines().join("\n").includes("Close “Beta”")) {
        h.press("y");
        await h.tick();
      }
      // Backend removes Beta and close resolves
      h.update([aMsg, gamma], machines);
      if (h.closed.length > 0) await h.finishClose("closed");
      h.lines();

      t.mock.timers.tick(20);
      const afterClose = mapMarks(h.lines());
      assert.deepEqual(afterClose.arrows, [], `orphaned arrows after closing Beta: ${afterClose.arrows.join(",")}`);
      assert.equal(afterClose.trails, 0, `orphaned trail glyphs after closing Beta: ${afterClose.trails}`);

      if (h.lines().join("\n").includes("Alpha")) {
        const aPos = h.at("Alpha");
        h.clickAt(aPos.x, aPos.y);
        const afterClick = mapMarks(h.lines());
        assert.deepEqual(afterClick.arrows, [], `orphaned arrows after clicking Alpha: ${afterClick.arrows.join(",")}`);
        assert.equal(afterClick.trails, 0, `orphaned trail glyphs after clicking Alpha: ${afterClick.trails}`);
      }
    });
  }

  test(`${cols}x${rows}: remote peer disappearance (alpha(pc)->beta(laptop)) leaves no arrow to empty laptop box (S1)`, (t) => {
    clock(t);
    const alpha = session("alpha", { name: "Alpha", state: "working", project: { cwd: "/work/alpha", branch: "main", dirty: 0 } });
    const beta = session("beta", { name: "Beta", machine: "laptop", state: "working", project: { cwd: "/work/beta", branch: "main", dirty: 0 } });
    const machines = [
      { name: "pc", local: true, status: "online" as const, since: null, reason: null },
      { name: "laptop", local: false, status: "online" as const, since: null, reason: null },
    ];
    const h = open([alpha, beta], { cols, rows, machines });
    t.after(() => h.center.dispose());
    h.lines();

    t.mock.timers.tick(50);
    const exchange: ExchangeView = {
      from: { machine: "pc", sessionId: "alpha", label: "Alpha" },
      to: { machine: "laptop", sessionId: "beta", label: "Beta" },
      text: "checking status between chats",
      at: Date.now(),
      ssh: true,
    };
    const aMsg = { ...alpha, messages: [exchange] };
    const bMsg = { ...beta, messages: [exchange] };
    h.update([aMsg, bMsg], machines);

    t.mock.timers.tick(750);
    const before = mapMarks(h.lines());
    assert.ok(before.arrows.length > 0 || before.trails > 0, "expected live arrow/trail before Beta disappears");

    h.update([aMsg], machines);
    t.mock.timers.tick(20);
    const afterGone = mapMarks(h.lines());
    assert.deepEqual(afterGone.arrows, [], `orphaned arrows after remote Beta disappears: ${afterGone.arrows.join(",")}`);
    assert.equal(afterGone.trails, 0, `orphaned trail glyphs after remote Beta disappears: ${afterGone.trails}`);

    const aPos = h.at("Alpha");
    h.clickAt(aPos.x, aPos.y);
    const afterClick = mapMarks(h.lines());
    assert.deepEqual(afterClick.arrows, [], `orphaned arrows after clicking Alpha: ${afterClick.arrows.join(",")}`);
    assert.equal(afterClick.trails, 0, `orphaned trail glyphs after clicking Alpha: ${afterClick.trails}`);

    // Returning peer with the same ID may restore its valid curve (or text cue in one-column layout).
    h.update([aMsg, bMsg], machines);
    t.mock.timers.tick(400);
    const returnLines = h.lines();
    const afterReturn = mapMarks(returnLines);
    assert.ok(afterReturn.arrows.length > 0 || returnLines.some((l) => l.includes("→ Beta")), "expected valid curve or cue after Beta returns with the same ID");
  });
}

test("in-flight sender exit drops the light but retains the arrival note for the surviving recipient (S1)", (t) => {
  clock(t);
  const alpha = busy("alpha", { name: "Alpha", project: { cwd: "/work/alpha", branch: "main", dirty: 0 } });
  const beta = busy("beta", { name: "Beta", project: { cwd: "/work/beta", branch: "main", dirty: 0 } });
  const machines = [{ name: "pc", local: true, status: "online" as const, since: null, reason: null }];
  const h = open([alpha, beta], { cols: 160, rows: 45, machines });
  t.after(() => h.center.dispose());
  h.lines();

  t.mock.timers.tick(50);
  const ex: ExchangeView = {
    from: { machine: "pc", sessionId: "beta", label: "Beta" },
    to: { machine: "pc", sessionId: "alpha", label: "Alpha" },
    text: "in-flight arrival test",
    at: Date.now(),
    ssh: false,
  };
  const aMsg = { ...alpha, messages: [ex] };
  const bMsg = { ...beta, messages: [ex] };
  h.update([aMsg, bMsg], machines);

  t.mock.timers.tick(200);
  h.update([aMsg], machines);
  t.mock.timers.tick(550);
  const lines = h.lines();
  assert.deepEqual(mapMarks(lines).arrows, [], "expected no orphaned arrow after sender exit");
  assert.ok(lines.some((l) => l.includes("in-flight arrival test")), "expected surviving recipient to retain arrival note");
});
