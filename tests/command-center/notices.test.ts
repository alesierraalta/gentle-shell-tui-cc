// The panel's "Notices" section and the card's line of them, in GPUI's words (T37 B and C).
import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { cardNotice, NOTICE_PRESS, noticeRows, seenNotice } from "../../src/command-center/notices.ts";
import { Traffic } from "../../src/command-center/notes.ts";
import { sessionKey } from "../../src/protocol/sessions.ts";
import type { NoticeRecipient, NoticeView, SessionView } from "../../src/protocol/types.ts";
import { session } from "./harness.ts";

const paint = { fg: (_: string, text: string) => text, bold: (text: string) => text };
const to = (address: string, over: Partial<NoticeRecipient> = {}): NoticeRecipient => ({ address, label: null, text: "Main is green", state: "sent", ...over });
const answered = (address: string, answer = "On it", over: Partial<NoticeRecipient> = {}) => to(address, { state: "answered", answer, answers: [1], ...over });
const told = (...recipients: NoticeRecipient[]): NoticeView => ({ calls: recipients.map((_, i) => `c${i}`), recipients });
const owner = (notice?: NoticeView) => session("one", notice ? { told: notice } : {});

const draw = (s: SessionView, others: SessionView[] = [], all: string[] = [], width = 60) => noticeRows(s, [s, ...others], { paint: paint as never, width, all: new Set(all) });
const words = (rows: ReturnType<typeof draw>) => rows.map((r) => r.line.replace(/\s+/g, " ").trim()).filter(Boolean);
const panel = (...args: Parameters<typeof draw>) => words(draw(...args));
const has = (lines: string[], end: string) => lines.some((line) => line.endsWith(end));

test("a session with no notice has no section", () => {
  assert.deepEqual(draw(owner()), []);
});

test("the section says whom it told, out of how many, and how many answered", () => {
  const two = session("two"), three = session("three");
  assert.deepEqual(panel(owner(told(answered("two"), to("s9234567890", { state: "failed" }))), [two, three]).slice(0, 2), ["NOTICES", "Told 1 of 3 sessions · 1 answered"]);
  assert.equal(panel(owner(told(to("two"))), [two, three])[1], "Told 1 session", "to one alone it does not say who got nothing");
  assert.ok(!panel(owner(told(to("two"))), [two, three]).some((line) => line.startsWith("Not told")));
  assert.equal(panel(owner(told(to("two", { state: "failed" }))), [two])[1], "1 failed");
  assert.equal(panel(owner(told(to("two", { state: "failed" }), to("three", { state: "failed" }))), [two, three])[1], "2 failed");
});

test("one text is said once; differing ones each under their row", () => {
  const others = [session("two"), session("three")];
  assert.deepEqual(panel(owner(told(to("two"), to("three"))), others), ["NOTICES", "Told 2 of 2 sessions", "Main is green", "two Sent, no answer", "three Sent, no answer"]);
  assert.deepEqual(panel(owner(told(to("two", { text: "Take the parser" }), answered("three", "On it", { text: "Take the map" }))), others),
    ["NOTICES", "Told 2 of 2 sessions · 1 answered", "two Sent, no answer", "Take the parser", "three Answered", "Take the map", "On it"]);
  assert.equal(panel(owner(told(to("two", { state: "failed" }))), others).at(-1), "two Couldn't be sent");
});

test("a long message or answer shows four lines and Show it whole, each on its own", () => {
  const long = Array.from({ length: 9 }, (_, i) => `- line ${i}`).join("\n");
  const s = owner(told(answered("two", long.replaceAll("line", "back"), { text: long })));
  const others = [session("two")];
  const shut = draw(s, others);
  assert.equal(shut.filter((r) => /line \d/.test(r.line)).length, 4, "four lines of the message");
  const buttons = shut.filter((r) => r.line.trim() === "Show it whole");
  assert.deepEqual(buttons.map((r) => r.press), ["notice:c0:all", "notice:c0:answer:two"]);
  const open = panel(s, others, ["notice:c0:all"]);
  assert.ok(has(open, "line 8") && open.includes("Show less") && !has(open, "back 8"));
  assert.ok(has(panel(s, others, ["notice:c0:answer:two"]), "back 8"));
  assert.ok(!panel(owner(told(to("two", { text: "a\nb" }))), others).includes("Show it whole"));
});

test("another notice comes folded, the same one stays open as it grows", () => {
  const long = Array.from({ length: 9 }, (_, i) => `- line ${i}`).join("\n");
  const others = [session("two"), session("three")];
  const grown = owner(told(to("two", { text: long }), to("three", { text: long })));
  assert.ok(has(panel(grown, others, ["notice:c0:all"]), "line 8"));
  const next = owner({ calls: ["d0"], recipients: [to("two", { text: long })] });
  assert.ok(!has(panel(next, others, ["notice:c0:all"]), "line 8"));
});

test("a row is the session it reached, by machine and id, and pressing it chooses that one", () => {
  const two = session("two", { name: "Two" });
  const twin = session("two", { machine: "box", name: "Elsewhere" });
  const rows = draw(owner(told(to("two", { label: "Old name" }), to("s9234567890"), to("gone", { label: "Closed one" }))), [twin, two]);
  const row = (start: string) => rows.find((r) => r.line.startsWith(start))!;
  assert.equal(row("Two ").press, `${NOTICE_PRESS}${sessionKey(two)}`);
  assert.equal(row("Another session · s9234567 ").press, undefined);
  assert.equal(row("Closed one ").press, undefined);
});

