import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { DRAFTS_LIMITS, draftsDir, type DraftsProblem, openDrafts, parseNewBound, type SavedDrafts, type SavedMessage } from "../../src/drafts/store.ts";
import { tempDir } from "../protocol/fixtures.ts";

const CHILD = fileURLToPath(new URL("./child.ts", import.meta.url));
const KEY = JSON.stringify(["box-2", "sess-1"]);
const NONE: SavedDrafts = { box: null, messages: [] };
const boxed = (text: string): SavedDrafts => ({ box: { text, to: null, bound: { to: null, as: "new /work/shop" } }, messages: [] });
const message = (over: Partial<SavedMessage> = {}): SavedMessage =>
  ({ kind: "message", machine: "box-2", sessionId: "sess-1", name: "shop", text: "hello", bound: { to: KEY, as: "message" }, state: "returned", ...over });

const open = (agentDir: string) => {
  const problems: DraftsProblem[] = [];
  return { ...openDrafts(agentDir, (p) => problems.push(p)), problems };
};
const files = (agentDir: string) => readdirSync(draftsDir(agentDir)).sort();
const kinds = (problems: DraftsProblem[]) => problems.map((p) => p.kind);
/** Through a file: a long draft doesn't fit in an argument. */
function argv(agentDir: string, action: string, data?: SavedDrafts): string[] {
  if (!data) return [CHILD, agentDir, action];
  const path = join(tempDir(), "drafts.json");
  writeFileSync(path, JSON.stringify(data));
  return [CHILD, agentDir, action, path];
}
const run = (agentDir: string, action: string, data?: SavedDrafts) => spawnSync(process.execPath, argv(agentDir, action, data), { encoding: "utf8" });
/** The file a process that has since ended left behind; written apart, so it adopted none of the earlier ones. */
function leftBehind(agentDir: string, data: SavedDrafts): string {
  const apart = tempDir();
  assert.equal(run(apart, "write", data).status, 0);
  const [made, ...more] = files(apart);
  assert.ok(made && !more.length, "one file per process");
  for (const dir of [join(agentDir, "desktop"), draftsDir(agentDir)]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  renameSync(join(draftsDir(apart), made), join(draftsDir(agentDir), made));
  return join(draftsDir(agentDir), made);
}
function safeList(agentDir: string): string[] { try { return files(agentDir); } catch { return []; } }

async function started(t: TestContext, agentDir: string, action: string, data?: SavedDrafts) {
  const child = spawn(process.execPath, argv(agentDir, action, data), { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => { child.kill("SIGKILL"); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value!) as unknown;
  assert.equal(await next(), "ready");
  return { child, next, go: () => child.stdin.write("\n") };
}

describe("one private file per process", () => {
  it("writes a 0600 file in a 0700 folder, whole", () => {
    const agentDir = tempDir();
    const store = open(agentDir);
    store.set(boxed("first"));
    assert.equal(store.flush(), true);
    const [name, ...more] = files(agentDir);
    assert.ok(name?.startsWith(`${process.pid}.`) && name.endsWith(".json") && !more.length, `${name}`);
    assert.equal(lstatSync(draftsDir(agentDir)).mode & 0o777, 0o700);
    assert.equal(lstatSync(join(draftsDir(agentDir), name!)).mode & 0o777, 0o600);
    const before = lstatSync(join(draftsDir(agentDir), name!)).ino;
    store.set(boxed("second"));
    store.flush();
    assert.deepEqual(files(agentDir), [name]);
    assert.notEqual(lstatSync(join(draftsDir(agentDir), name!)).ino, before, "replaced by rename, not rewritten");
  });

  const spoil: Record<string, (path: string) => void> = {
    "a symlink": (path) => { renameSync(path, `${path}.real`); symlinkSync(`${path}.real`, path); },
    "a hard link": (path) => linkSync(path, `${path}.other`),
    "a shared mode": (path) => chmodSync(path, 0o644),
  };
  for (const [what, make] of Object.entries(spoil)) {
    it(`refuses to read ${what}, and leaves it`, () => {
      const agentDir = tempDir();
      const path = leftBehind(agentDir, boxed("secret"));
      make(path);
      const before = files(agentDir);
      const store = open(agentDir);
      assert.deepEqual(store.restored, NONE);
      assert.deepEqual(kinds(store.problems), ["unsafe"]);
      assert.deepEqual(files(agentDir), before);
    });

    it(`refuses to write or remove over ${what}`, () => {
      const agentDir = tempDir();
      const store = open(agentDir);
      store.set(boxed("first"));
      store.flush();
      const path = join(draftsDir(agentDir), files(agentDir)[0]!);
      make(path);
      const before = readFileSync(path, "utf8");
      store.set(boxed("second"));
      assert.equal(store.flush(), false);
      store.set(NONE);
      assert.equal(store.flush(), false);
      assert.equal(readFileSync(path, "utf8"), before);
      assert.deepEqual(kinds(store.problems), ["unsafe", "unsafe"]);
    });
  }

  const folders: Record<string, (dir: string) => void> = {
    "a shared folder": (dir) => chmodSync(dir, 0o755),
    "a linked folder": (dir) => { renameSync(dir, `${dir}.real`); symlinkSync(`${dir}.real`, dir); },
  };
  for (const [what, make] of Object.entries(folders)) {
    it(`refuses ${what}`, () => {
      const agentDir = tempDir();
      leftBehind(agentDir, boxed("secret"));
      make(draftsDir(agentDir));
      const before = files(agentDir);
      const store = open(agentDir);
      store.set(boxed("mine"));
      assert.equal(store.flush(), false);
      assert.deepEqual(store.restored, NONE);
      assert.deepEqual(kinds(store.problems), ["unsafe", "unsafe"]);
      assert.deepEqual(files(agentDir), before);
    });
  }

  it("refuses another user's folder and files", (t) => {
    const agentDir = tempDir();
    leftBehind(agentDir, boxed("theirs"));
    const uid = process.getuid!();
    t.mock.method(process as unknown as { getuid(): number }, "getuid", () => uid + 1);
    const store = open(agentDir);
    store.set(boxed("mine"));
    assert.equal(store.flush(), false);
    assert.deepEqual(store.restored, NONE);
    assert.deepEqual(kinds(store.problems), ["unsafe", "unsafe"]);
    assert.equal(files(agentDir).length, 1);
  });
});

describe("what is kept", () => {
  const kept: SavedDrafts = {
    box: { text: "line one\nline two", to: { key: KEY, name: "shop", agent: { id: "a1", name: "scout", real: "gentle-explorer" } }, bound: { to: KEY, as: "agent" } },
    messages: [
      message({ state: "returned", reason: "The session has ended" }),
      message({ kind: "new", sessionId: "", machine: "box-1", name: "a new session in shop", bound: { to: null, as: "new /work/shop" }, state: "starting", pane: "w1:p2", tab: "w1:t2" }),
      message({ kind: "answer", text: "blue", bound: { to: KEY, as: 'answer {"question":"Which extras?"}#1' }, state: "maybe" }),
    ],
  };

  it("comes back as it was in the next process", () => {
    const agentDir = tempDir();
    leftBehind(agentDir, kept);
    const store = open(agentDir);
    assert.deepEqual(store.restored, kept);
    assert.deepEqual(store.problems, []);
  });

  it("stores a message in flight as one that may have arrived", () => {
    const agentDir = tempDir();
    leftBehind(agentDir, { box: null, messages: [message({ state: "sending" })] });
    assert.doesNotMatch(readFileSync(join(draftsDir(agentDir), files(agentDir)[0]!), "utf8"), /sending/);
    assert.deepEqual(open(agentDir).restored, { box: null, messages: [message({ state: "maybe" })] });
  });

  it("returns data only, and leaves the adopted text on disk until it is saved again", () => {
    const agentDir = tempDir();
    leftBehind(agentDir, kept);
    const store = open(agentDir);
    assert.deepEqual(JSON.parse(JSON.stringify(store.restored)), store.restored);
    assert.equal(store.flush(), true);
    const [held, ...more] = files(agentDir);
    assert.ok(held && !more.length);
    assert.match(readFileSync(join(draftsDir(agentDir), held!), "utf8"), /line one/);
    store.set(store.restored);
    store.flush();
    assert.equal(files(agentDir).length, 1);
    assert.notEqual(files(agentDir)[0], held);
  });
});

describe("when it writes", () => {
  it("writes 500 ms after the last change", (t) => {
    const agentDir = tempDir();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const store = open(agentDir);
    store.set(boxed("a"));
    t.mock.timers.tick(499);
    store.set(boxed("ab"));
    t.mock.timers.tick(499);
    store.set(boxed("ab"));
    assert.deepEqual(safeList(agentDir), []);
    t.mock.timers.tick(1);
    assert.match(readFileSync(join(draftsDir(agentDir), files(agentDir)[0]!), "utf8"), /"ab"/);
  });

  it("writes at once on flush, and never while nothing changed", (t) => {
    const agentDir = tempDir();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const store = open(agentDir);
    store.set(NONE);
    store.flush();
    assert.deepEqual(safeList(agentDir), []);
    store.set(boxed("a"));
    store.flush();
    const path = join(draftsDir(agentDir), files(agentDir)[0]!);
    const inode = lstatSync(path).ino;
    store.set(boxed("a"));
    t.mock.timers.tick(1000);
    store.flush();
    store.set(boxed("b"));
    store.set(boxed("a"));
    t.mock.timers.tick(1000);
    assert.equal(lstatSync(path).ino, inode);
  });

  it("removes the file when nothing is left", (t) => {
    const agentDir = tempDir();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const store = open(agentDir);
    store.set(boxed("a"));
    store.flush();
    store.set({ box: { text: "", to: null, bound: null }, messages: [] });
    t.mock.timers.tick(500);
    assert.deepEqual(files(agentDir), []);
  });

  it("reports a write that fails instead of throwing from the timer", (t) => {
    const agentDir = tempDir();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const store = open(agentDir);
    store.set(boxed("a"));
    store.flush();
    chmodSync(draftsDir(agentDir), 0o500);
    t.after(() => chmodSync(draftsDir(agentDir), 0o700));
    store.set(boxed("b"));
    t.mock.timers.tick(500);
    assert.deepEqual(kinds(store.problems), ["write-failed"]);
  });

  it("over the size cap keeps the previous file and says so, cutting nothing", () => {
    const agentDir = tempDir();
    const store = open(agentDir);
    store.set(boxed("fits"));
    store.flush();
    const path = join(draftsDir(agentDir), files(agentDir)[0]!);
    const before = readFileSync(path, "utf8");
    store.set(boxed("x".repeat(DRAFTS_LIMITS.bytes)));
    assert.equal(store.flush(), false);
    assert.equal(readFileSync(path, "utf8"), before);
    assert.deepEqual(kinds(store.problems), ["too-large"]);
    store.set(boxed("fits again"));
    assert.equal(store.flush(), true);
    assert.match(readFileSync(path, "utf8"), /fits again/);
  });
});

describe("adoption", () => {
  it("gives each file to exactly one of the processes started together", async (t) => {
    const agentDir = tempDir();
    const texts = Array.from({ length: 12 }, (_, i) => `text ${i}`);
    for (const text of texts) leftBehind(agentDir, { box: null, messages: [message({ text })] });
    const both = await Promise.all([started(t, agentDir, "adopt"), started(t, agentDir, "adopt"), started(t, agentDir, "adopt")]);
    for (const one of both) one.go();
    const got = await Promise.all(both.map(async (one) => (await one.next()) as SavedDrafts));
    assert.deepEqual(got.flatMap((d) => d.messages.map((m) => m.text)).sort(), [...texts].sort());
    for (const one of both) one.go();
  });

  it("never touches a live process's file", async (t) => {
    const agentDir = tempDir();
    await started(t, agentDir, "live", boxed("still writing"));
    const before = files(agentDir);
    const store = open(agentDir);
    assert.deepEqual(store.restored, NONE);
    assert.deepEqual(files(agentDir), before);
    assert.deepEqual(store.problems, []);
  });

  it("keeps the previous file of a process killed between write and rename", () => {
    const agentDir = tempDir();
    assert.equal(run(agentDir, "die-mid-write", boxed("landed")).signal, "SIGKILL");
    assert.equal(files(agentDir).filter((name) => name.endsWith(".tmp")).length, 1);
    const store = open(agentDir);
    assert.deepEqual(store.restored, boxed("landed"));
    assert.deepEqual(store.problems, []);
  });

  it("passes on what a process killed right after claiming had taken", () => {
    const agentDir = tempDir();
    leftBehind(agentDir, boxed("twice orphaned"));
    assert.equal(run(agentDir, "die-after-claim").signal, "SIGKILL");
    assert.deepEqual(open(agentDir).restored, boxed("twice orphaned"));
  });

  it("adopts an ended process that had this same pid", () => {
    const agentDir = tempDir();
    const path = leftBehind(agentDir, boxed("reused pid"));
    renameSync(path, join(draftsDir(agentDir), `${process.pid}.00000000-0000-4000-8000-000000000000.json`));
    assert.deepEqual(open(agentDir).restored, boxed("reused pid"));
  });

  it("does not adopt its own file when opened again in the same process, and can still remove it", () => {
    const agentDir = tempDir();
    const first = open(agentDir);
    first.set(boxed("mine"));
    first.flush();
    const second = open(agentDir);
    assert.deepEqual(second.restored, NONE);
    second.set(NONE);
    second.flush();
    assert.deepEqual(files(agentDir), []);
  });

  it("puts the newest box in the box and every other one among the returned messages", () => {
    const agentDir = tempDir();
    const older = leftBehind(agentDir, { box: { text: "older", to: { key: KEY, name: "shop" }, bound: { to: KEY, as: "answer q#0" } }, messages: [] });
    utimesSync(older, new Date(0), new Date(0));
    const oldest = leftBehind(agentDir, boxed("oldest"));
    utimesSync(oldest, new Date(0), new Date(-1000));
    leftBehind(agentDir, boxed("newest"));
    assert.deepEqual(open(agentDir).restored, {
      box: boxed("newest").box,
      messages: [
        message({ kind: "answer", text: "older", bound: { to: KEY, as: "answer q#0" } }),
        message({ kind: "new", machine: hostname(), sessionId: "", name: "a new session in shop", text: "oldest", bound: { to: null, as: "new /work/shop" } }),
      ],
    });
  });

  it("leaves for later what would not fit in one file", () => {
    const agentDir = tempDir();
    const half = "x".repeat(DRAFTS_LIMITS.bytes * 0.6);
    const older = leftBehind(agentDir, boxed(half));
    utimesSync(older, new Date(0), new Date(0));
    leftBehind(agentDir, boxed(half));
    const store = open(agentDir);
    assert.equal(store.restored.messages.length, 0);
    assert.equal(store.restored.box?.text, half);
    assert.deepEqual(store.problems, [{ kind: "too-large", path: older }]);
    assert.equal(files(agentDir).length, 2);
  });

  it("preserves remote machine and folder when merging a second box draft", () => {
    const agentDir = tempDir();
    const older = leftBehind(agentDir, {
      box: { text: "for laptop", to: null, bound: { to: null, as: "new-on laptop\0/remote/app" } },
      messages: [],
    });
    utimesSync(older, new Date(0), new Date(-5000));
    leftBehind(agentDir, {
      box: { text: "newer draft", to: null, bound: { to: null, as: "new /local/one" } },
      messages: [],
    });
    const store = open(agentDir);
    assert.equal(store.restored.messages.length, 1);
    const msg = store.restored.messages[0]!;
    assert.equal(msg.machine, "laptop");
    assert.equal(msg.state, "returned");
    assert.match(msg.name, /laptop/);
    assert.match(msg.name, /app/);
  });
});

describe("a file it can't use", () => {
  const bad: [string, string, DraftsProblem["kind"]][] = [
    ["cut short", '{"schema":"pi-command-center.drafts/v1","box":', "damaged"],
    ["of another kind", '{"schema":"something-else","box":null,"messages":[]}', "damaged"],
    ["with a message it can't read", '{"schema":"pi-command-center.drafts/v1","box":null,"messages":[{"text":"x"}]}', "damaged"],
    ["from a newer version", '{"schema":"pi-command-center.drafts/v2","box":null,"messages":[]}', "newer"],
    ["too big", " ".repeat(DRAFTS_LIMITS.bytes + 1), "too-large"],
  ];
  for (const [what, body, kind] of bad) {
    it(`leaves aside one ${what}, reports it and still starts`, () => {
      const agentDir = tempDir();
      const path = leftBehind(agentDir, boxed("to spoil"));
      writeFileSync(path, body);
      leftBehind(agentDir, boxed("good"));
      const store = open(agentDir);
      assert.deepEqual(store.restored, boxed("good"));
      assert.deepEqual(store.problems, [{ kind, path }]);
      store.set(NONE);
      store.flush();
      assert.equal(readFileSync(path, "utf8"), body);
    });
  }

  it("reads past fields it doesn't know", () => {
    const agentDir = tempDir();
    const path = leftBehind(agentDir, { box: null, messages: [message()] });
    const written = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, JSON.stringify({ ...written, later: 1, messages: [{ ...written.messages[0], colour: "red" }] }));
    assert.deepEqual(open(agentDir).restored, { box: null, messages: [message()] });
  });

  it("starts when the folder's place is taken by a file", () => {
    const agentDir = tempDir();
    mkdirSync(join(agentDir, "desktop"), { mode: 0o700 });
    writeFileSync(draftsDir(agentDir), "", { mode: 0o600 });
    const store = open(agentDir);
    assert.deepEqual(store.restored, NONE);
    store.set(boxed("a"));
    assert.equal(store.flush(), false);
    assert.deepEqual(kinds(store.problems), ["unsafe", "unsafe"]);
  });

  it("never restores bound: null as unbound for answer, maybe, or returned messages", () => {
    const agentDir = tempDir();
    const cases = [
      message({ kind: "answer", state: "returned", bound: null }),
      message({ kind: "message", state: "maybe", bound: null }),
      message({ kind: "message", state: "returned", bound: null }),
    ];
    leftBehind(agentDir, { box: null, messages: cases });
    const restored = open(agentDir).restored.messages;
    assert.equal(restored.length, 3);
    assert.deepEqual(restored[0]!.bound, { to: JSON.stringify([cases[0]!.machine, cases[0]!.sessionId]), as: "answer ?", held: true });
    assert.deepEqual(restored[1]!.bound, { to: JSON.stringify([cases[1]!.machine, cases[1]!.sessionId]), as: "message", held: true });
    assert.deepEqual(restored[2]!.bound, { to: JSON.stringify([cases[2]!.machine, cases[2]!.sessionId]), as: "message", held: true });
  });

  it("rejects malformed bound.to as damaged", () => {
    const agentDir = tempDir();
    const path = leftBehind(agentDir, boxed("good"));
    writeFileSync(path, JSON.stringify({
      schema: "pi-command-center.drafts/v1",
      box: { text: "hello", to: null, bound: { to: "not-json", as: "message" } },
      messages: [],
    }));
    const store = open(agentDir);
    assert.deepEqual(store.restored, NONE);
    assert.deepEqual(store.problems, [{ kind: "damaged", path }]);
  });
});

describe("attached files", () => {
  it("are kept with their message, also when it has no text", () => {
    const agentDir = tempDir();
    const file = { path: "/work/shop/notes.txt", canonical: "/work/shop/notes.txt", name: "notes.txt", bytes: 12, modified: 1 };
    leftBehind(agentDir, { box: { text: "", to: null, bound: null, files: [file] }, messages: [message({ text: "", files: [file] })] });
    const { restored } = open(agentDir);
    assert.deepEqual(restored.box?.files, [file]);
    assert.deepEqual(restored.messages.map((m) => m.files), [[file]]);
  });
});

describe("parseNewBound", () => {
  it("returns null for empty remote machine name", () => {
    assert.equal(parseNewBound("new-on \0/folder"), null);
  });
});
