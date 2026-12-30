import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionView } from "../../src/protocol/types.ts";
import { open, session, subagent } from "./harness.ts";

const theme = { fg: (_: string, text: string) => text, bold: (text: string) => `\x1b[1m${text}\x1b[22m` };
for (const [cols, rows] of [[80, 24], [160, 45]] as const) {
  test(`${cols}x${rows}: a task launch redraws on the shared 200ms cadence during travel`, (t) => {
    const now = 1800000000000;
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
    const first = session("first", { state: "idle", subagents: [subagent("worker")] });
    const ui = open([first], { cols, rows });
    t.after(() => ui.center.dispose());
    ui.screen();
    ui.update([{ ...first, messages: [{
      from: { sessionId: "first", label: null }, to: { sessionId: null, label: "worker" },
      text: "launch", at: now, subagent: { kind: "task", direction: "to", taskId: "worker" },
    }] }]);
    ui.screen();
    for (let i = 0; i < 4; i++) {
      const before = ui.state.renders;
      t.mock.timers.tick(199);
      assert.equal(ui.state.renders, before);
      t.mock.timers.tick(1);
      assert.equal(ui.state.renders, before + 1);
      ui.screen();
    }
    const end = ui.state.renders;
    t.mock.timers.tick(200);
    assert.equal(ui.state.renders, end);
  });

  test(`${cols}x${rows}: four staggered messages stay within 6fps rolling window`, (t) => {
    const now = 1800000000000;
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
    const names = ["a", "b", "c", "d", "e"];
    const makeFleet = (messages: SessionView["messages"]) =>
      names.map((name) => session(name, { state: "idle", messages: messages.filter((m) => m.to?.sessionId === name) }));
    const ui = open(makeFleet([]), { cols, rows, theme });
    t.after(() => ui.center.dispose());
    ui.center.render(cols);
    const msgs: SessionView["messages"] = [];
    const pairs: Array<[string, string]> = [["a", "b"], ["b", "c"], ["c", "d"], ["d", "e"]];
    const ticks: number[] = [];
    const step = (ms: number) => {
      for (let i = 0; i < ms; i += 10) {
        const before = ui.state.renders;
        t.mock.timers.tick(10);
        if (ui.state.renders > before) {
          ticks.push(Date.now() - now);
          ui.center.render(cols);
        }
      }
    };
    for (let i = 0; i < pairs.length; i++) {
      const [from, to] = pairs[i]!;
      msgs.push({ from: { sessionId: from, label: null }, to: { sessionId: to, label: null }, text: `m${i}`, at: now + i * 50 });
      ui.update(makeFleet([...msgs]));
      ui.center.render(cols);
      step(50);
    }
    step(1000);
    for (const start of ticks) {
      const count = ticks.filter((x) => x >= start && x < start + 1000).length;
      assert.ok(count <= 6, `${count} redraws in 1s starting at ${start}ms: [${ticks.join(",")}]`);
    }
  });

  test(`${cols}x${rows}: mixed message and arrivals stay within 6fps rolling window`, (t) => {
    const now = 1800000000000;
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
    const makeFleet = (list: string[], messages: SessionView["messages"], extra: Record<string, Partial<SessionView>> = {}) =>
      list.map((name) => session(name, { state: "idle", messages: messages.filter((m) => m.to?.sessionId === name), ...extra[name] }));
    const ui = open(makeFleet(["a", "b", "c"], []), { cols, rows, theme });
    t.after(() => ui.center.dispose());
    ui.center.render(cols);
    const ticks: number[] = [];
    const step = (ms: number) => {
      for (let i = 0; i < ms; i += 10) {
        const before = ui.state.renders;
        t.mock.timers.tick(10);
        if (ui.state.renders > before) {
          ticks.push(Date.now() - now);
          ui.center.render(cols);
        }
      }
    };
    const m0: SessionView["messages"] = [{ from: { sessionId: "a", label: null }, to: { sessionId: "c", label: null }, text: "hello", at: now }];
    ui.update(makeFleet(["a", "b", "c"], m0));
    ui.center.render(cols);
    step(50);
    ui.update(makeFleet(["a", "b", "c", "d"], m0, { a: { subagents: [subagent("w1")] } }));
    ui.center.render(cols);
    step(950);
    for (const start of ticks) {
      const count = ticks.filter((x) => x >= start && x < start + 1000).length;
      assert.ok(count <= 6, `${count} redraws in 1s starting at ${start}ms: [${ticks.join(",")}]`);
    }
  });

  for (const kind of ["session", "agent"]) {
    test(`${cols}x${rows}: ${kind} arrives in place, then stops requesting frames`, (t) => {
      t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1800000000000 });
      const first = session("first", { state: "idle" });
      const ui = open([first], { cols, rows, theme });
      t.after(() => ui.center.dispose());
      const frame = () => ui.center.render(cols).join("\n");
      frame();
      const idle = ui.state.renders;
      t.mock.timers.tick(400);
      assert.equal(ui.state.renders, idle);
      ui.update(kind === "session" ? [first, session("second", { state: "idle" })]
        : [{ ...first, subagents: [subagent("worker")] }]);
      const start = frame();
      const screen = ui.screen();
      assert.match(screen, kind === "session" ? /second/ : /Worker/);
      const marks = () => [...frame().matchAll(/\x1b\[1m([╭╮╰╯│─])/g)].map((m) => m[1]).join("");
      assert.equal(marks(), kind === "session" ? "╭╮" : "╰");
      for (const ms of [200, 200]) {
        const before = ui.state.renders;
        t.mock.timers.tick(ms);
        assert.equal(ui.state.renders, before + 1);
        if (ms === 200) assert.notEqual(frame(), start);
        assert.equal(ui.screen(), screen);
      }
      assert.equal(marks(), "");
      const settled = frame();
      assert.notEqual(settled, start);
      const end = ui.state.renders;
      t.mock.timers.tick(1000);
      assert.equal(ui.state.renders, end);
      assert.equal(frame(), settled);
    });
  }
}
