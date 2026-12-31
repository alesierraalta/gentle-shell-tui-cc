// Rows C13, C31 and C40 of docs/parity.md.
import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { newDrafts } from "../../src/command-center/view.ts";
import type { SessionView } from "../../src/protocol/index.ts";
import { asking, KEY, open, session, subagent, unboxed } from "./harness.ts";

const said = (...texts: string[]) => texts.map((text) => ({ from: "agent" as const, to: null, text, at: null }));
const detail = (s: SessionView, options: Parameters<typeof open>[1] = { rows: 60 }) => { const h = open([{ ...s, state: "blocked" }], options); h.press("\t", KEY.enter); return h; };
/** The lines of the Resources section, without the frame around it. */
const resources = (screen: string) => {
  const rows = screen.split("\n");
  const cols = Math.max(0, ...rows.map((l) => l.length));
  const start = cols >= 116 ? cols - Math.min(64, Math.max(46, Math.floor(cols * 0.32))) + 1 : 0;
  const lines = rows.map((l) => unboxed(start > 0 ? l.slice(start) : l).trim());
  const from = lines.indexOf("RESOURCES");
  if (from < 0) return [];
  const rest = lines.slice(from + 1);
  const end = rest.findIndex((l) => l === "" || l.startsWith("┄"));
  return rest.slice(0, end < 0 ? rest.length : end);
};

test("C31 pull requests, issues, local addresses and pages of the conversation, once each and the last one first, files after", () => {
  const h = detail(session("a", {
    messages: said("See [the PR](https://github.com/a/b/pull/12/files), https://github.com/a/b/issues/7#c1.", "Running at `http://localhost:3000/`, docs https://example.com/guide?q=1; also https://github.com/a/b/pull/12"),
    files: ["src/x.ts"],
  }));
  // The kind's mark and name as GPUI's row (view.rs:1861-1888); the address it has in a tooltip is written out.
  assert.deepEqual(resources(h.screen()), [
    "⎇ Pull request  a/b #12",
    "https://github.com/a/b/pull/12",
    "○ Page  example.com/guide?q=1",
    "⌂ Local page  localhost:3000",
    "⊙ Issue  a/b #7",
    "https://github.com/a/b/issues/7#c1",
    "≡ File  src/x.ts",
  ]);
});

test("C31 what is no address is none, and a task sent to a subagent is not the conversation", () => {
  const task = { from: { sessionId: "a", label: null }, to: { sessionId: null, label: "worker" }, text: "read https://task.example.com", at: 1, subagent: { kind: "task" as const, direction: "to" as const, taskId: "t" } };
  const h = detail(session("a", { messages: [...said("httpx http://user:pw@host/ http://localhost:${PORT} http:// ftp://x.dev"), task] }));
  assert.doesNotMatch(h.screen(), /resources/i);
});

test("C31 five, then more and fewer by + or a click; another session starts with five", () => {
  const files = Array.from({ length: 8 }, (_, i) => `f${i}.ts`);
  const h = open([session("a", { files, state: "blocked" }), session("b", { files, state: "blocked" })], { rows: 60 });
  h.press("\t", KEY.enter);
  assert.equal(resources(h.screen()).length, 6);
  assert.match(resources(h.screen())[5]!, /^3 more/);
  h.press("\x1b=");
  assert.equal(resources(h.screen()).length, 9);
  h.click("Show fewer");
  assert.equal(resources(h.screen()).length, 6);
  h.press("\x1b=", KEY.esc, KEY.right, KEY.enter);
  assert.match(h.screen(), /b-repo/);
  assert.match(h.screen(), /b ⌄/);
  assert.match(resources(h.screen())[5]!, /^3 more/);
  assert.equal(h.sent.length, 0);
});

// GPUI cuts the name and has the whole address in a tooltip (view.rs:1884-1888); a terminal has none, so it wraps.
test("C31 a long resource is wrapped whole inside the panel", () => {
  const s = session("a", { files: [`src/${"long".repeat(80)}.ts`], messages: said(`https://example.com/${"p".repeat(300)}`) });
  for (const cols of [40, 80, 200]) {
    const h = detail(s, { cols, rows: 60 });
    assert.ok(resources(h.screen()).join("").includes("p".repeat(300)));
    for (const line of h.center.render(cols)) assert.ok(visibleWidth(line) <= cols, line);
  }
});

const working = (id: string) => session(id);
const idle = (id: string, over: Partial<SessionView> = {}) => session(id, { state: "idle", activityLabel: "Idle", ...over });

