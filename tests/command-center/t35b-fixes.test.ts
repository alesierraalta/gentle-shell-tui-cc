// Regression tests for view-level T35b verification findings (putBack bound: null, malformed bound.to).
import assert from "node:assert/strict";
import { test } from "node:test";
import { newDrafts } from "../../src/command-center/view.ts";
import { sessionKey } from "../../src/protocol/sessions.ts";
import { KEY, open, question, session } from "./harness.ts";

test("restored draft with bound: null never silently binds to an open question or sends on Enter", () => {
  const drafts = newDrafts();
  const s = session("alpha", { state: "blocked", question: question() });
  drafts.composers.set("r1", {
    kind: "message",
    sessionId: "alpha",
    name: "alpha",
    input: { getValue: () => "yes do it" },
    sending: false,
    maybe: true,
    returned: true,
    bound: null,
  });
  const ui = open([s], { cols: 140, rows: 45, drafts });
  ui.screen();
  ui.hit("\x1bi");
  assert.ok(ui.center !== undefined);
  assert.ok(drafts.bound?.held === true, `expected held bound, got ${JSON.stringify(drafts.bound)}`);
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length, 0);
});

test("malformed bound.to does not throw SyntaxError when rendering rebind message", () => {
  const drafts = newDrafts();
  const s = session("alpha", { state: "idle" });
  drafts.field.setText("hello");
  drafts.to = { key: sessionKey(s), name: "alpha" };
  drafts.bound = { to: "not-valid-json", as: "message" };
  const ui = open([s], { cols: 140, rows: 45, drafts });
  ui.screen();
  assert.doesNotThrow(() => ui.hit(KEY.enter));
  assert.match(ui.screen(), /This was written for “not-valid-json”/);
});
