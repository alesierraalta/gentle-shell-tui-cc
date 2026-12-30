// Dictation in the box (T54), through the drawn screen, with a fake provider on pi.events.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { asking, KEY, open, session } from "./harness.ts";

const TALK = "\x1bt"; // alt+t
const SIZES = [{ cols: 80, rows: 24 }, { cols: 160, rows: 45 }];
const BUTTON = { idle: "Voice dictation", starting: "Starting microphone…", recording: "Listening… · Stop and transcribe", transcribing: "Transcribing…" };

interface Request {
  version: number;
  accept(handle: { stop(): void; cancel(): void }): void;
  onState(state: "starting" | "recording" | "transcribing"): void;
  onText(told: { text: string; final: boolean }): void;
  onEnd(end: { reason: "done" | "cancelled" | "error"; code?: string; truncated?: boolean }): void;
}

function provider() {
  const events = createEventBus();
  const calls: Array<Request & { stops: number; cancels: number }> = [];
  events.on("gentle:voice:dictate", (data) => {
    const call = Object.assign(data as Request, { stops: 0, cancels: 0 });
    call.accept({ stop: () => { call.stops++; }, cancel: () => { call.cancels++; } });
    calls.push(call);
  });
  return { events, calls, last: () => calls.at(-1)! };
}

function setup(sessions = [session("alpha"), session("beta")], size = SIZES[0]!) {
  const voice = provider();
  const ui = open(sessions, { ...size, events: voice.events });
  /** Starts a recording and lets the provider say the microphone is open. */
  const record = () => { ui.hit(TALK); voice.last().onState("recording"); return voice.last(); };
  return { ui, voice, record };
}

/** The screen with the frame's edges and line breaks taken out, to read what wraps. */
const flat = (ui: ReturnType<typeof open>) => ui.screen().replace(/[│╭╮╰╯─]/g, " ").replace(/\s+/g, " ");
const say = (call: Request, text: string, final = false) => call.onText({ text, final });
const finish = (call: Request, text: string) => { call.onState("transcribing"); say(call, text, true); call.onEnd({ reason: "done" }); };

for (const size of SIZES) {
  const at = `${size.cols}x${size.rows}`;

  test(`${at}: the button beside Attach and Send says each step, and whose microphone is open`, () => {
    const { ui, voice } = setup(undefined, size);
    assert.match(ui.screen(), /Attach {2}Voice dictation {2,3}Send/);
    assert.doesNotMatch(ui.screen(), /Microphone of/);
    ui.click(BUTTON.idle);
    assert.equal(voice.last().version, 1);
    for (const state of ["starting", "recording", "transcribing"] as const) {
      voice.last().onState(state);
      assert.ok(ui.screen().includes(BUTTON[state]), ui.screen());
      assert.match(ui.screen(), /Microphone of pc/);
      assert.doesNotMatch(ui.screen(), /your microphone/i);
      assert.equal(ui.screen().split("\n").length, size.rows);
    }
    say(voice.last(), "hello", true);
    voice.last().onEnd({ reason: "done" });
    assert.ok(ui.screen().includes(BUTTON.idle));
    assert.doesNotMatch(ui.screen(), /Microphone of/);
  });

  test(`${at}: partials replace each other where the cursor was, and what the user types stays`, () => {
    const { ui, record } = setup(undefined, size);
    ui.type("one four");
    ui.press(KEY.left, KEY.left, KEY.left, KEY.left);
    const call = record();
    say(call, "too");
    assert.match(ui.screen(), /❯ one too ?four/);
    say(call, "two three");
    assert.match(ui.screen(), /❯ one two three ?four/);
    assert.doesNotMatch(ui.screen(), /too/);
    ui.press(KEY.right, KEY.right, KEY.right, KEY.right, KEY.right, KEY.right);
    ui.type(" five");
    ui.press("\x1b[H");
    ui.type("zero ");
    finish(call, "two, three.");
    assert.match(ui.screen(), /❯ zero one two, three\. four five/);
  });

  test(`${at}: Enter and Send only stop, and the text waits until it has been read`, (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
    const { ui, record } = setup(undefined, size);
    const call = record();
    say(call, "ship it");
    ui.hit(KEY.enter);
    assert.equal(call.stops, 1);
    ui.hit(KEY.enter);
    ui.click("Send");
    call.onState("transcribing");
    ui.hit(KEY.enter);
    assert.equal(ui.sent.length + ui.started.length, 0);
    assert.equal(call.stops, 1);
    t.mock.timers.tick(5_000);
    say(call, "ship it now", true);
    call.onEnd({ reason: "done" });
    ui.press(KEY.enter); // Not drawn yet.
    assert.equal(ui.sent.length + ui.started.length, 0);
    ui.hit(KEY.enter); // Drawn, but only just.
    assert.equal(ui.sent.length + ui.started.length, 0);
    t.mock.timers.tick(700);
    ui.hit(KEY.enter);
    assert.deepEqual(ui.started.map((s) => s.text), ["ship it now"]);
  });

  test(`${at}: a long dictation is sent only once it was seen whole`, (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
    const { ui, record } = setup(undefined, size);
    finish(record(), Array.from({ length: 300 }, (_, i) => `word${i}`).join(" "));
    ui.screen();
    t.mock.timers.tick(700);
    ui.hit(KEY.enter);
    assert.equal(ui.started.length, 0);
    assert.match(flat(ui), /Scroll to read the whole text before sending\./);
  });
}

