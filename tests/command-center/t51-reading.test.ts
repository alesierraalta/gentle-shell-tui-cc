import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { asking, KEY, open, session, unboxed } from "./harness.ts";

type UI = ReturnType<typeof open>;
const clock = (t: TestContext) => { t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 }); return (ms = 1000) => t.mock.timers.tick(ms); };
const SIZES = [[80, 24], [160, 45]] as const;
const REFUSED = "Open its whole preview and read it before choosing it.";

const lines = Array.from({ length: 80 }, (_, i) => `p${String(i + 1).padStart(2, "0")}x`);
const previewed = (preview: string, multi = false) => asking("alpha", {
  question: "Which layout?", multi,
  options: [{ label: "Grid", description: null, preview }, { label: "Rows", description: null }],
});
const sent = (ui: UI) => ui.sent.map((s) => s.request);
const wheel = (ui: UI, delta: number) => ui.wheel(ui.screen().split("\n")[0]!.length > 100 ? 140 : 20, 10, delta);

/** Every frame from where the panel is to its far end, one move at a time. */
function through(ui: UI, move: () => void): string {
  let frames = ui.screen();
  for (let i = 0; i < 80; i++) { move(); frames += `\n${ui.screen()}`; }
  return frames;
}
const unseen = (frames: string, all: string[]) => all.filter((word) => !frames.includes(word));

function chosen(preview: string, cols: number, rows: number, multi = false) {
  const ui = open([previewed(preview, multi)], { cols, rows });
  ui.screen();
  ui.hit("1");
  return ui;
}

for (const [cols, rows] of SIZES) {
  test(`${cols}x${rows}: a long preview is refused until it is opened and read whole`, (t) => {
    const tick = clock(t);
    const all = lines.slice(0, 20);
    const ui = chosen(all.join("\n"), cols, rows);
    tick();
    assert.ok(ui.screen().includes("Show more"));
    assert.ok(!ui.screen().includes("p20x"));
    ui.hit("1", KEY.enter);
    assert.deepEqual(sent(ui), []);
    assert.ok(ui.screen().includes(REFUSED));
    tick();
    ui.click("Show more");
    const frames = through(ui, () => ui.hit(KEY.pageDown));
    assert.deepEqual(unseen(frames, all), []);
    tick();
    ui.hit("1", KEY.enter);
    tick();
    // The first press only brought the answer back into sight.
    if (!sent(ui).length) ui.hit(KEY.enter);
    assert.equal(sent(ui).length, 1);
  });

  test(`${cols}x${rows}: a preview read whole and closed again can be chosen`, (t) => {
    const tick = clock(t);
    const ui = chosen(lines.slice(0, 9).join("\n"), cols, rows);
    tick();
    ui.click("Show more");
    assert.ok(ui.screen().includes("p09x"));
    ui.click("Show less");
    assert.ok(!ui.screen().includes("p09x"));
    tick();
    ui.hit("1", KEY.enter);
    assert.equal(sent(ui).length, 1);
  });

  test(`${cols}x${rows}: a preview longer than 2000 letters opens whole`, () => {
    const all = lines.map((line) => `${line} ${"-".repeat(30)}`);
    const ui = chosen(all.join("\n"), cols, rows);
    ui.click("Show more");
    assert.deepEqual(unseen(through(ui, () => ui.hit(KEY.pageDown)), lines), []);
  });
}

/** The preview's rows as drawn: its gutter mark, and what follows it. */
const drawnRows = (ui: UI) => ui.screen().split("\n").flatMap((line) => {
  const row = /([┊↳])(?: (.*))?$/.exec(unboxed(line));
  return row ? [[row[1]!, row[2] ?? ""]] : [];
});

