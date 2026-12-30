import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sendAction, type ActionRequest } from "../../src/protocol/index.ts";
import { questionView } from "../../src/protocol/reader.ts";
import { feedName, sessionsDir } from "../../src/protocol/wire.ts";
import { fakeInboxOwner, tempDir } from "../protocol/fixtures.ts";
import { KEY, open, session, unboxed } from "./harness.ts";

const SIZES = [{ cols: 80, rows: 24 }, { cols: 160, rows: 45 }];
const TITLE = "Allow guarded git push?";
const OPTIONS = [{ label: "Allow once" }, { label: "Allow for this session" }, { label: "Deny" }];
/** gentle-shell's `guardedCommandPreview`: flattened, at most 180 characters, cut ends marked. */
const previewOf = (command: string, from = 0) => {
  const flat = command.slice(from).replace(/\s+/g, " ").trim();
  const head = from > 0 ? "…" : "";
  return flat.length + head.length > 180 ? `${head}${flat.slice(0, 179 - head.length)}…` : `${head}${flat}`;
};

/** What gentle-shell publishes for a permission dialog. */
const published = (command: string, overrides: Record<string, unknown> = {}) => ({
  kind: "prompt", toolCallId: "dialog-1", question: TITLE, header: previewOf(command), options: OPTIONS,
  promptKind: "select", terminalOnly: false, remoteKind: "tool_permission", actionText: command,
  digest: "sha256:first", allowedOptions: [0, 2], ...overrides,
});

const asking = (pending: unknown) => session("s1", {
  state: "blocked", question: questionView(pending),
  capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: false },
});

function shown(pending: unknown, size: { cols: number; rows: number }) {
  const h = open([asking(pending)], size);
  h.screen();
  h.hit("1");
  return h;
}

/** The right panel alone: beside the map from 116 columns, the whole screen under that. */
const panelOf = (h: ReturnType<typeof open>, cols: number) => {
  const width = cols >= 116 ? Math.min(64, Math.max(46, Math.floor(cols * 0.32))) : cols;
  return h.lines().map((line) => unboxed(line.slice(cols - width))).join("\n");
};

/** What cc says after "Allow once" was pressed and the session had `now` by the time it was sent. */
async function answeredWhen(now: unknown, size: { cols: number; rows: number }) {
  const first = published("git push origin main");
  const h = shown(first, size);
  h.hit("1");
  await new Promise((r) => setTimeout(r, 650));
  h.hit(KEY.enter);
  assert.equal(h.sent.length, 1, h.screen());

  const dir = tempDir();
  mkdirSync(sessionsDir(dir), { recursive: true });
  writeFileSync(join(sessionsDir(dir), `${feedName("s1")}.json`), JSON.stringify({ pendingQuestion: now }), { mode: 0o600 });
  const owner = fakeInboxOwner(dir, "s1", () => ({ ok: true, data: {} }));
  const outcome = await sendAction({ id: "s1", agentDir: dir, hubDir: null }, h.sent[0]!.request as ActionRequest, { timeoutMs: 500, pollMs: 5 });
  owner.close();
  h.update([asking(now)]);
  await h.settle(outcome);
  const screen = h.screen().split("\n").map(unboxed).join(" ").replace(/\s+/g, " ");
  h.center.dispose();
  return { outcome, screen, wrote: owner.seen.length };
}

for (const size of SIZES) {
  const at = `${size.cols}x${size.rows}`;

  test(`a permission replaced before the answer arrived says so in plain words at ${at}`, async () => {
    const { outcome, screen, wrote } = await answeredWhen(published("git push --force origin main", { toolCallId: "dialog-2", digest: "sha256:second" }), size);
    assert.equal(outcome.status, "rejected");
    assert.equal(wrote, 0);
    assert.match(screen, /This question is no longer waiting: it asks something else now\. Nothing was sent\./);
    assert.doesNotMatch(screen, /rejected|answer_in_terminal|question_changed|in that session's terminal/);
  });

  test(`a permission gone before the answer arrived says it waits no more at ${at}`, async () => {
    const { screen, wrote } = await answeredWhen(null, size);
    assert.equal(wrote, 0);
    assert.match(screen, /This question is no longer waiting for an answer\. Nothing was sent\./);
    assert.doesNotMatch(screen, /rejected|answer_in_terminal|question_changed/);
  });

  test(`the same permission that must be answered there keeps the terminal words, without a code, at ${at}`, async () => {
    const { screen, wrote } = await answeredWhen(published("git push origin main", { allowedOptions: [2] }), size);
    assert.equal(wrote, 0);
    assert.match(screen, /Answer this permission or dialog in that session's terminal/);
    assert.doesNotMatch(screen, /answer_in_terminal/);
  });

  test(`a permission shown whole shows its command once at ${at}`, () => {
    const command = `git push origin main\necho ${"one ".repeat(50)}tail-marker`;
    const h = shown(published(command), size);
    const panel = panelOf(h, size.cols);
    assert.equal(panel.split("git push origin main").length - 1, 1, panel);
    assert.ok(panel.includes("tail-marker"), panel);
    assert.ok(panel.includes(TITLE), panel);
    assert.ok(!panel.includes("…"), panel);
    h.center.dispose();
  });

  test(`a permission still needs its exact command read whole at ${at}`, async () => {
    const command = Array.from({ length: 150 }, (_, i) => `echo ${String(i).padStart(3, "0")}`).join("\n");
    const h = shown(published(command), size);
    h.hit("1");
    await new Promise((r) => setTimeout(r, 650));
    h.hit(KEY.enter);
    await h.tick();
    assert.equal(h.sent.length, 0, h.screen());
    h.center.dispose();
  });

  test(`a command too long to publish whole keeps its cut preview and its own tab at ${at}`, () => {
    const command = `echo start-marker ${"x".repeat(100)}; git push --force origin main; ${"echo more; ".repeat(200)}echo end-marker`;
    const trigger = command.indexOf("git push") - 60;
    const h = shown({ kind: "prompt", toolCallId: "dialog-1", question: TITLE, header: previewOf(command, trigger), options: OPTIONS, promptKind: "select", terminalOnly: true }, size);
    const panel = panelOf(h, size.cols);
    const words = panel.replace(/[│╭╮╰╯]/g, "").replace(/\s+/g, " ");
    assert.match(words, /…x+/, panel);
    assert.match(words, /…: Allow guarded/, panel);
    assert.ok(!panel.includes("end-marker"), panel);
    assert.ok(panel.includes("Only its own tab can take this answer."), panel);
    h.center.dispose();
  });
}