test("the key stops and transcribes, and only one recording runs at a time", () => {
  const { ui, voice, record } = setup();
  const call = record();
  ui.hit(TALK);
  assert.equal(call.stops, 1);
  call.onState("transcribing");
  ui.hit(TALK);
  ui.click(BUTTON.transcribing);
  assert.equal(voice.calls.length, 1);
  assert.equal(call.stops, 1);
});

test("starting is not cut: neither the key nor Enter stops or sends", () => {
  const { ui, voice } = setup();
  ui.type("typed");
  ui.hit(TALK, TALK, KEY.enter);
  assert.equal(voice.calls.length, 1);
  assert.equal(voice.last().stops + voice.last().cancels, 0);
  assert.equal(ui.started.length, 0);
});

test("with no provider it says so", () => {
  const ui = open([], { cols: 80, rows: 24, events: createEventBus() });
  ui.hit(TALK);
  assert.match(flat(ui), /Voice dictation is not available on this computer\./);
  assert.match(ui.screen(), /Attach {2}Voice dictation/);
});

const WORDS = {
  invalid_request: "The voice request was not valid.",
  voice_unavailable: "Voice dictation is not available on this computer.",
  not_installed: "The voice model is not installed yet. Install it with /gentle:voice in a chat.",
  already_installed: "The voice model is already installed.",
  already_installing: "The voice model is already being installed.",
  already_recording: "A recording is already in progress.",
  not_recording: "There is no recording to stop.",
  capture_failed: "The microphone could not be opened. Check the audio permissions.",
  no_speech: "No speech was heard in the recording.",
  decode_failed: "The audio could not be transcribed.",
  install_failed: "The voice model could not be installed.",
  something_new: "The voice request was not valid.",
};

test("every error code says GPUI's words; what was heard stays unless there was no speech", () => {
  for (const [code, words] of Object.entries(WORDS)) {
    const { ui, record } = setup();
    ui.type("kept ");
    const call = record();
    say(call, "heard");
    call.onEnd({ reason: "error", code });
    assert.ok(flat(ui).includes(words), `${code}\n${ui.screen()}`);
    assert.equal(ui.screen().includes("heard") && code !== "no_speech", code !== "no_speech", code);
    assert.match(ui.screen(), code === "no_speech" ? /❯ kept *│/ : /❯ kept heard/);
    assert.ok(ui.screen().includes(BUTTON.idle));
  }
});

