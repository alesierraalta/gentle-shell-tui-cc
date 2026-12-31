import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { destinationOf, formatDestination, sameDestination } from "../../src/command-center/launches.ts";
import { newDrafts, type Composer } from "../../src/command-center/view.ts";
import { open } from "./harness.ts";

const cleanDir = (prefix: string) => mkdtempSync(join(process.env.TMPDIR || tmpdir(), prefix));

test("sameDestination treats a symlink and its target on this machine as the same place", () => {
  const root = cleanDir("n1c-sym-");
  try {
    const real = join(root, "real-app");
    const link = join(root, "link-app");
    mkdirSync(real, { recursive: true });
    symlinkSync(real, link);
    assert.equal(
      sameDestination({ machine: null, folder: real }, { machine: null, folder: link }),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("formatDestination strips escape sequences from folder names and renders root as /", () => {
  assert.equal(
    formatDestination({ machine: null, folder: "/work/app\u001b[31mred" }),
    "in appred",
  );
  assert.equal(
    formatDestination({ machine: null, folder: "/" }),
    "in /",
  );
});

test("destinationOf prefers composer.machine over local new bound", () => {
  const composer: Composer = {
    kind: "new",
    sessionId: "",
    machine: "laptop",
    name: "a new session on laptop in app",
    bound: { to: null, as: "new /remote/app" },
    input: { getValue: () => "hi" },
    sending: false,
  };
  assert.deepEqual(destinationOf(composer), { machine: "laptop", folder: "/remote/app" });
});

test("putBack keeps displaced draft's remote machine and folder when its bound is null", () => {
  const drafts = newDrafts();
  drafts.to = null;
  drafts.bound = null;
  drafts.destination = { machine: "laptop", folder: "/remote/app" };
  drafts.field.setText("displaced remote draft");
  drafts.composers.set("other", {
    kind: "new",
    sessionId: "",
    name: "a new session in local",
    bound: { to: null, as: "new /local/other" },
    input: { getValue: () => "put me back" },
    sending: false,
    returned: true,
  });

  const ui = open([], { drafts, cwd: "/local/other", cols: 100, rows: 30 });
  ui.screen();
  ui.hit("\x1bi");

  const displaced = [...drafts.composers.values()].find((c) => c.input.getValue() === "displaced remote draft");
  assert.ok(displaced, "Expected displaced draft to be kept in composers");
  assert.equal(displaced.machine, "laptop");
  assert.match(displaced.name, /on laptop in app/);
});
