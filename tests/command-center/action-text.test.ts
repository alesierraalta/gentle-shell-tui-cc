import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { sessionPanel } from "../../src/command-center/detail.ts";
import type { QuestionView } from "../../src/protocol/index.ts";
import { questionView } from "../../src/protocol/reader.ts";
import { KEY, open, session, unboxed } from "./harness.ts";

const SIZES = [{ cols: 80, rows: 24 }, { cols: 160, rows: 45 }];
type Size = (typeof SIZES)[number];

const waiting = (actionText: string) => {
  const part = { question: "Allow bash command?", header: "Permission", options: [{ label: "Allow once", description: null }, { label: "Deny", description: null }], multi: false, custom: false };
  const question: QuestionView = {
    ...part, parts: [part], kind: "prompt", toolCallId: "dialog-1", promptKind: "select", answerable: true, openedAt: 1,
    remoteKind: "tool_permission", actionText, digest: "sha256:perm-1", allowedOptions: [0, 1],
  };
  return session("s1", { state: "blocked", question, capabilities: { sendMessage: true, answerQuestion: true, cancelSubagent: false, abortTurn: false } });
};

/** The rows of the command as the screen shows them: what lies between the question and the session's line. */
function drawn(command: string, size: Size): string[] {
  const h = open([waiting(command)], size);
  h.hit("1");
  const screen = h.lines();
  h.center.dispose();
  for (const line of screen) assert.ok(visibleWidth(line) <= size.cols, line);
  const top = screen.findIndex((line) => line.includes("Allow bash command?"));
  assert.ok(top >= 0, screen.join("\n"));
  const x = screen[top]!.indexOf("Allow bash command?");
  const below = screen.slice(top + 1).map((line) => unboxed(line.slice(x).trimEnd()));
  const end = below.findIndex((line) => line.startsWith("s1 · "));
  assert.ok(end >= 0, screen.join("\n"));
  return below.slice(0, end);
}

const rebuilt = (rows: string[]) => rows.map((row) => row.replace(/⏎$/, "\n").replaceAll("→", "\t").replaceAll("·", " ")).join("");
const widthOfPanel = (size: Size) => visibleWidth(drawn("x".repeat(300), size)[0]!);

for (const size of SIZES) {
  const at = `at ${size.cols}x${size.rows}`;

  test(`two different commands never draw the same ${at}`, () => {
    const width = widthOfPanel(size);
    const full = `echo ok # ${"n".repeat(width - 10)}`;
    const pairs: Array<[string, string]> = [
      [`${full} rm x`, `${full}\nrm x`],
      [`${full}rm x`, `${full}\nrm x`],
      ["echo a \\\nrm x", "echo a \\ \nrm x"],
      [`${full}${" ".repeat(9)}b`, `${full} b`],
      ["a\tb", "a   b"],
      ["a\n\n\nb", "a\nb"],
      ["ls", "ls\n"],
      ["ls\n", "ls\n\n"],
      ["ls ", "ls"],
      [" ls", "ls"],
    ];
    for (const [one, other] of pairs) {
      assert.notDeepEqual(drawn(one, size), drawn(other, size), `${JSON.stringify(one)} and ${JSON.stringify(other)}`);
      assert.equal(rebuilt(drawn(one, size)), one, JSON.stringify(one));
      assert.equal(rebuilt(drawn(other, size)), other, JSON.stringify(other));
    }
  });

  test(`the drawn rows give back the exact command ${at}`, () => {
    let seed = 41;
    const random = (most: number) => (seed = (seed * 48271) % 2147483647) % most;
    const alphabet = ["a", "b", "z", " ", " ", " ", "\t", "\n", "\\", "#", "世", "ｗ"];
    const width = widthOfPanel(size);
    for (let n = 0; n < 200; n++) {
      // One in four has no line breaks, so it wraps several times.
      const letters = n % 4 ? alphabet : alphabet.filter((c) => c !== "\n");
      const most = n % 4 ? 30 : 240;
      let command = "q";
      for (let length = random(most); length > 0; length--) command += letters[random(letters.length)];
      if (n % 2) command = command.slice(1) + command[0];
      const rows = drawn(command, size);
      assert.equal(rebuilt(rows), command, JSON.stringify(command));
      for (const row of rows) assert.ok(visibleWidth(row) <= width, `${JSON.stringify(command)}: ${row}`);
    }
  });

  test(`approval waits for the last row of the command, blank ones included, ${at}`, async () => {
    const h = open([waiting(`ls${"\n".repeat(100)}`)], size);
    const approve = async () => {
      h.hit("1");
      await new Promise((resolve) => setTimeout(resolve, 650));
      h.hit(KEY.enter);
      await h.tick();
    };
    h.hit("1");
    h.screen();
    const x = h.at("Allow bash command?").x;
    await approve();
    assert.equal(h.sent.length, 0, "not before the last row is drawn");
    // Back to the top, then down: one page of it is not all of it.
    h.wheel(x, 10, -200);
    h.screen();
    h.wheel(x, 10, 5);
    h.screen();
    await approve();
    assert.equal(h.sent.length, 0, "not from part way down");
    for (let i = 0; i < 130 && !h.lines().some((line) => line.includes("Allow once")); i++) {
      h.wheel(x, 10, 1);
      h.screen();
    }
    await approve();
    assert.equal(h.sent.length, 1);
    h.center.dispose();
  });
}

test("the marks are painted dimmer than the command", () => {
  const s = waiting("a  b\tc\nd");
  const panel = sessionPanel(s, [s], {
    paint: { fg: (color: string, text: string) => `<${color}>${text}</>`, bold: (text: string) => text },
    width: 60, room: 20, machine: "pc", queue: [s], buttons: [], option: null, step: 0, marks: [], finished: false, all: new Set(),
  });
  const text = panel.lines.join("\n");
  assert.ok(text.includes("<text>a</><dim>··</><text>b</><dim>→</><text>c</><dim>⏎</>"), text);
});

test("a command with a mark of the drawing or right-to-left letters stays in its own terminal", () => {
  const asked = (actionText: string) => questionView({
    kind: "prompt", toolCallId: "dialog-1", question: "Allow?", options: [{ label: "Allow once" }, { label: "Deny" }],
    terminalOnly: false, remoteKind: "tool_permission", actionText, digest: "sha256:ok", allowedOptions: [0, 1],
  });
  const refused = ["a ⏎", "a → b", "a·b", "echo שלום", "echo سلام", "echo ܫܠܡ", "echo ހ", "echo ߒ", "echo ࠀ", "echo \u{10900}", "echo \u{1e900}", "echo ﭐ", "echo ﺍ"];
  for (const actionText of refused) {
    assert.equal(asked(actionText)?.answerable, false, JSON.stringify(actionText));
    assert.equal(asked(actionText)?.actionText, undefined, JSON.stringify(actionText));
  }
  assert.equal(asked("echo ñ -> .")?.answerable, true);
});
