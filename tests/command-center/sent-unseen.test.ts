// Findings of the independent verification of a3fef7f: nothing is sent that was not on screen.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asking, KEY, open, session, busy } from "./harness.ts";

const words = (count: number, stem = "word") => Array.from({ length: count }, (_, i) => `${stem}${i % 10}`).join(" ");
const labelled = (end: string, length: number) => `STARTLABEL ${words(100).slice(0, length - end.length - 12)} ${end}`;

test("CC-9 a long chosen option shows its full text without eliding the middle", () => {
  const ask = `${words(60)}?`;
  const one = open([asking("s", { header: "Deploy", question: ask, custom: false, options: [{ label: labelled("ENDLABEL", 499), description: null }] })]);
  one.press("\t", KEY.enter, "1");
  const screen = one.screen();
  assert.match(screen, /STARTLABEL/);
  assert.doesNotMatch(screen, /…/);
});

test("CC-10 a click near where the previous one landed never sends", async () => {
  const closing = () => open([busy("api")], { cols: 150 });
  for (const dx of [-1, 1, 3]) {
    const h = closing();
    h.press("\t", KEY.enter);
    const { x, y } = h.at("Close session");
    h.clickAt(x + 1, y);
    await h.tick();
    const yes = h.at("y Close session");
    // The yes, right after a click on nothing beside it.
    h.clickAt(yes.x + 1, yes.y - 1);
    h.clickAt(yes.x + 1 + dx, yes.y);
    assert.equal(h.closed.length, 0, `dx ${dx}`);
    h.clickAt(x + 1 + dx, y);
    assert.equal(h.closed.length, 0, `dx ${dx} again`);
  }
  // An option clicked right where, or beside where, something else was just clicked does not answer.
  for (const dx of [-1, 1, 3]) {
    const h = open([asking("api")], { cols: 150 });
    h.press("\t", KEY.enter);
    // The blank line over the first option, then the option.
    const { x, y } = h.at("Yes");
    h.clickAt(x + dx, y - 1);
    h.clickAt(x + dx, y);
    assert.equal(h.sent.length, 0, `dx ${dx}`);
  }
});


test("CC-11 a long typed answer shows a cut indicator and requires scrolling to see whole before sending", () => {
  const text = `STARTTEXT ${words(300)} ENDTEXT`;
  const h = open([asking("s", { question: "Why?", options: [] })], { cols: 80, rows: 24 });
  h.press("\t", KEY.enter);
  h.type(text);
  const first = h.screen();
  assert.match(first, /STARTTEXT/);
  assert.match(first, /more below/);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0);
  for (let i = 0; i < 20; i++) { h.press(KEY.pageDown); h.screen(); }
  assert.match(h.screen(), /ENDTEXT/);
  h.press(KEY.enter);
  assert.deepEqual(h.sent[0]!.request, { kind: "answer_question", toolCallId: "call-1", text });
});

test("CC-12 enter sends only what the last frame showed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = open([asking("s")], { cols: 100 });
  h.screen();
  const renders = h.state.renders;
  h.press("\t", KEY.enter);
  for (const key of "go") h.center.handleInput(key);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 0, "other text than drawn");
  assert.ok(h.state.renders > renders);
  assert.match(h.screen(), /go/);
  h.press(KEY.enter);
  assert.deepEqual(h.sent[0]!.request, { kind: "answer_question", toolCallId: "call-1", text: "go" });

  const numbered = open([asking("s")], { cols: 100 });
  numbered.press("\t", KEY.enter);
  numbered.screen();
  numbered.press("2", KEY.enter);
  assert.equal(numbered.sent.length, 0, "an option not drawn with the keyboard yet");
  numbered.screen();
  numbered.press(KEY.enter);
  assert.deepEqual(numbered.sent.map((sent) => sent.request), [{ kind: "answer_question", toolCallId: "call-1", option: 1 }]);

  const moved = open([asking("s")], { cols: 100 });
  moved.press("\t", KEY.enter, "1");
  moved.screen();
  moved.press(KEY.down, KEY.enter);
  assert.equal(moved.sent.length, 0, "another row than drawn");

  const closing = open([busy("s")]);
  closing.press("\t", KEY.enter);
  closing.click("Close session");
  await closing.tick();
  closing.press("y");
  await closing.tick();
  assert.doesNotMatch(closing.screen(), /Closed “s”/);
  assert.match(closing.screen(), /Close “s”\?/);
  t.mock.timers.tick(1000);
  closing.press("y");
  await closing.tick();
  assert.match(closing.screen(), /Closed “s”/);

  const message = open([session("s")]);
  message.press("\t", KEY.enter);
  message.screen();
  for (const key of "hi") message.center.handleInput(key);
  message.press(KEY.enter);
  assert.equal(message.sent.length, 0, "a message needs its frame too");
  message.screen();
  message.press(KEY.enter);
  assert.equal(message.sent.length, 1);
});


test("CC-13 a typed draft the next question has no room for is offered as a message", () => {
  const later = () => {
    const h = open([asking("s")], { cols: 150, rows: 40 });
    h.press("\t", KEY.enter);
    h.type("PRECIOUS");
    h.press(KEY.esc);
    return h;
  };
  const strict = later();
  strict.update([asking("s", { toolCallId: "call-2", question: "Which port?", custom: false })]);
  strict.press("\t", KEY.enter);
  assert.match(strict.screen(), /❯ PRECIOUS/);
  assert.match(strict.screen(), /goes as a message/);
  assert.match(strict.screen(), /no\s+longer\s+waiting\s+for\s+an\s+answer/);
  assert.match(strict.screen(), /Send/);
  assert.equal(strict.sent.length, 0);

  const closed = later();
  closed.update([session("s")]);
  closed.press("\t", KEY.enter);
  assert.match(closed.screen(), /❯ PRECIOUS/);
  assert.match(closed.screen(), /Write to|s ⌄/);
  assert.equal(closed.sent.length, 0);
});


