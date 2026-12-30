import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { partyName } from "../../src/command-center/fleet.ts";
import { createFirstPromptTitles } from "../../src/command-center/titles.ts";
import { session } from "./harness.ts";

const line = (role: string, content: unknown) => `${JSON.stringify({ type: "message", message: { role, content } })}\n`;

test("a session without a name is titled by its first prompt's first line, else by its folder as before", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cc-titles-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = (id: string) => join(dir, `${id}.jsonl`);
  const titled = createFirstPromptTitles((id) => file(id));
  writeFileSync(file("a"), "", { mode: 0o600 });
  const [before] = titled([session("a", { name: null })]);
  assert.equal(before!.name, null);
  writeFileSync(file("a"), `{"type":"session"}\n${line("assistant", [{ type: "text", text: "hi" }])}${line("user", [{ type: "text", text: `\n  add a \x1b[31mdiscount\x1b[0m\nand more ${"x".repeat(300)}` }])}${line("user", "later")}`);
  writeFileSync(file("b"), line("user", '<skill name="x">body</skill>'), { mode: 0o600 });
  writeFileSync(file("c"), line("user", "x".repeat(300)), { mode: 0o600 });
  const [a, b, c, named, gone] = titled([session("a", { name: null }), session("b", { name: null }), session("c", { name: null }), session("d", { name: "kept" }), session("e", { name: null })]);
  assert.equal(a!.name, "add a discount …");
  assert.equal(b!.name, null);
  assert.equal(c!.name, `${"x".repeat(48)}…`);
  assert.equal(named!.name, "kept");
  assert.equal(gone!.name, null);
});

test("the first prompt is found behind a long system message, and a file is given up on at 1 MiB", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cc-titles-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = (id: string) => join(dir, `${id}.jsonl`);
  const titled = createFirstPromptTitles((id) => file(id));
  const names = () => titled([session("a", { name: null }), session("b", { name: null }), session("c", { name: null })]).map((s) => s.name);
  writeFileSync(file("a"), line("system", "s".repeat(100 * 1024)) + line("user", "añade el descuento"), { mode: 0o600 });
  writeFileSync(file("b"), line("system", "s".repeat(1100 * 1024)) + line("user", "too late"), { mode: 0o600 });
  writeFileSync(file("c"), line("system", "s".repeat(100 * 1024)), { mode: 0o600 });
  assert.deepEqual(names(), ["añade el descuento", null, null]);
  // Given up on for good; one that had no prompt yet is read on.
  writeFileSync(file("b"), line("user", "rewritten"));
  appendFileSync(file("c"), line("user", "raise the tax"));
  assert.deepEqual(names(), ["añade el descuento", null, "raise the tax"]);
});

test("a first prompt with no text is passed over for the next one", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cc-titles-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "a.jsonl");
  writeFileSync(file, line("user", [{ type: "image", data: "" }]) + line("user", "  \n ") + line("user", "raise the tax"), { mode: 0o600 });
  assert.equal(createFirstPromptTitles(() => file)([session("a", { name: null })])[0]!.name, "raise the tax");
});

test("a Gentle Shell wake is nobody's prompt: it titles neither a session nor its message rows", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cc-titles-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const wake = "[System-generated Gentle Agents notification, not written by the user] Subagent output was delivered to this session above. Review it and continue. [gentle-agents wake: 44edcc0e-0c33-4c24-92ee-0bd7363ce726]";
  writeFileSync(join(dir, "a.jsonl"), line("user", wake) + line("user", [{ type: "text", text: "raise the tax" }]), { mode: 0o600 });
  writeFileSync(join(dir, "b.jsonl"), line("user", wake), { mode: 0o600 });
  const sessions = createFirstPromptTitles((id) => join(dir, `${id}.jsonl`))([session("a", { name: null }), session("b", { name: null })]);
  assert.deepEqual(sessions.map((s) => s.name), ["raise the tax", null]);
  assert.deepEqual(sessions.map((s) => partyName({ sessionId: s.id, label: wake, machine: s.machine ?? undefined }, sessions, "unknown")), ["raise the tax", "b-repo"]);
});
