import assert from "node:assert/strict";
import { test } from "node:test";
import { newDrafts } from "../../src/command-center/view.ts";
import type { NoticeRecipient } from "../../src/protocol/types.ts";
import { asking, KEY, open, session } from "./harness.ts";

const row = (address: string): NoticeRecipient => ({ address, label: null, text: "stop", state: "sent" });

test("a run that is over is finished, also with a send that got no answer", async () => {
  const h = open([session("aaa")], { cols: 120, rows: 40, drafts: newDrafts() });
  h.type("make the two chats agree");
  h.press(KEY.enter);
  await h.finishStart({ ok: true, tabId: "w1:t2", paneId: "w1:p2" });
  const born = { herdr: { paneId: "w1:p2" }, name: "agree", recent: { asked: "make the two chats agree", askedAt: 100 }, said: { text: "Done.", at: 2 } };
  h.update([session("aaa"), session("new", { ...born, state: "working" })]);
  h.update([session("aaa"), session("new", { ...born, state: "idle", told: { calls: ["call-0"], recipients: [row("a")] } })]);
  assert.doesNotMatch(h.screen(), /“agree” (finished|took)|Open its panel/);
  h.card("agree");
  assert.match(h.screen(), /finished/);
  assert.match(h.screen(), /Sent, no answer/);
  assert.doesNotMatch(h.screen(), /waiting for/);
});

test("a turn that is over with a subagent running is not finished: it says the subagent works", () => {
  const busy = { activeSubagents: 1, name: "boss" };
  const h = open([session("aaa"), session("new", { ...busy, state: "working" })], { cols: 120, rows: 40, drafts: newDrafts() });
  h.click("boss");
  assert.doesNotMatch(h.screen(), /subagent working/);
  h.update([session("aaa"), session("new", { ...busy, state: "idle" })]);
  assert.match(h.screen(), /1 subagent working/);
  assert.doesNotMatch(h.screen(), /finished|● idle|○ idle/);
});

test("the totals go in GPUI's order: need you, failed, working, finished, idle", () => {
  const h = open([
    session("a", { state: "idle" }), session("b", { state: "working" }), session("c", { state: "idle", failure: "boom" }),
    asking("d"),
  ], { cols: 160, rows: 45 });
  assert.match(h.screen(), /1 needs you · 1 failed · 1 working · 1 idle/);
});