test("CC-14 control and bidi override characters are never typed or pasted in", () => {
  const dirty = "a\u009b31m\u0090b‮c⁦d\x07e\x1b[2Jf";
  const kept = "é 👨‍👩‍👧 漢字 שלום";
  const bad = /[\x00-\x09\x0b-\x1f\x7f-\x9f‪-‮⁦-⁩]/;
  const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;

  const message = open([session("s")], { cols: 100 });
  message.press("\t", KEY.enter, paste(`${dirty}\n${kept}`), "‮", "\u009b", "\x1b[8238u");
  assert.doesNotMatch(message.screen().replaceAll("\n", ""), bad);
  message.press(KEY.enter);
  assert.deepEqual(message.sent[0]!.request, { kind: "send_prompt", text: `a31mbcdef\n${kept}` });

  const answer = open([asking("s", { options: [] })], { cols: 100 });
  answer.press("\t", KEY.enter, paste(`${dirty}\n${kept}`), "‮", "\x1b[8238u");
  assert.doesNotMatch(answer.screen().replaceAll("\n", ""), bad);
  answer.press(KEY.enter);
  assert.deepEqual(answer.sent[0]!.request, { kind: "answer_question", toolCallId: "call-1", text: `a31mbcdef ${kept}` });
});

test("CC-15 a draft said to be kept is still there after the question with no room for it is answered", async () => {
  const h = open([asking("s")], { cols: 100 });
  h.press("\t", KEY.enter);
  h.type("PRECIOUS");
  h.update([asking("s", { toolCallId: "call-2", question: "Which port?", custom: false })]);
  assert.match(h.screen(), /your\s+text\s+is\s+still\s+here/);
  h.press("1", "1");
  // With a text written a number is text; the option is taken with the pointer.
  h.press("\x7f", "\x7f");
  // mod.rs:1262-1263: the new question is gone to before it is answered.
  h.click("See what it asks now");
  h.click("Yes");
  assert.deepEqual(h.sent.map((sent) => sent.request), [{ kind: "answer_question", toolCallId: "call-2", option: 0 }]);
  await h.settle({ status: "accepted", data: {} });
  h.update([session("s")]);
  assert.match(h.screen(), /❯ PRECIOUS/);
  assert.equal(h.sent.length, 1);
});



test("a text the next question has no room for is not sent before it is drawn as a message", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const h = open([session("web")]);
  h.press("\t", KEY.enter);
  h.type("OLD draft");
  h.update([asking("web")]);
  h.press(KEY.enter, KEY.enter);
  assert.equal(h.sent.length, 0);
  h.type(" new");
  h.update([asking("web", { toolCallId: "call-2", question: "Which port?", custom: false })]);
  h.press(KEY.enter, KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /OLD draft new/);
  t.mock.timers.tick(1000);
  h.press(KEY.enter);
  assert.deepEqual(h.sent.map((sent) => sent.request), [{ kind: "send_prompt", text: "OLD draft new" }]);
});


test("a returned text is not sent again before it is drawn in its box", async () => {
  const h = open([session("web")]);
  h.press("\t", KEY.enter);
  h.type("deploy it");
  h.press(KEY.enter, KEY.esc);
  await h.settle({ status: "rejected", code: "busy", message: "Busy" });
  h.screen();
  h.press("\x1bi");
  for (const key of "!") h.center.handleInput(key);
  h.center.handleInput(KEY.enter);
  assert.equal(h.sent.length, 1);
  assert.match(h.screen(), /web ⌄/);
  assert.match(h.screen(), /deploy it!/);
  h.press(KEY.enter);
  assert.equal(h.sent.length, 2);
});


test("an answer left over from a question that is gone is not sent as a message before it is drawn", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const h = open([asking("web")]);
  h.press("\t", KEY.enter);
  h.type("typed answer");
  h.update([session("web")]);
  h.screen();
  h.press(KEY.enter, KEY.enter);
  assert.equal(h.sent.length, 0);
  assert.match(h.screen(), /typed answer/);
  assert.match(h.screen(), /no\s+longer\s+waiting\s+for\s+an\s+answer/);
  h.click("Send it as a message");
  t.mock.timers.tick(1000);
  h.press(KEY.enter);
  assert.deepEqual(h.sent.map((sent) => sent.request.kind), ["send_prompt"]);
});


test("a close asked for again can be confirmed with the mouse where the last one was", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const h = open([busy("web")]);
  const ask = async () => { h.click("Close session"); await h.tick(); h.screen(); return h.at("y Close session"); };
  const yes = async (x: number, y: number) => { t.mock.timers.tick(1000); h.clickAt(x, y); await h.tick(); assert.match(h.screen(), /Closed “web”/); };
  h.press("\t", KEY.enter);
  const { x, y } = await ask();
  await yes(x, y);
  h.click("Undo");
  t.mock.timers.tick(1000);
  h.card("web-repo");
  assert.deepEqual(await ask(), { x, y });
  await yes(x, y);
});
