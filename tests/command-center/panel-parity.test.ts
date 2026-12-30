// T34: the panel behaves as GPUI's (docs/gaps.md, "Panel, questions and keys").
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { getCapabilities, setCapabilities, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { agentPanel, type Panel, type PanelState, sessionPanel } from "../../src/command-center/detail.ts";
import type { SessionView, TaskView } from "../../src/protocol/index.ts";
import { asking, question, session, subagent } from "./harness.ts";

const paint = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
const state = (extra: Partial<PanelState> = {}): PanelState => ({
  paint, width: 50, room: 40, machine: "pc", queue: [], buttons: [{ id: "open", label: "Open session" }],
  option: null, step: 0, marks: [], finished: false, all: new Set(), ...extra,
});
const rows = (panel: Panel) => panel.lines.map((line) => stripTerminalSequences(line).trimEnd());
const drawn = (s: SessionView, extra: Partial<PanelState> = {}) => {
  const panel = sessionPanel(s, [s], state(extra));
  return { panel, lines: rows(panel), text: rows(panel).join("\n"), ids: panel.marks.map((mark) => mark.id) };
};
const drawnAgent = (s: SessionView, agent: string, extra: Partial<PanelState> = {}) => {
  const panel = agentPanel(s, agent, [s], state(extra));
  return { panel, text: rows(panel).join("\n"), ids: panel.marks.map((mark) => mark.id) };
};
const openings = (panel: Panel) => Object.entries(panel.opens ?? {}).filter(([id]) => id.startsWith("resource:")).map(([, opening]) => opening);
/** The panel's words with the wrapping taken out. */
const flat = (text: string) => text.replace(/\s+/g, " ");
const before = (text: string, ...words: string[]) => {
  const at = words.map((word) => text.indexOf(word));
  assert.ok(at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1]!)), `not in this order: ${words.join(" < ")}\n${text}`);
};
const said = (text: string) => ({ from: "agent" as const, to: null, text, at: null });
const task = (n: number, state: string): TaskView => ({ id: n, title: `step ${String(n).padStart(2, "0")}`, state, note: null });
const toDo = (...states: string[]) => session("a", { tasks: { items: states.map((s, i) => task(i + 1, s)), done: 0, total: states.length, open: 0, current: null } });
const titles = (text: string) => [...text.matchAll(/step (\d\d)/g)].map((m) => Number(m[1]));
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

const dir = mkdtempSync(join(tmpdir(), "pcc-panel-"));
writeFileSync(join(dir, "real.ts"), "x");
after(() => rmSync(dir, { recursive: true, force: true }));

// 1. To-do
test("the to-do window shows the task under way with the two before it, and says how many are above and below", () => {
  const { text, lines } = drawn(toDo(...Array(8).fill("done"), "in_progress", ...Array(6).fill("pending")));
  assert.deepEqual(titles(text), range(7, 13));
  before(text, "6 more", "step 07", "step 13", "2 more");
  assert.equal(lines.filter((line) => /^\d+ more$/.test(line)).length, 2);
});

test("with none under way the window is around the first one left, and at the end it keeps seven", () => {
  assert.deepEqual(titles(drawn(toDo(...Array(5).fill("done"), ...Array(10).fill("pending"))).text), range(4, 10));
  const end = drawn(toDo(...Array(10).fill("done"))).text;
  assert.deepEqual(titles(end), range(4, 10));
  assert.match(end, /3 more/);
  const all = drawn(toDo(...Array(10).fill("done")), { all: new Set(["tasks"]) }).text;
  assert.deepEqual(titles(all), range(1, 10));
  assert.match(all, /Show fewer/);
});

// 2. Order
test("the answers come first, then the buttons, then what it last said", () => {
  const s = asking("a");
  s.messages = [said("old words")];
  for (const room of [40, 10]) before(drawn(s, { room }).text, "Proceed?", "Yes", "Or answer above", "Open session", "What it last said".toUpperCase(), "old words");
});

// 3. Subagents and resources
const sent = (taskId: string, text: string) => ({ from: { sessionId: "a", label: null }, to: { sessionId: null, label: "worker" }, text, at: 1, subagent: { kind: "task" as const, direction: "to" as const, taskId } });