test("a session of another machine is known by what that machine calls it", () => {
  const away = to("box.app/x", { host: "box.app", label: "box.app / Backend" });
  const far = session("far", { machine: "box", activation: "x" });
  const rows = draw(owner(told(away)), [far]);
  assert.equal(rows.find((r) => r.line.startsWith("far "))!.press, `${NOTICE_PRESS}${sessionKey(far)}`);
  assert.ok(panel(owner(told(away))).at(-1)!.startsWith("Backend · box.app "));
  assert.ok(panel(owner(told(to("box.app/x", { host: "box.app" })))).at(-1)!.startsWith("An agent on box.app "));
  assert.ok(panel(owner(told(to("box.app/x", { host: "box.app", label: "box.app / x" })))).at(-1)!.startsWith("An agent on box.app "));
});

test("Not told names the open sessions that got nothing: not itself, a lost one, nor one that may have got it", () => {
  const lost = session("lost", { unreachable: true });
  const far = session("far", { machine: "box" });
  const others = [session("two"), session("three"), lost, far];
  const rows = draw(owner(told(to("two"), to("nobody", { state: "failed" }))), others);
  const at = words(rows).indexOf("Not told · 2 open sessions");
  assert.deepEqual(words(rows).slice(at + 1), ["three", "far"]);
  assert.equal(rows.at(-1)!.press, `${NOTICE_PRESS}${sessionKey(far)}`);
  assert.equal(panel(owner(told(to("two"), to("three"))), [session("two"), session("three"), session("four")]).at(-2), "Not told · 1 open session");
  // Who on the other machine got it is not known yet, so nobody there is said to have got nothing.
  const unsure = panel(owner(told(to("two"), to("box.app/x", { host: "box.app" }))), others);
  assert.deepEqual(unsure.slice(unsure.indexOf("Not told · 1 open session") + 1), ["three"]);
});

test("many left out are five and a count, which opens", () => {
  const others = [session("two"), session("three"), ...Array.from({ length: 7 }, (_, i) => session(`far${i}`))];
  const s = owner(told(to("two"), to("three")));
  const shut = draw(s, others);
  assert.equal(words(shut)[1], "Told 2 of 9 sessions");
  const after = (rows: typeof shut) => words(rows).slice(words(rows).indexOf("Not told · 7 open sessions") + 1);
  assert.deepEqual(after(shut), ["far0", "far1", "far2", "far3", "far4", "2 more"]);
  assert.equal(shut.at(-1)!.press, "notice:c0:missed");
  assert.deepEqual(after(draw(s, others, ["notice:c0:missed"])).slice(-3), ["far5", "far6", "Show fewer"]);
});

test("no line is wider than the panel, and names and words are clean", () => {
  const hostile = to("x", { label: "evil\nname " + "y".repeat(80), text: "w".repeat(200) });
  for (const width of [24, 60]) for (const row of draw(owner(told(hostile, answered("two"))), [session("two", { name: "n".repeat(90) })], [], width)) {
    assert.ok(visibleWidth(row.line) <= width, row.line);
    assert.ok(!row.line.includes("\n"));
  }
});

test("the card says it from two recipients: told, failed, then answered", () => {
  const five = ["a", "b", "c", "d", "e"].map((id) => answered(id));
  assert.equal(cardNotice(owner(told(...five.slice(0, 2), answered("c"), to("d"), to("e"), to("f", { state: "failed" })))), "Told 5 · 1 failed · 3 answered");
  assert.equal(cardNotice(owner(told(to("a"), to("b")))), "Told 2");
  assert.equal(cardNotice(owner(told(to("a", { state: "failed" }), to("b", { state: "failed" })))), "2 failed");
  assert.equal(cardNotice(owner(told(to("a"), answered("b")))), "Told 2 · 1 answered");
  assert.equal(cardNotice(owner(told(to("a")))), null);
  assert.equal(cardNotice(owner()), null);
});

test("the card's line is gone once seen, and an answer, a failure or another notice brings it back", () => {
  const first = told(to("a"), to("b"));
  const seen = seenNotice(first);
  const after = (notice: NoticeView) => cardNotice(owner(notice), seen);
  assert.equal(after(first), null);
  assert.equal(after({ calls: ["c0", "c1", "c2"], recipients: [to("a"), to("b"), to("c")] }), null, "growing alone is not news");
  assert.equal(after({ ...first, recipients: [to("a"), answered("b", "On it", { answers: [2] })] }), "Told 2 · 1 answered");
  assert.equal(after({ ...first, recipients: [to("a"), to("b", { state: "failed" })] }), "Told 1 · 1 failed");
  assert.equal(after({ calls: ["d0", "d1"], recipients: first.recipients }), "Told 2", "another notice");
  const done = { ...first, recipients: [to("a"), answered("b", "On it", { answers: [2] })] };
  assert.equal(cardNotice(owner(done), seenNotice(done)), null);
  const again = { ...first, recipients: [to("a"), answered("b", "On it\n\nDone", { answers: [2, 2] })] };
  assert.equal(cardNotice(owner(again), seenNotice(done)), "Told 2 · 1 answered");
});

test("Traffic.leads does not match /undefined when writes.activation is absent", () => {
  const writer = session("writer");
  const receiver = session("receiver", { told: told(answered("host/undefined")) });
  const from = { session: sessionKey(writer) };
  const to = { session: sessionKey(receiver) };
  const traffic = new Traffic({ seen: new Map() });
  traffic.place(true, 0);
  traffic.tell({ from, to, who: "writer", names: ["writer", "receiver"], text: "reply", kind: "message" }, 0);
  const id = traffic.listed(2000)[0]?.id;
  assert.ok(id !== undefined);
  assert.deepEqual(traffic.leads(id, [writer, receiver]), [from, to]);
});
