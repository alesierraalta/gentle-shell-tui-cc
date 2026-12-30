// T39 UI wiring: typed paths and long-message staging before sending.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { STAGE_BYTES, TOO_LARGE, isStagedPath, type Staged } from "../../src/attach/stage.ts";
import { newDrafts } from "../../src/command-center/view.ts";
import { KEY, open, sendToCard, session } from "./harness.ts";

function makeTemp(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), "pcc-attach-wire-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const laptop = [{ name: "pc", local: true, status: "online" as const, since: null, reason: null }, { name: "laptop", local: false, status: "online" as const, since: null, reason: null }];
const textSent = (ui: ReturnType<typeof open>) => ui.sent.map((s) => (s.request as { text: string }).text);

test("a path typed in a message is only text, whether it is missing or a folder", (t) => {
  const dir = makeTemp(t);
  const said = `see ${join(dir, "nope.txt")} and ${dir}`;
  const ui = open([session("alpha")]);
  sendToCard(ui, "alpha", said);
  assert.deepEqual(textSent(ui), [said]);
});

test("a path typed in a message goes to a session on another machine as it is", (t) => {
  const file = join(makeTemp(t), "local.txt");
  writeFileSync(file, "data");
  const ui = open([session("remote", { machine: "laptop" })], { machines: laptop });
  sendToCard(ui, "remote", `look at ${file}`);
  assert.deepEqual(textSent(ui), [`look at ${file}`]);
});

test("a new session's message naming a missing file starts it", (t) => {
  const said = `read ${join(makeTemp(t), "missing.md")}`;
  const ui = open([]);
  ui.screen();
  ui.press(`\x1b[200~${said}\x1b[201~`);
  ui.screen();
  ui.hit(KEY.enter);
  assert.deepEqual(ui.started.map((s) => s.text), [said]);
});

test("local long message is staged to a private file and sends the short message", () => {
  const body = "a".repeat(4500);
  const ui = open([session("alpha")]);
  sendToCard(ui, "alpha", body, true);
  assert.equal(ui.sent.length, 1);
  assert.equal(ui.sent[0]!.request.kind, "send_prompt");
  const sent = (ui.sent[0]!.request as { kind: "send_prompt"; text: string }).text;
  const match = /"([^"]+)"/.exec(sent);
  assert.ok(match, `expected staged path in: ${sent}`);
  assert.ok(isStagedPath(match![1]!));
  assert.equal(readFileSync(match![1]!, "utf8"), body);
});

test("local message over 1 MiB fails staging with TOO_LARGE and is not sent", () => {
  const body = "b".repeat(STAGE_BYTES + 1);
  const drafts = newDrafts();
  drafts.field.isWholeSeen = () => true;
  const ui = open([session("alpha")], { drafts });
  sendToCard(ui, "alpha", body);
  assert.equal(ui.sent.length, 0);
  assert.match(ui.screen(), new RegExp(TOO_LARGE.slice(0, 35)));
});

test("remote long message stages via remote client and sends staged.message", async () => {
  const body = "c".repeat(4500);
  const stagedCalls: Array<{ machine: string; text: string }> = [];
  const fakePath = "/tmp/pi-command-center-messages-1000/message-0123456789abcdef0123456789abcdef.md";
  const fakeMsg = `My whole message is in the file "${fakePath}": read all of it before you do anything.`;
  const ui = open([session("remote", { machine: "laptop" })], {
    machines: [{ name: "pc", local: true, status: "online", since: null, reason: null }, { name: "laptop", local: false, status: "online", since: null, reason: null }],
    stage: async (machine, text): Promise<Staged> => {
      stagedCalls.push({ machine, text });
      return { ok: true, path: fakePath, message: fakeMsg };
    },
  });
  sendToCard(ui, "remote", body, true);
  await ui.tick();
  assert.deepEqual(stagedCalls, [{ machine: "laptop", text: body }]);
  assert.equal(ui.sent.length, 1);
  assert.deepEqual(ui.sent[0]!.request, { kind: "send_prompt", text: fakeMsg });
});

test("remote long message staging failure refuses without sending and restores text", async () => {
  const body = "d".repeat(4500);
  const words = "The helper on laptop is too old to take a long message. Update it there. Your message is still here.";
  const ui = open([session("remote", { machine: "laptop" })], {
    machines: [{ name: "pc", local: true, status: "online", since: null, reason: null }, { name: "laptop", local: false, status: "online", since: null, reason: null }],
    stage: async (): Promise<Staged> => ({ ok: false, reason: "old-helper", words }),
  });
  sendToCard(ui, "remote", body, true);
  await ui.tick();
  assert.equal(ui.sent.length, 0);
  const screen = ui.screen();
  assert.match(screen, /The helper on laptop is too old/);
  assert.ok(screen.includes("d".repeat(10)));
});