test("a subagent's row says its task and what it is doing now", () => {
  const s = session("a", { subagents: [subagent("t1", { name: "worker", step: "cargo test" }), subagent("t2", { name: "scout", step: "" })], messages: [sent("t1", "Write the tests\nand more"), sent("t2", "Read the guide")] });
  const { text } = drawn(s);
  assert.match(text, /Write the tests · cargo test/);
  assert.match(text, /^  Read the guide$/m);
  assert.doesNotMatch(text, /and more/);
});

test("a resource has its kind's mark and its whole address, wrapped and never cut", () => {
  const long = "https://example.com/a/very/long/address/that/does/not/fit/in/one/line/of/the/panel?q=1234567890";
  const s = session("a", { messages: [said(`see ${long} and https://github.com/a/b/pull/12`)] });
  const { text, lines } = drawn(s, { width: 40, all: new Set(["said"]) });
  const section = text.slice(text.indexOf("RESOURCES"));
  assert.match(section, /^⎇ Pull request  a\/b #12$/m);
  assert.match(section, /^○ Page/m);
  assert.ok(section.replace(/\n\s*/g, "").includes(long.slice(8)), section);
  assert.ok(section.replace(/\n\s*/g, "").includes("https://github.com/a/b/pull/12"), section);
  assert.ok(lines.every((line) => visibleWidth(line) <= 40), text);
});

test("a resource is pressed to be opened or copied: only web addresses and files that exist here", () => {
  const s = session("a", {
    project: { cwd: dir, branch: null, dirty: null }, files: ["real.ts", "missing.ts", "real.ts\x1b[2J"],
    messages: [said("https://example.com/x‮gnp.exe javascript:alert(1) file:///etc/passwd http://localhost:3000")],
  });
  const off = drawn(s);
  assert.equal(off.ids.filter((id) => id.startsWith("resource:")).length, 0);
  const { panel, text } = drawn(s, { opens: true });
  assert.deepEqual(openings(panel), [
    { how: "open", at: "http://localhost:3000" },
    { how: "open", at: "https://example.com/x" },
    { how: "open", at: join(dir, "real.ts") },
  ]);
  assert.doesNotMatch(panel.lines.join("").split("RESOURCES")[1]!, /[\x1b‮]/);
  assert.match(text, /File  missing\.ts/);
});

test("of another machine a file or a local page is copied and a page opens", () => {
  const s = session("a", { machine: "far", files: ["src/x.ts"], messages: [said("https://example.com http://127.0.0.1:8080")] });
  assert.deepEqual(openings(drawn(s, { opens: true }).panel), [
    { how: "copy", at: "http://127.0.0.1:8080" },
    { how: "open", at: "https://example.com" },
    { how: "copy", at: "/work/a-repo/src/x.ts" },
  ]);
});

test("a link in what it last said is pressed, also where it wraps, and only a web one", () => {
  const long = "https://example.com/a/very/long/address/that/wraps/over/two/lines";
  const s = session("a", { messages: [said(`Read [the guide](${long}) and [this](file:///etc/passwd).`)] });
  assert.equal(drawn(s).ids.filter((id) => id.startsWith("link:")).length, 0);
  const { panel, lines } = drawn(s, { opens: true, width: 40 });
  const marks = panel.marks.filter((mark) => mark.id.startsWith("link:"));
  assert.ok(marks.length >= 2);
  assert.deepEqual([...new Set(marks.map((mark) => mark.id))], ["link:0"]);
  assert.equal(marks.map((mark) => lines[mark.y]!.slice(mark.x, mark.x + mark.width)).join(""), long);
  assert.deepEqual(panel.opens?.["link:0"], { how: "open", at: long });
});

test("an address that only starts like a link is not that link", () => {
  const s = session("a", { messages: [said("https://a.example https://a.example.evil.test")] });
  const { panel, lines } = drawn(s, { opens: true });
  for (const mark of panel.marks.filter((m) => m.id.startsWith("link:"))) assert.equal(lines[mark.y]!.slice(mark.x, mark.x + mark.width), panel.opens![mark.id]!.at);
});

test("a link's address is written out and never made clickable by the terminal itself", () => {
  const was = getCapabilities();
  setCapabilities({ ...was, hyperlinks: true });
  try {
    const panel = sessionPanel(session("a", { messages: [said("[the guide](file:///etc/passwd)")] }), [], state());
    assert.doesNotMatch(panel.lines.join("\n"), /\x1b\]8;/);
    assert.match(rows(panel).join("\n"), /the guide \(file:\/\/\/etc\/passwd\)/);
  } finally { setCapabilities(was); }
});