test("C13 the panel lists what finished while this Pi was looking, until it is opened", () => {
  const drafts = newDrafts();
  const h = open([working("api"), idle("old")], { rows: 60, drafts });
  assert.doesNotMatch(h.screen(), /finished/);
  h.update([idle("api"), idle("old")]);
  assert.match(h.screen(), /1 session finished\s*\n.*api · api-repo/);
  // Kept for the next time the Command Center is opened, not on disk.
  const again = open([idle("api"), idle("old")], { rows: 60, drafts });
  assert.match(again.screen(), /1 session finished/);
  again.click("api · api-repo");
  assert.match(again.screen(), /Context/);
  again.press(KEY.esc);
  assert.doesNotMatch(again.screen(), /finished/);
});

test("C13 background work, a question and this session are not finished; working again is not either", () => {
  const h = open([working("api"), working("web"), working("me")], { rows: 60, current: "me" });
  h.update([session("api", { state: "waiting" }), asking("web"), idle("me")]);
  assert.doesNotMatch(h.screen(), /finished/);
  h.update([idle("api"), idle("web"), idle("me")]);
  assert.match(h.screen(), /2 sessions finished/);
  h.update([working("api"), idle("web"), idle("me")]);
  assert.match(h.screen(), /1 session finished/);
});

test("C13 three, then more by + or a click", () => {
  const ids = ["a", "b", "c", "d", "e"];
  const h = open(ids.map(working), { rows: 60 });
  h.update(ids.map((id) => idle(id)));
  const rows = () => h.screen().split("\n").filter((l) => /^\s*[a-e] · [a-e]-repo/.test(l)).length;
  assert.equal(rows(), 3);
  assert.match(h.screen(), /2 more/);
  h.click("2 more");
  assert.equal(rows(), 5);
  const other = open(ids.map(working), { rows: 60 });
  other.update(ids.map((id) => idle(id)));
  other.press("\x1b=");
  assert.doesNotMatch(other.screen(), /2 more/);
});

test("C13 a full queue still says how many finished, within the frame", () => {
  const h = open([working("done"), asking("q1"), asking("q2"), asking("q3")], { cols: 120, rows: 14 });
  h.update([idle("done"), asking("q1"), asking("q2"), asking("q3")]);
  assert.match(h.screen(), /1 session finished/);
  assert.equal(h.lines().length, 14);
});

const fleet = () => [session("api", { subagents: [subagent("s1", { name: "worker" }), subagent("s2", { name: "gone", running: false, state: "completed" })] }), session("web"),
  session("mute", { capabilities: { sendMessage: false, answerQuestion: false, cancelSubagent: false, abortTurn: false } })];

test("C40 w lists who can be written to, and Enter opens the message of the one picked", () => {
  const h = open(fleet(), { rows: 40 });
  h.press("\x1bw");
  const rows = h.screen().split("\n").filter((l) => /^(› |  )(api|web|mute|    ↳)/.test(l)).map((l) => l.trimEnd());
  assert.deepEqual(rows.map((l) => l.slice(2).split(" · ")[0]), ["api", "    ↳ Worker", "    ↳ Gone", "mute", "web"]);
  h.press(KEY.down, KEY.down, KEY.down, KEY.down, KEY.down, KEY.down, KEY.down, KEY.down, KEY.down, KEY.enter);
  assert.equal(h.sent.length, 0);
  h.type("hello");
  h.press(KEY.enter);
  assert.deepEqual(h.sent.map((s) => [s.target.id, s.request]), [["web", { kind: "send_prompt", text: "hello" }]]);
});

test("C40 the text stays when the recipient changes in the list, and changing it sends nothing", () => {
  const h = open(fleet(), { rows: 40 });
  h.press("\t", KEY.enter);
  h.type("for api");
  h.press("\x1bw", KEY.down, KEY.down, KEY.down, KEY.down, KEY.enter);
  assert.match(h.screen(), /❯ for api/);
  assert.match(h.screen(), /web ⌄/);
  h.press("\x1bw", KEY.up, KEY.up, KEY.up, KEY.up, KEY.enter);
  assert.match(h.screen(), /❯ for api/);
  assert.match(h.screen(), /api ⌄/);
  assert.equal(h.sent.length, 0);
});

test("C40 the highlight stays on its entry when the list changes; a click picks and sends nothing", () => {
  const h = open(fleet(), { rows: 40 });
  h.press("\x1bw", KEY.down, KEY.down, KEY.down, KEY.down, KEY.down, KEY.down, KEY.down, KEY.down, KEY.down);
  const [api, web, mute] = fleet();
  h.update([{ ...api!, subagents: [...api!.subagents, subagent("s3", { name: "extra" })] }, web!, mute!]);
  assert.match(h.screen(), /^› web/m);
  h.click("↳ Extra");
  h.type("x");
  h.press(KEY.enter);
  assert.equal(h.sent[0]!.target.id, "api");
  assert.match((h.sent[0]!.request as { text: string }).text, /x/);
});