for (const [cols, rows] of SIZES) {
  test(`${cols}x${rows}: a preview keeps its spaces, tabs and blank lines`, () => {
    const ui = chosen("  +------+-----+\n  | left |  r  |\n\n\ta\tb   c\u0007", cols, rows);
    assert.deepEqual(drawnRows(ui), [["┊", "  +------+-----+"], ["┊", "  | left |  r  |"], ["┊", ""], ["┊", "  a  b   c"]]);
  });

  test(`${cols}x${rows}: a line too wide is cut at the width and marked, splitting no wide letter`, () => {
    const long = "ab界".repeat(30);
    const ui = chosen(`${long}\nnext`, cols, rows);
    const drawn = drawnRows(ui);
    const cut = drawn.slice(0, -1);
    assert.deepEqual(cut.map(([mark]) => mark), ["┊", ...Array<string>(cut.length - 1).fill("↳")]);
    assert.equal(cut.map(([, text]) => text).join(""), long);
    assert.deepEqual(drawn.at(-1), ["┊", "next"]);
    // Every row but the last is full, but for a wide letter that would not fit.
    const widths = cut.slice(0, -1).map(([, text]) => visibleWidth(text!));
    assert.ok(Math.max(...widths) - Math.min(...widths) <= 1, String(widths));
  });

  test(`${cols}x${rows}: the rows of one long line are folded and must all be read`, (t) => {
    const tick = clock(t);
    const all = lines.join("");
    const ui = chosen(all.repeat(4), cols, rows);
    tick();
    assert.equal(drawnRows(ui).length, 6);
    ui.hit("1", KEY.enter);
    assert.deepEqual(sent(ui), []);
    tick();
    ui.click("Show more");
    through(ui, () => ui.hit(KEY.pageDown));
    tick();
    ui.hit("1", KEY.enter);
    tick();
    if (!sent(ui).length) ui.hit(KEY.enter);
    assert.equal(sent(ui).length, 1);
  });
}

test("a preview that arrived cut short can never be chosen", (t) => {
  const tick = clock(t);
  const ui = chosen(`${"z".repeat(15_998)}…`, 160, 45);
  tick();
  ui.click("Show more");
  through(ui, () => ui.hit(KEY.pageDown));
  tick();
  ui.hit("1", KEY.enter, KEY.enter);
  assert.deepEqual(sent(ui), []);
  assert.ok(ui.screen().includes("Its preview is too long to show whole here. Answer it in its session."));
});

test("a list that takes several sends no preview, so a closed one does not stop it", (t) => {
  const tick = clock(t);
  const ui = chosen(lines.slice(0, 9).join("\n"), 160, 45, true);
  tick();
  assert.ok(ui.screen().includes("Show more"));
  ui.hit("1", KEY.enter);
  tick();
  ui.click("Answer these");
  assert.equal(sent(ui).length, 1);
});

const words = Array.from({ length: 160 }, (_, i) => `d${String(i).padStart(3, "0")}`);
const tall = () => asking("alpha", {
  question: "Which way?",
  options: [0, 1, 2, 3].map((i) => ({ label: `Way ${i}`, description: words.slice(i * 40, i * 40 + 40).join(" ".repeat(1) + "of the ") })),
});

/** The keyboard on the map, the session by its name through Find, and an arrow back to the map. */
function found(cols: number, rows: number, sessions = [tall(), session("bravo")]) {
  const ui = open(sessions, { cols, rows });
  ui.screen();
  ui.hit(KEY.down, "/", ..."alpha", KEY.enter, KEY.left);
  return ui;
}

for (const [cols, rows] of SIZES) {
  test(`${cols}x${rows}: the page keys show every row of a panel found from the map, both ways`, () => {
    const ui = found(cols, rows);
    through(ui, () => ui.hit(KEY.pageUp));
    for (const key of [KEY.pageDown, KEY.pageUp]) assert.deepEqual(unseen(through(ui, () => ui.hit(key)), words), []);
    assert.ok(ui.screen().includes("d000"));
  });

  test(`${cols}x${rows}: the wheel shows every row of a panel found from the map, both ways`, () => {
    const ui = found(cols, rows);
    through(ui, () => wheel(ui, -3));
    for (const delta of [3, -3]) assert.deepEqual(unseen(through(ui, () => wheel(ui, delta)), words), []);
    assert.ok(ui.screen().includes("d000"));
  });
}

test("the page keys leave a long draft at its end and page the panel of a session that asks nothing", () => {
  const ui = open([session("alpha", { messages: [{ from: "agent", to: null, text: words.join("\n\n"), at: 1 }] })], { cols: 80, rows: 24 });
  ui.screen();
  ui.hit(KEY.down, "/", ..."alpha", KEY.enter);
  ui.type(Array.from({ length: 30 }, (_, i) => `draft ${i}`).join("\n"));
  const panel = () => ui.screen().split("\n").slice(9, 17).join("\n");
  const before = panel();
  ui.hit(KEY.pageDown);
  assert.notEqual(panel(), before);
});
