import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
  WELCOME_IDEAS,
  WELCOME_IDEAS_TITLE,
  WELCOME_PLACEHOLDER,
  WELCOME_QUESTION,
  takeWelcomeIdea,
  welcomePlaceLabel,
} from "../../src/command-center/welcome.ts";
import { open, session } from "./harness.ts";

const SIZES = [[160, 45], [80, 24], [40, 24]] as const;

function fits(h: ReturnType<typeof open>, cols: number, rows: number): void {
  const lines = h.lines();
  assert.equal(lines.length, rows, `${cols}x${rows} row count`);
  for (const line of lines) assert.ok(visibleWidth(line) <= cols, `${cols}x${rows} overflow: ${line}`);
}

test("S8 welcome shows when only the unused own session is present, hides when used or another session arrives", () => {
  const own = session("own-1", {
    state: "idle",
    turns: 0,
    question: null,
    subagents: [],
    activeSubagents: 0,
    jobs: { running: [], recent: [] },
    messages: [],
  });
  const h = open([own], { cols: 80, rows: 24, current: "own-1" });
  const screen = h.screen();
  assert.match(screen, new RegExp(WELCOME_QUESTION.replace("?", "\\?")));
  assert.match(screen, new RegExp(WELCOME_PLACEHOLDER));
  for (const line of h.lines()) assert.equal(visibleWidth(line), 80, `row width: ${line}`);

  // When own session has been used (turns > 0), show the map instead.
  const used = session("own-1", { state: "idle", turns: 1 });
  h.update([used]);
  assert.doesNotMatch(h.screen(), new RegExp(WELCOME_QUESTION.replace("?", "\\?")));
});

test("S8 welcome hides when an unreachable session is present", () => {
  const h = open([session("own-1", { state: "idle", turns: 0, unreachable: true })], { cols: 80, rows: 24, current: "own-1" });
  assert.doesNotMatch(h.screen(), new RegExp(WELCOME_QUESTION.replace("?", "\\?")));
});

test("S8 40x24 ideas card borders match exact column width", () => {
  const h = open([], { cols: 40, rows: 24 });
  for (const line of h.lines()) assert.equal(visibleWidth(line), 40, `40x24 width mismatch: ${JSON.stringify(line)}`);
});

test("S8 welcome shows GPUI main texts, taller box, place chip, and three ideas when empty", () => {
  for (const [cols, rows] of SIZES) {
    const h = open([], { cols, rows });
    const screen = h.screen();
    assert.match(screen, new RegExp(WELCOME_QUESTION.replace("?", "\\?")), `${cols}x${rows}`);
    assert.match(screen, cols >= 80 ? new RegExp(WELCOME_PLACEHOLDER) : /Fix the login test/, `${cols}x${rows}`);
    assert.match(screen, /\bin here\b|\bin /, `${cols}x${rows}`);
    assert.doesNotMatch(screen, /What are you going to do today\?/, `${cols}x${rows}`);
    assert.doesNotMatch(screen, /\bin here\b.*\bwith /m, `${cols}x${rows}`);
    fits(h, cols, rows);
  }
  const h = open([], { cols: 160, rows: 45 });
  const screen = h.screen();
  assert.match(screen, new RegExp(WELCOME_IDEAS_TITLE));
  for (const idea of WELCOME_IDEAS) {
    assert.match(screen, new RegExp(idea));
  }
});

test("S8 clicking an idea fills the box without sending", () => {
  const h = open([], { cols: 100, rows: 30 });
  h.screen();
  h.click(WELCOME_IDEAS[0]);
  assert.match(h.screen(), new RegExp(`❯ ${WELCOME_IDEAS[0]}`));
  assert.equal(h.started.length, 0);
});

test("S8 idea never replaces text the user already wrote", () => {
  assert.equal(takeWelcomeIdea(WELCOME_IDEAS[1], "my own draft"), "my own draft");
  assert.equal(takeWelcomeIdea(WELCOME_IDEAS[1], ""), WELCOME_IDEAS[1]);
  assert.equal(takeWelcomeIdea(WELCOME_IDEAS[2], WELCOME_IDEAS[0]), WELCOME_IDEAS[2]);

  const h = open([], { cols: 100, rows: 30 });
  h.type("keep this");
  h.click(WELCOME_IDEAS[1]);
  assert.match(h.screen(), /❯ keep this/);
});

test("S8 welcome place label formats folder, missing folder, and remote machine", () => {
  assert.equal(welcomePlaceLabel("repo-a"), "in repo-a");
  assert.equal(welcomePlaceLabel(""), "in a folder you choose");
  assert.equal(welcomePlaceLabel(null), "in a folder you choose");
  assert.equal(welcomePlaceLabel("repo-a", "laptop"), "on laptop in repo-a");
  assert.equal(welcomePlaceLabel("", "laptop"), "on laptop, in a folder you choose");
  assert.equal(welcomePlaceLabel(null, "laptop"), "on laptop, in a folder you choose");
});

test("S8 ideas are reachable by Tab when focus leaves the box and Enter fills without sending", () => {
  const h = open([], { cols: 100, rows: 30 });
  h.screen();
  h.press("\t");
  h.screen();
  h.press("\r");
  assert.match(h.screen(), new RegExp(`❯ ${WELCOME_IDEAS[0]}`));
  assert.equal(h.started.length, 0);
  h.press("\r");
  assert.equal(h.started.length, 0);
});

test("S8 welcome does not flash while configured machines are still connecting", () => {
  const connecting = [{ name: "laptop", local: false, status: "connecting" as const, since: null, reason: null }];
  const h = open([], { cols: 80, rows: 24, machines: connecting });
  assert.doesNotMatch(h.screen(), new RegExp(WELCOME_QUESTION.replace("?", "\\?")));
});

test("S8 welcome disappears when a session arrives without losing what is typed", () => {
  const h = open([], { cols: 100, rows: 30 });
  h.type("still here");
  assert.match(h.screen(), new RegExp(WELCOME_QUESTION.replace("?", "\\?")));
  h.update([session("aaa")]);
  const after = h.screen();
  assert.doesNotMatch(after, new RegExp(WELCOME_QUESTION.replace("?", "\\?")));
  assert.match(after, /❯ still here/);
});
