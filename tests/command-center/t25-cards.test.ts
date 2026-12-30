// T25: GPUI cards, subagents, folded pills, theme background fills, stable order, and clean chrome.
import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutMap } from "../../src/command-center/map.ts";
import { onBg, ROLE, SURFACE } from "../../src/command-center/text.ts";
import { asking, KEY, open, session, subagent } from "./harness.ts";

const bgTheme = {
  fg: (color: string, text: string) => `\x1b[${color === ROLE.attention ? 33 : color === ROLE.done ? 32 : color === ROLE.working ? 35 : 37}m${text}\x1b[39m`,
  bold: (text: string) => `\x1b[1m${text}\x1b[22m`,
  bg: (color: string, text: string) => `\x1b[48;5;${color === "selectedBg" ? 24 : 236}m${text}\x1b[49m`,
  getBgAnsi: (color: string) => `\x1b[48;5;${color === "selectedBg" ? 24 : 236}m`,
};

test("T25 a card whose session asks while working says needs you, never working", () => {
  const s = { ...asking("ask"), state: "working" as const, activityLabel: "Working" };
  const h = open([s], { cols: 140, rows: 35 });
  const cardLine = h.lines().find((l) => l.includes("ask-repo ·"))!;
  assert.match(cardLine, /needs you/);
  assert.doesNotMatch(cardLine, /working/);
});

test("T25 a session that finishes unseen says finished on its card until opened", () => {
  const h = open([session("work", { state: "working" })], { cols: 140, rows: 35 });
  h.update([session("work", { state: "idle" })]);
  assert.match(h.lines().find((l) => l.includes("work-repo ·"))!, /finished/);
  // Opening the session marks it seen, so its card drops "finished" (while the panel still says it).
  h.screen();
  h.card("work-repo");
  const cardLine = h.lines().find((l) => l.includes("work-repo ·"))!;
  assert.doesNotMatch(cardLine.slice(0, cardLine.lastIndexOf("┃") + 1), /finished/);
});

test("T25 card subagents are latest first with active/failed prioritized, and use plain more/fewer labels", () => {
  const done = (id: string) => subagent(id, { state: "completed", running: false });
  const s = session("s", {
    subagents: [done("first"), done("second"), done("third"), subagent("active"), subagent("broken", { state: "failed", running: false })],
  });
  const h = open([s], { cols: 140, rows: 60 });
  const screen = h.screen();
  assert.match(screen, /Broken +failed[\s\S]*Active +working[\s\S]*Third +finished/);
  assert.doesNotMatch(screen, /First|Second/);
  assert.match(screen, /2 more subagents/);
  assert.doesNotMatch(screen, /\+ 2 more/);
  h.click("2 more subagents");
  assert.match(h.screen(), /Show fewer/);
  assert.doesNotMatch(h.screen(), /− Show fewer/);
});

test("T25 folded line uses Fold and filled/hollow dots, and unfolds into clickable pills", () => {
  const idle = Array.from({ length: 14 }, (_, i) => session(`i${String(i).padStart(2, "0")}`, { state: "idle" }));
  const h = open(idle, { cols: 140, rows: 60 });
  assert.match(h.screen(), /○○ 2 idle  Show/);
  h.click("Show");
  assert.match(h.screen(), /2 idle  Fold/);
  assert.doesNotMatch(h.screen(), /Hide/);
  // Pills show session names wrapped on rows.
  assert.match(h.screen(), /○ i12 +○ i13/);
  h.click("○ i13");
  assert.match(h.screen(), /i13 ⌄/);
});

test("T25 cards keep their place when session state changes", () => {
  const base = [session("alpha", { state: "idle" }), session("beta", { state: "idle" }), session("gamma", { state: "idle" })];
  const h = open(base, { cols: 200, rows: 35 });
  const orderOf = () => ["alpha", "beta", "gamma"]
    .map((name) => ({ name, x: h.lines().find((l) => l.includes(`${name}-repo ·`))!.indexOf(`${name}-repo ·`) }))
    .sort((a, b) => a.x - b.x)
    .map((item) => item.name);
  assert.deepEqual(orderOf(), ["alpha", "beta", "gamma"]);
  h.update([session("alpha", { state: "working" }), session("beta", { state: "working" }), session("gamma", { state: "idle" })]);
  assert.deepEqual(orderOf(), ["alpha", "beta", "gamma"]);
});

test("T25 idle screen has no bottom key bar, bottom rule, or panel divider", () => {
  const h = open([asking("a"), session("b")], { cols: 140, rows: 35 });
  const lines = h.lines();
  assert.doesNotMatch(lines.join("\n"), /┆/);
  assert.doesNotMatch(lines.at(-1)!, /alt\+h help|enter send|tab map/);
  assert.doesNotMatch(lines.at(-2)!, /^─{20,}/);
  // Keys remain available in alt+h help.
  h.press("\x1bh");
  assert.match(h.screen(), /Keys/);
});

test("T25 onBg re-applies background after inner resets and falls back cleanly without getBgAnsi", () => {
  const styled = onBg(bgTheme as never, SURFACE.chosen, `a\x1b[0mb\x1b[49mc`);
  assert.equal(styled, `\x1b[48;5;24ma\x1b[0m\x1b[48;5;24mb\x1b[49m\x1b[48;5;24mc\x1b[49m`);
  const plain = onBg({ fg: (_c, t) => t, bold: (t) => t }, SURFACE.chosen, "abc");
  assert.equal(plain, "abc");
});

test("T25 map applies theme backgrounds to machine boxes, cards, and search box", () => {
  const s = [session("alpha"), { ...asking("beta"), state: "working" as const }];
  const layout = layoutMap(s, {
    width: 100, paint: bgTheme as never, selected: null, unfolded: new Set(), current: null, machine: "pc",
    queue: [], expanded: new Set(), all: s, chosen: null, query: "", boxed: true, faded: false, lights: [],
  });
  const joined = layout.lines.join("\n");
  assert.ok(joined.includes("\x1b[48;5;236m"), "expected toolPendingBg fill on box/card/search");
  const chosenLayout = layoutMap(s, {
    width: 100, paint: bgTheme as never, selected: `s:${JSON.stringify(["pc", "alpha"])}`, unfolded: new Set(), current: null, machine: "pc",
    queue: [], expanded: new Set(), all: s, chosen: null, query: "", boxed: true, faded: false, lights: [],
  });
  assert.ok(chosenLayout.lines.join("\n").includes("\x1b[48;5;24m"), "expected selectedBg fill on chosen card");
  // Machine header uses comma between OS and session count.
  assert.match(joined.replace(/\x1b\[[0-9;]*m/g, ""), /This computer +(Linux|macOS|Windows), 2 sessions/);
  // Asking card uses warning color (ANSI 33 in bgTheme).
  assert.ok(joined.includes("\x1b[33m■ needs you"), "expected needs you in warning color");
});
