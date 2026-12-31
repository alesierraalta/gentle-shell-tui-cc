import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { attachStore, formatNewBound, keepDrafts, REMOTE_NEW_PREFIX } from "../../src/command-center/launches.ts";
import { carriedOver, newDrafts, type Drafts } from "../../src/command-center/view.ts";
import { DRAFTS_SCHEMA, draftsDir } from "../../src/drafts/store.ts";
import { KEY, open, session } from "./harness.ts";

const cleanDir = (prefix: string) => mkdtempSync(join(process.env.TMPDIR || tmpdir(), prefix));

test("carriedOver promoting a remote new-session composer with bare bound 'new' does not start locally on Enter", async () => {
  const drafts = newDrafts();
  drafts.composers.set("r1", {
    kind: "new",
    sessionId: "",
    machine: "laptop",
    name: "a new session on laptop",
    bound: { to: null, as: "new" },
    input: { getValue: () => "run on laptop" },
    sending: false,
    returned: true,
  });

  const promoted = carriedOver(drafts, "pc");
  const ui = open([], { drafts: promoted, cwd: "/local/one", cols: 100, rows: 30 });
  ui.screen();
  await new Promise((r) => setTimeout(r, 650));
  ui.hit(KEY.enter);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(ui.started.length, 0, `Promoted remote draft started locally in ${JSON.stringify(ui.started)}!`);
});

test("unknown-folder remote draft does not offer Continue and does not start locally on second Enter", async () => {
  const drafts = newDrafts();
  drafts.to = null;
  drafts.destination = { machine: null, folder: "/local/one" };
  drafts.field.setText("hello laptop");
  drafts.bound = { to: null, as: `${REMOTE_NEW_PREFIX}laptop`, held: true };

  const ui = open([], { drafts, cwd: "/local/one", cols: 100, rows: 30 });
  const before = ui.screen();
  ui.hit(KEY.enter);
  const after = ui.screen();
  assert.doesNotMatch(after, /\bContinue\b/, `Expected no Continue button for unknown-folder remote draft:\n${after}`);
  await new Promise((r) => setTimeout(r, 650));
  ui.hit(KEY.enter);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ui.started.length, 0, `Second Enter started locally:\n${before}\n${after}`);
});