// 4. Nothing yet, loading
test("a session that has nothing to show says so, or that it is loading", () => {
  const s = session("a", { recent: {} });
  assert.match(drawn(s).text, /It hasn't done anything yet\./);
  assert.match(drawn(s, { loading: true }).text, /Loading session…/);
  for (const busy of [{ messages: [said("hi")] }, { files: ["x"] }, { subagents: [subagent("t")] }, { tasks: { items: [], done: 1, total: 2, open: 1, current: null } }]) {
    assert.doesNotMatch(drawn(session("a", busy), { loading: true }).text, /done anything|Loading/);
  }
});

// 5. Preview and written answers
test("an option's preview is a block of its own of six lines at most, under what it means", () => {
  const preview = range(1, 9).map((n) => `row ${n}`).join("\n");
  const { panel, lines } = drawn(asking("a", { options: [{ label: "Grid", description: "two columns", preview }] }));
  const [from, to] = panel.options[0]!;
  assert.deepEqual(lines.slice(from, to).map((line) => line.trim()), ["Grid                                       [1]".trim(), "two columns", "┊ row 1", "┊ row 2", "┊ row 3", "┊ row 4", "┊ row 5", "┊ row 6…"].map((line, i) => (i === 0 ? lines[from]!.trim() : line)));
});

test("a question that takes only words says to write the answer above", () => {
  const { text } = drawn(asking("a", { options: [] }));
  assert.match(text, /Write your answer above\./);
  assert.doesNotMatch(text, /Or answer above/);
});

// 6. A new question never replaces the one being read
const old = question({ toolCallId: "old", question: "Keep the old one?", parts: [{ question: "Keep the old one?", header: null, options: [{ label: "Keep", description: null }], multi: false, custom: true, context: { happening: "it was asked", done: null, risk: null, recommendation: null, ifUnanswered: null } }] });
const commits = (panel: Panel) => panel.marks.filter((mark) => mark.commit).map((mark) => mark.id);

test("when it asks something else the old question stays, cannot be answered, and offers the new one", () => {
  const { panel, text, ids } = drawn(asking("a"), { kept: old, option: 0 });
  before(flat(text), "Keep the old one?", "it was asked", "This question is no longer waiting: it asks something else now.", "See what it asks now", "Open session");
  assert.doesNotMatch(text, /Proceed\?|Yes|\[1\]|Keep  |answer above|Send it as/);
  assert.deepEqual(panel.options, []);
  assert.deepEqual(commits(panel), []);
  assert.ok(ids.includes("see-question"));
});

test("when the kept question is gone, what is written can be sent as a message", () => {
  const { panel, text } = drawn(session("a"), { kept: old, written: true });
  before(flat(text), "Keep the old one?", "This question is no longer waiting for an answer.", "Continue", "Send it as a message");
  assert.deepEqual(commits(panel), ["send-instead"]);
});

test("a question that comes while the session is being read waits to be asked for", () => {
  const { panel, text, ids } = drawn(asking("a"), { kept: null });
  before(flat(text), "It has a question for you now.", "See what it asks now", "Open session");
  assert.doesNotMatch(text, /Proceed\?|Yes/);
  assert.deepEqual(commits(panel), []);
  assert.ok(ids.includes("see-question"));
});

test("out of reach comes before gone: the kept question is read with its options and takes no answer", () => {
  const s = asking("a");
  s.unreachable = true;
  const { panel, text } = drawn(s, { kept: old, written: true });
  before(flat(text), "Keep the old one?", "it was asked Keep Its machine is out of reach.");
  assert.doesNotMatch(text, /Proceed\?|no longer waiting|Send it as/);
  assert.deepEqual(commits(panel), []);
});

test("the kept question that is still asked is answered as ever", () => {
  const s = asking("a");
  assert.deepEqual(drawn(s, { kept: s.question }).lines, drawn(s).lines);
});

// 7. Closed, moved, out of reach
test("closed, moved and out of reach keep the panel with their own words and nothing to press", () => {
  const s = asking("a");
  s.messages = [said("old words")];
  for (const [gone, words] of [["closed", "This session closed."], ["moved", "Its tab shows another conversation now. Choose it again to write to that one."], ["away", "Its machine is out of reach."]] as const) {
    const { text, ids, panel } = drawn(s, { gone, queue: [s] });
    before(flat(text), "Context", "Proceed?", "a · a-repo", words);
    assert.doesNotMatch(text, /Yes|Open session|old words|for you/);
    assert.deepEqual(ids.filter((id) => id !== "back"), []);
    assert.deepEqual(panel.options, []);
    assert.match(flat(drawnAgent(session("a", { subagents: [subagent("t")] }), "t", { gone }).text), new RegExp(words.replace(/\./g, "\\.")));
  }
});

test("a session out of reach keeps its question to read, says so under it and takes no answer", () => {
  const s = asking("a");
  s.unreachable = true;
  const { panel, text } = drawn(s);
  before(flat(text), "Proceed?", "Yes", "Its machine is out of reach.");
  assert.equal(text.match(/out of reach/g)?.length, 1);
  assert.doesNotMatch(text, /Only its own tab/);
  assert.deepEqual(panel.options, []);
  assert.deepEqual(commits(panel), []);
});

// 8. Subagent panel
test("a subagent's panel says whose it is, leads back to it, and that a message does not answer its question", () => {
  const s = asking("a");
  s.subagents = [subagent("t", { name: "worker" })];
  s.messages = [sent("t", "Write the tests")];
  const { panel, text, ids } = drawnAgent(s, "t", { see: true });
  const lines = rows(panel);
  assert.match(lines[0]!, /^Subagent of “a” +See “a”$/);
  assert.equal(text.match(/Subagent of/g)?.length, 1);
  assert.match(text, /^Worker, Write the tests$/m);
  assert.ok(ids.includes("see-session"));
  before(flat(text), "It only listens to “a”.", "It doesn't answer the question “a” has for you.");
  assert.doesNotMatch(drawnAgent(session("a", { subagents: [subagent("t")] }), "t").text, /doesn't answer/);
});

test("the panel sums the chat up: what it was asked, what it did, what it last said, and what it runs on", () => {
  const s = session("a", {
    messages: [said("The tests pass.")], contextPercent: 42, model: { id: "opus", provider: null, effort: "low" },
    recent: { asked: "fix the reconnect loop", steps: [{ id: "1", text: "Bash npm test", state: "running" }] },
    tasks: { items: [task(1, "in_progress")], done: 0, total: 1, open: 1, current: null },
  });
  const { text, ids } = drawn(s);
  before(text, "Open session", "WHAT IT WAS LAST ASKED", "fix the reconnect loop", "WHAT IT DID LATELY", "Bash npm test", "WHAT IT LAST SAID", "The tests pass.", "ITS TO-DO", "Model", "42%");
  assert.ok(!ids.includes("asked"));
  assert.ok(drawn({ ...s, recent: { asked: "word\n".repeat(20) } }).ids.includes("asked"));
});

test("a chat that did nothing yet says so once, and one from an older machine asks for no update", () => {
  const fresh = drawn(session("a", { recent: {} })).text;
  assert.match(fresh, /It hasn't done anything yet\./);
  assert.doesNotMatch(fresh, /known here/);
  // An older machine sends no summary, so whether it did anything isn't known.
  const older = flat(drawn(session("a", { machine: "laptop" })).text);
  assert.doesNotMatch(older, /done anything|Update Gentle Shell/);
});