test("a blank result leaves only what was typed, and a truncated one is told", () => {
  for (const blank of ["", "  "]) {
    const { ui, record } = setup();
    ui.type("kept");
    const call = record();
    say(call, "noise");
    finish(call, blank);
    assert.match(ui.screen(), /❯ kept *│/);
    assert.match(flat(ui), /No speech was heard in the recording\./);
  }
  const { ui, record } = setup();
  const call = record();
  say(call, "a lot", true);
  call.onEnd({ reason: "done", truncated: true });
  assert.match(ui.screen(), /❯ a lot/);
  assert.match(flat(ui), /The recording hit its limit, so the transcript may be cut\./);
});

test("Escape drops the recording and keeps the typed text, before any other step", () => {
  for (const state of ["starting", "recording"] as const) {
    const { ui, voice } = setup();
    ui.screen();
    ui.card("alpha");
    ui.type("typed");
    ui.hit(TALK);
    voice.last().onState(state);
    say(voice.last(), "spoken");
    ui.hit("\x1bh", KEY.esc);
    assert.equal(voice.last().cancels, 1);
    assert.match(flat(ui), /alt\+t dictate, or stop and transcribe/); // Still the help view.
    ui.hit(KEY.esc); // Now the help view's own step.
    assert.doesNotMatch(flat(ui), /dictate, or stop/);
    say(voice.last(), "late", true);
    voice.last().onState("recording");
    voice.last().onEnd({ reason: "error", code: "capture_failed" });
    assert.match(ui.screen(), /❯ typed/);
    assert.doesNotMatch(ui.screen(), /spoken|late|Microphone|microphone/);
    assert.match(ui.screen(), /alpha ⌄/);
    assert.equal(ui.state.closed, 0);
  }
});

test("a late event of an old recording never reaches the new one", () => {
  const { ui, record } = setup();
  const old = record();
  say(old, "first");
  ui.hit(KEY.esc);
  const next = record();
  say(next, "second");
  say(old, "stale", true);
  old.onEnd({ reason: "done" });
  assert.match(ui.screen(), /❯ second/);
  assert.doesNotMatch(ui.screen(), /stale|first/);
  assert.ok(ui.screen().includes(BUTTON.recording));
});

/** Sends nothing whatever is pressed, once the frames and the pause have passed. */
function held(t: import("node:test").TestContext, ui: ReturnType<typeof open>) {
  ui.screen();
  t.mock.timers.tick(700);
  ui.hit(KEY.enter);
  assert.equal(ui.sent.length + ui.started.length, 0, ui.screen());
}

for (const typed of ["", "note "]) {
  test(`${typed ? "a written" : "an empty"} box: the text stays for who was chosen when the recording started`, (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
    const { ui, record } = setup();
    ui.screen();
    ui.card("alpha");
    ui.type(typed);
    const call = record();
    ui.card("beta");
    say(call, "for alpha");
    finish(call, "for alpha only");
    assert.match(flat(ui), /This was written for “alpha”, not for “beta”\. Nothing was sent; your text is still here\. Send it to “beta”/);
    held(t, ui);
    ui.click("Send it to “beta”");
    t.mock.timers.tick(700);
    ui.hit(KEY.enter);
    assert.deepEqual(ui.sent.map((s) => [s.target.id, (s.request as { text: string }).text]), [["beta", `${typed}for alpha only`]]);
  });
}

test("a choice made by the button survives the partials that follow it", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const { ui, record } = setup();
  ui.screen();
  ui.card("alpha");
  const call = record();
  say(call, "words");
  ui.card("beta");
  ui.click("Send it to “beta”");
  finish(call, "words and more");
  assert.doesNotMatch(flat(ui), /This was written for/);
  t.mock.timers.tick(700);
  ui.hit(KEY.enter);
  assert.deepEqual(ui.sent.map((s) => s.target.id), ["beta"]);
});

test("started for a new session, it does not go to the session chosen meanwhile", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const { ui, record } = setup();
  const call = record();
  ui.screen();
  ui.card("alpha");
  finish(call, "start something");
  assert.match(flat(ui), /This was written for a new session, not for “alpha”\./);
  held(t, ui);
});