test("unknown-folder remote draft saved to disk and restored keeps the rule", () => {
  const dir = cleanDir("g3-restore-");
  try {
    const storeDir = draftsDir(dir);
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(storeDir, "999999.22222222-2222-4222-8222-222222222222.json"),
      JSON.stringify({
        schema: DRAFTS_SCHEMA,
        box: { text: "saved for laptop", to: null, bound: { to: null, as: `${REMOTE_NEW_PREFIX}laptop`, held: true } },
        messages: [],
      }),
      { mode: 0o600 },
    );

    const reloaded = newDrafts();
    reloaded.destination = { machine: null, folder: "/local/one" };
    attachStore(reloaded, dir, "pc");
    assert.equal(reloaded.bound?.as, `${REMOTE_NEW_PREFIX}laptop`);
    assert.equal(reloaded.bound?.held, true);
    assert.equal(reloaded.destination, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function menuRowsAfterTitle(screen: string): string[] {
  const lines = screen.split("\n");
  const idx = lines.findIndex((l) => l.includes("Where to start the new session"));
  assert.ok(idx >= 0, `Expected places menu title in screen:\n${screen}`);
  return lines.slice(idx + 1);
}

function cursorRow(rows: string[]): string | undefined {
  return rows.find((l) => /^› /.test(l)) ?? rows.find((l) => /^✓ /.test(l));
}

test("places menu shows the whole row under the cursor at 40x24 and 80x24 on first screen and map", () => {
  const cases = [
    { name: "first-screen 40x24", cols: 40, rows: 24, sessions: [] },
    { name: "first-screen 80x24", cols: 80, rows: 24, sessions: [] },
    { name: "map 40x24", cols: 40, rows: 24, sessions: [session("s1", { state: "working" })] },
    { name: "map 80x24", cols: 80, rows: 24, sessions: [session("s1", { state: "working" })] },
  ];

  for (const c of cases) {
    const drafts = newDrafts();
    drafts.to = null;
    drafts.destination = { machine: "laptop", folder: "/remote/repo-remote" };
    drafts.field.setText("line one of draft\nline two of draft");
    drafts.bound = { to: null, as: "new:/local/repo-a", held: true };
    const ui = open(c.sessions, {
      drafts,
      cwd: "/local/repo-a",
      cols: c.cols,
      rows: c.rows,
      machines: [
        { name: "pc", local: true, status: "online", since: null, reason: null },
        { name: "laptop", local: false, status: "online", since: null, reason: null, startSession: true },
      ],
      remoteFolders: async () => ({
        ok: true,
        repos: [
          { path: "/remote/repo-remote", name: "repo-remote", label: "repo-remote" },
          { path: "/remote/repo-b", name: "repo-b", label: "repo-b" },
          { path: "/remote/repo-c", name: "repo-c", label: "repo-c" },
          { path: "/remote/repo-d", name: "repo-d", label: "repo-d" },
        ],
        completions: [],
        incomplete: false,
        truncated: false,
      }),
    });
    ui.screen();
    // Open places menu via + New session
    ui.click("+ New session");

    // Check cursor on first row (move up to top)
    for (let i = 0; i < 10; i++) ui.hit(KEY.up);
    let rows = menuRowsAfterTitle(ui.screen());
    assert.ok(cursorRow(rows), `${c.name}: first cursor row missing after title:\n${rows.join("\n")}`);
    assert.match(cursorRow(rows)!, /repo-a|New session/, `${c.name}: unexpected first row: ${cursorRow(rows)}`);

    // Check cursor on a middle row
    for (let i = 0; i < 3; i++) ui.hit(KEY.down);
    rows = menuRowsAfterTitle(ui.screen());
    assert.ok(cursorRow(rows), `${c.name}: middle cursor row missing after title:\n${rows.join("\n")}`);

    // Check cursor on the last row (Another folder…)
    for (let i = 0; i < 10; i++) ui.hit(KEY.down);
    rows = menuRowsAfterTitle(ui.screen());
    const last = cursorRow(rows);
    assert.ok(last, `${c.name}: last cursor row missing after title:\n${rows.join("\n")}`);
    assert.match(last!, /Another folder/, `${c.name}: expected Another folder on last row, got: ${last}`);
  }
});

test("G4b: Enter on places menu at 40x14 when no row fits chooses nothing and sends nothing", async () => {
  const drafts = newDrafts();
  drafts.to = null;
  drafts.destination = { machine: "laptop", folder: "/remote/repo-remote" };
  drafts.field.setText("line one of draft\nline two of draft");
  drafts.bound = { to: null, as: "new:/local/repo-a", held: true };
  const ui = open([], {
    drafts,
    cwd: "/local/repo-a",
    cols: 40,
    rows: 14,
    machines: [
      { name: "pc", local: true, status: "online", since: null, reason: null },
      { name: "laptop", local: false, status: "online", since: null, reason: null, startSession: true },
    ],
    remoteFolders: async () => ({
      ok: true,
      repos: [{ path: "/remote/repo-remote", name: "repo-remote", label: "repo-remote" }],
      completions: [],
      incomplete: false,
      truncated: false,
    }),
  });
  ui.screen();
  ui.click("+ New session");
  ui.screen();
  ui.hit(KEY.enter);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ui.started.length, 0, "Enter should not start a session when no row fits");
  assert.deepEqual(drafts.destination, { machine: "laptop", folder: "/remote/repo-remote" });
});

test("typed path read that resolves after destination change is not attached", async () => {
  const drafts = newDrafts();
  drafts.to = null;
  drafts.destination = { machine: null, folder: "/local/a" };

  let resolveClip!: (v: { ok: true; image: { name: string; size: number; mimeType: "image/png"; bytes: Buffer } }) => void;
  const clipPromise = new Promise<{ ok: true; image: { name: string; size: number; mimeType: "image/png"; bytes: Buffer } }>((r) => { resolveClip = r; });

  const ui = open([], {
    drafts,
    cwd: "/local/a",
    cols: 100,
    rows: 30,
    clipboard: () => clipPromise,
  });
  ui.screen();
  ui.hit("\x16");
  drafts.destination = { machine: "laptop", folder: "/remote/b" };
  resolveClip({ ok: true, image: { name: "p.png", size: 3, mimeType: "image/png", bytes: Buffer.from("abc") } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(drafts.field.images.length, 0);
  const screen = ui.screen();
  assert.match(screen, /not added/i, `Expected notice saying image was not added:\n${screen}`);
});

test("folder with ANSI escape sequence is shown clean in box line, menu, starting line, and kept text", () => {
  const dirtyFolder = "/local/app\x1b[31mred";
  const drafts = newDrafts();
  drafts.to = null;
  drafts.destination = { machine: null, folder: dirtyFolder };
  drafts.composers.set("k1", {
    kind: "new",
    sessionId: "",
    name: formatNewBound(dirtyFolder),
    bound: { to: null, as: formatNewBound(dirtyFolder), held: true },
    input: { getValue: () => "saved text" },
    sending: false,
    returned: true,
  });
  const s = session("s1", { state: "working", project: { cwd: dirtyFolder, name: "app\x1b[31mred" } as never });
  const ui = open([s], {
    drafts,
    cwd: dirtyFolder,
    cols: 80,
    rows: 24,
  });
  const closed = ui.screen();
  assert.ok(!closed.includes("\x1b[31m"), `Raw ANSI escape leaked in screen:\n${closed}`);
  assert.match(closed, /appred/, `Expected sanitized folder name in box line:\n${closed}`);
  ui.click("+ New session");
  const opened = ui.screen();
  assert.ok(!opened.includes("\x1b[31m"), `Raw ANSI escape leaked in menu:\n${opened}`);
  assert.match(opened, /New session in appred/, `Expected sanitized folder name in menu:\n${opened}`);
});
