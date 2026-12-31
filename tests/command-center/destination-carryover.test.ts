import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { attachStore, formatNewBound } from "../../src/command-center/launches.ts";
import { carriedOver, newDrafts, type Drafts } from "../../src/command-center/view.ts";
import { DRAFTS_SCHEMA, draftsDir } from "../../src/drafts/store.ts";
import { KEY, open } from "./harness.ts";

const cleanDir = (prefix: string) => mkdtempSync(join(process.env.TMPDIR || tmpdir(), prefix));

test("carriedOver preserves held:true when migrating legacy folder+machine draft with old rules", () => {
  const drafts = newDrafts();
  drafts.field.setText("do not move silently");
  drafts.to = null;
  const legacy = {
    ...drafts,
    rules: 0,
    bound: { to: null, as: "new", held: true },
    folder: "/remote/app",
    machine: "laptop",
  } as unknown as Partial<Drafts>;

  const out = carriedOver(legacy, "pc");
  assert.equal(out.destination?.machine, "laptop");
  assert.equal(out.destination?.folder, "/remote/app");
  assert.equal(out.bound?.as, formatNewBound("/remote/app", "laptop"));
  assert.equal(out.bound?.held, true, `Expected held:true preserved, got ${JSON.stringify(out.bound)}`);
});

test("carriedOver preserves machine when promoting a single legacy new-session composer with folder+machine", () => {
  const drafts = newDrafts();
  drafts.composers.set("old1", {
    kind: "new",
    sessionId: "",
    machine: "laptop",
    name: "a new session on laptop",
    folder: "/remote/app",
    input: { getValue: () => "run deploy" },
    sending: false,
    returned: true,
  } as unknown as Drafts["composers"] extends Map<string, infer V> ? V : never);

  const out = carriedOver(drafts, "pc");
  assert.equal(out.destination?.machine, "laptop", `Expected machine 'laptop', got ${JSON.stringify(out.destination)}`);
  assert.equal(out.destination?.folder, "/remote/app");
  assert.equal(out.bound?.as, formatNewBound("/remote/app", "laptop"), `Expected remote bound, got ${JSON.stringify(out.bound)}`);
});

test("putBack + Enter after settle does not start a remote new-session composer with bare bound 'new' locally", async () => {
  const drafts = newDrafts();
  drafts.to = null;
  drafts.destination = { machine: null, folder: "/local/one" };
  drafts.composers.set("r1", {
    kind: "new",
    sessionId: "",
    machine: "laptop",
    name: "a new session on laptop",
    bound: { to: null, as: "new", held: true },
    input: { getValue: () => "hello laptop" },
    sending: false,
    returned: true,
  });

  const ui = open([], { drafts, cwd: "/local/one", cols: 100, rows: 30 });
  ui.screen();
  ui.click("Put it back");
  ui.screen();
  await new Promise((r) => setTimeout(r, 650));
  ui.hit(KEY.enter);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(ui.started.length, 0, `Remote draft with bare 'new' bound started locally in ${JSON.stringify(ui.started)}!`);
});

test("attachStore clears stale drafts.destination when restoring a box with no folder bound", () => {
  const dir = cleanDir("r3-restore-");
  try {
    const storeDir = draftsDir(dir);
    mkdirSync(storeDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(storeDir, "999999.11111111-1111-4111-8111-111111111111.json"),
      JSON.stringify({
        schema: DRAFTS_SCHEMA,
        box: { text: "old local draft", to: null, bound: { to: null, as: "new" } },
        messages: [],
      }),
      { mode: 0o600 },
    );

    const drafts = newDrafts();
    drafts.destination = { machine: "laptop", folder: "/remote/app" };
    attachStore(drafts, dir, "pc");

    assert.equal(drafts.destination?.machine ?? null, null, `Stale remote destination leaked onto restored bare-new box: ${JSON.stringify(drafts.destination)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("carriedOver populates destination from bound.as when legacy folder field is absent", () => {
  const drafts = newDrafts();
  drafts.to = null;
  drafts.destination = undefined;
  drafts.field.setText("for laptop");
  drafts.bound = { to: null, as: formatNewBound("/remote/app", "laptop"), held: true };

  const out = carriedOver(drafts, "pc");
  assert.deepEqual(out.destination, { machine: "laptop", folder: "/remote/app" }, `Destination was not recovered from bound.as: ${JSON.stringify(out.destination)}`);
});

test("clipboard image pasted for one new-session destination is not attached after switching destination", async () => {
  const drafts = newDrafts();
  drafts.to = null;
  drafts.destination = { machine: null, folder: "/local/folder-a" };

  let resolveClip!: (v: { ok: true; image: { name: string; size: number; mimeType: "image/png"; bytes: Buffer } }) => void;
  const clipPromise = new Promise<{ ok: true; image: { name: string; size: number; mimeType: "image/png"; bytes: Buffer } }>((r) => { resolveClip = r; });

  const ui = open([], {
    drafts,
    cwd: "/local/folder-a",
    cols: 100,
    rows: 30,
    clipboard: () => clipPromise,
  });
  ui.screen();
  ui.hit("\x16");
  drafts.destination = { machine: "laptop", folder: "/remote/folder-b" };
  resolveClip({ ok: true, image: { name: "shot.png", size: 4, mimeType: "image/png", bytes: Buffer.from("png!") } });
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(drafts.field.images.length, 0, `Image pasted for /local/folder-a was attached to laptop:/remote/folder-b!`);
});