test("words for a question's own answer never become anything else", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const { ui, record } = setup([asking("alpha", { custom: true }), session("beta")]);
  ui.screen();
  ui.card("alpha");
  assert.match(flat(ui), /Answer “alpha” in your own words/);
  const call = record();
  ui.update([asking("alpha", { custom: true, question: "Another thing?", toolCallId: "call-2" }), session("beta")]);
  finish(call, "yes do that");
  assert.match(flat(ui), /This question is no longer waiting/);
  held(t, ui);
});

test("words for a session that closes are not sent anywhere else", (t) => {
  for (const typed of ["", "note "]) {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
    const { ui, record } = setup();
    ui.screen();
    ui.card("alpha");
    ui.type(typed);
    const call = record();
    ui.update([session("beta")]);
    finish(call, "bye");
    assert.match(ui.screen(), new RegExp(`❯ ${typed}bye`));
    held(t, ui);
    assert.match(flat(ui), /alpha/);
  }
});

test("a text that did not go is not put back over the one being dictated", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 10_000 });
  const { ui, record } = setup();
  ui.screen();
  ui.card("alpha");
  ui.type("earlier");
  t.mock.timers.tick(700);
  ui.hit(KEY.enter);
  const call = record();
  await ui.settle({ status: "rejected", code: "no", message: "refused" });
  say(call, "new words");
  assert.match(ui.screen(), /❯ new words/);
  assert.doesNotMatch(ui.screen(), /❯ earlier/);
  ui.hit("\x1bi");
  assert.match(ui.screen(), /❯ new words/);
  assert.match(flat(ui), /Stop the dictation first\./);
});

test("leaving stops it and keeps the text; the next cc shows what arrived", () => {
  const voice = provider();
  const first = open([], { cols: 80, rows: 24, events: voice.events });
  first.hit(TALK);
  const call = voice.last();
  call.onState("recording");
  say(call, "half");
  first.center.dispose();
  assert.equal(call.stops, 1);
  assert.equal(call.cancels, 0);
  call.onState("transcribing");
  const drafts = (first.center as unknown as { drafts: Parameters<typeof open>[1] extends { drafts?: infer D } | undefined ? D : never }).drafts;
  const next = open([], { cols: 80, rows: 24, events: voice.events, drafts });
  assert.ok(next.screen().includes(BUTTON.transcribing), next.screen());
  say(call, "half a thought", true);
  call.onEnd({ reason: "done" });
  assert.match(next.screen(), /❯ half a thought/);
  assert.ok(next.screen().includes(BUTTON.idle));
});

test("leaving while the microphone is still opening cancels it", () => {
  const { ui, voice } = setup();
  ui.type("typed");
  ui.hit(TALK);
  ui.center.dispose();
  assert.equal(voice.last().cancels, 1);
  say(voice.last(), "late");
});

test("on a terminal too small for the screen, the open microphone is still named", () => {
  const { ui, record } = setup();
  const call = record();
  ui.state.cols = 36;
  assert.match(flat(ui), /Microphone of pc/);
  ui.press(KEY.esc);
  assert.equal(call.cancels, 1);
});

test("at 40 columns the recording button takes its own line, whole and clickable", () => {
  const { ui, record } = setup(undefined, { cols: 40, rows: 24 });
  const call = record();
  assert.ok(ui.screen().includes(BUTTON.recording), ui.screen());
  assert.match(ui.screen(), /Attach {2,}Send|Attach {2} Send/);
  ui.click(BUTTON.recording);
  assert.equal(call.stops, 1);
});

test("a recording cancelled from outside, as Gentle Shell does when Pi closes, keeps what was heard", () => {
  const { ui, voice, record } = setup();
  ui.hit("typed ");
  const call = record();
  say(call, "and spoken");
  call.onEnd({ reason: "cancelled" });
  assert.match(ui.screen(), /typed and spoken/);
  assert.doesNotMatch(ui.screen(), /Microphone of/);
  assert.equal(voice.last().cancels, 0);
});
