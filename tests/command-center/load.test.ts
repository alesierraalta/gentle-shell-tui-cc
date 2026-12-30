// How often the overlay redraws with 20 sessions (C18, C45).
import assert from "node:assert/strict";
import { test } from "node:test";
import { FOUR, thirty } from "./fleet-fixtures.ts";
import { open, session } from "./harness.ts";

const START = Date.parse("2026-12-28T12:00:00.000Z");
const fleet = (state: "idle" | "working") => Array.from({ length: 20 }, (_, i) => session(`s${String(i).padStart(2, "0")}`, { state }));

test("20 sessions: no redraw when idle, under two a second while working, few while a light travels", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
  const perSecond = (state: "idle" | "working", ms: number, message = false) => {
    const h = open(fleet(state), { cols: 200, rows: 60 });
    h.lines();
    if (message) {
      const next = fleet(state);
      next[1]!.messages = [{ from: { sessionId: "s02", label: null }, to: { sessionId: "s01", label: null }, text: "hi", at: Date.now() }];
      h.update(next);
      h.lines();
    }
    const before = h.state.renders;
    for (let spent = 0; spent < ms; spent += 100) {
      const asked = h.state.renders;
      t.mock.timers.tick(100);
      if (h.state.renders > asked) h.lines();
    }
    h.center.dispose();
    return (h.state.renders - before) / (ms / 1000);
  };
  assert.equal(perSecond("idle", 10_000), 0);
  assert.ok(perSecond("working", 10_000) < 2);
  assert.ok(perSecond("idle", 700, true) <= 6);
});

test("four machines, one off, and 30 sessions: no redraw when idle, also with a session chosen", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: START });
  const idle = thirty().map((s) => ({ ...s, state: "idle" as const, messages: [] }));
  const h = open(idle, { cols: 200, rows: 60, machines: FOUR() });
  h.press("\r");
  h.lines();
  const before = h.state.renders;
  h.update(idle.map((s) => ({ ...s })));
  for (let spent = 0; spent < 10_000; spent += 100) t.mock.timers.tick(100);
  assert.equal(h.state.renders, before);
  h.center.dispose();
});
