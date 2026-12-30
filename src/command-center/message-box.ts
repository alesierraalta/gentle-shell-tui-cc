// The message being written: Pi's own editor, so new lines and pastes behave as in the prompt, without its frame.
import { Editor, type EditorTheme, renderFakeCursor, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { type Image, keepNamed, namedImages, removeImageToken, insertImageToken } from "../attach/images.ts";
import { graphemes } from "./text.ts";
import type { AttachedFile } from "../attach/files.ts";

// The editor scrolls to 30% of the terminal; a tall pretend one hands every line over, to be windowed here.
// SAFETY: the editor reads only these two members of the TUI, and no test renders it outside this shape.
const TALL = { requestRender: () => {}, terminal: { rows: 10_000 } } as unknown as TUI;
// SAFETY: the select list theme is read only for autocomplete, which this editor is never given.
const PLAIN = { borderColor: (text: string) => text, selectList: {} } as unknown as EditorTheme;

// What the editor puts before the cell the cursor is on.
const CURSOR = renderFakeCursor("|").split("|")[0]!;

export class MessageBox {
  private readonly editor = new Editor(TALL, PLAIN);

  private top = 0;
  private width = 0;
  private most = 6;
  private totalLines = 0;
  private lastText = "";
  private lastWidth = 0;
  private scrollOverride: number | null = null;
  private seen = new Set<number>();

  /** The images of the text: the N-th is its `[Image #N]`. Replaced, never changed in place. */
  images: readonly Image[];

  /** Files go by path, beside the text: nothing in it stands for them. */
  files: readonly AttachedFile[];

  constructor(text = "", images: readonly Image[] = [], files: readonly AttachedFile[] = []) {
    this.editor.setText(text);
    this.images = images;
    this.files = files;
  }

  /** Nothing written and nothing attached: there is nothing to lose. */
  empty(): boolean { return this.getValue() === "" && !this.files.length; }

  attachFile(file: AttachedFile): void {
    if (!this.files.some((f) => f.canonical === file.canonical)) this.files = [...this.files, file];
  }

  /** Takes the N-th file, counting from 1. */
  removeFile(number: number): void { this.files = this.files.filter((_, i) => i !== number - 1); }

  /** Puts the image at the cursor. */
  attach(image: Image): void {
    this.images = [...this.images, image];
    const before = this.beforeCursor();
    this.editor.insertTextAtCursor(insertImageToken(before, before.length, this.images.length).text.slice(before.length));
    this.sync(this.lastWidth);
  }

  /** The text as the editor holds it, large pastes still as their markers. */
  raw(): string { return this.editor.getText(); }

  cursorAt(): number { return this.beforeCursor().length; }

  /** Replaces a range and puts the cursor at `cursor`: `setText` would forget the pastes and jump to the end. */
  splice(start: number, end: number, text: string, cursor: number): void {
    const value = this.raw();
    const next = value.slice(0, start) + text + value.slice(end);
    const before = next.slice(0, cursor).split("\n");
    // SAFETY: the editor keeps its text and cursor here, and offers no call to set the cursor.
    const editor = this.editor as unknown as { state: { lines: string[]; cursorLine: number }; setCursorCol(col: number): void };
    editor.state.lines = next.split("\n");
    editor.state.cursorLine = before.length - 1;
    editor.setCursorCol(before.at(-1)!.length);
    this.editor.invalidate();
    this.sync(this.lastWidth);
  }

  insert(text: string): void {
    const before = this.beforeCursor();
    this.editor.insertTextAtCursor(before === "" || /\s$/.test(before) ? text : ` ${text}`);
    this.sync(this.lastWidth);
  }

  /** Takes the N-th image, counting from 1, and its token away. */
  removeImage(number: number): void {
    const images = this.images.filter((_, i) => i !== number - 1);
    this.setText(removeImageToken(this.getValue(), number), images, this.files);
  }

  private beforeCursor(): string {
    const { line, col } = this.editor.getCursor();
    const lines = this.editor.getLines();
    return [...lines.slice(0, line), lines[line]!.slice(0, col)].join("\n");
  }

  /** An image whose token was deleted goes, and the cursor stays where it was. */
  private prune(): void {
    const value = this.getValue();
    if (namedImages(value, this.images.length).length === this.images.length) return;
    const after = graphemes(this.editor.getText().slice(this.beforeCursor().length)).length;
    const kept = keepNamed(value, this.images);
    this.editor.setText(kept.text);
    this.images = kept.images;
    for (let i = 0; i < after; i++) this.editor.handleInput("\x1b[D");
  }

  private sync(width: number): string {
    const value = this.getValue();
    if (value !== this.lastText || width !== this.lastWidth) {
      this.lastText = value;
      this.lastWidth = width;
      this.seen.clear();
      this.scrollOverride = null;
    }
    return value;
  }

  /** Whether Pi's editor collapsed a pasted block into a marker. */
  hasPaste(): boolean { return /\[paste #\d+/.test(this.editor.getText()); }

  /** Whether every line of the current text has been drawn since it last changed. An empty box is not drawn: there is nothing to see. */
  isWholeSeen(): boolean { return this.getValue() === "" || this.totalLines === 0 || this.seen.size >= this.totalLines; }

  /** Whether the current text did not fit in the last frame's box height. */
  isCut(): boolean { return this.totalLines > this.most; }

  /** Whether there was anywhere to move. */
  scrollBy(delta: number): boolean {
    const maxTop = Math.max(0, this.totalLines - Math.max(1, this.most - 1));
    const current = this.scrollOverride ?? this.top;
    this.scrollOverride = Math.max(0, Math.min(maxTop, current + delta));
    return this.scrollOverride !== current;
  }

  /** Places the cursor at column `x` of the drawn row, as the editor does for its own clicks. */
  click(x: number, row: number): void {
    // Its first row is the top border that `render` cuts off.
    this.editor.handleMouse({ type: "click", button: "left", x, y: 1 + this.top + row, screenX: x, screenY: row, width: this.width, height: 1, shift: false, alt: false, ctrl: false });
  }

  setText(text: string, images: readonly Image[] = [], files: readonly AttachedFile[] = []): void {
    this.files = files;
    this.editor.setText(text);
    this.images = images;
    this.seen.clear();
    this.scrollOverride = null;
    this.lastText = this.getValue();
  }
  set focused(value: boolean) { this.editor.focused = value; }
  handleInput(data: string): void {
    this.editor.handleInput(data);
    if (this.images.length) this.prune();
    this.sync(this.lastWidth);
  }
  /** With large pastes, which show as a marker, written out. */
  getValue(): string { return this.editor.getExpandedText(); }

  /** Renders expanded text wrapped to `width`, so pasted blocks are readable before sending. */
  private expandedLines(value: string, width: number): string[] {
    const out: string[] = [];
    const safe = Math.max(1, width);
    for (const raw of value.split("\n")) {
      if (raw === "") { out.push(""); continue; }
      const cells = graphemes(raw);
      let row = "";
      let used = 0;
      for (const cell of cells) {
        const w = visibleWidth(cell);
        if (used + w > safe && row !== "") { out.push(row); row = ""; used = 0; }
        row += cell;
        used += w;
      }
      out.push(row);
    }
    return out;
  }

  /** At most `most` lines, windowed with cut indicators when longer than `most`. */
  render(width: number, most = 6, whole = false): string[] {
    const value = this.sync(width);
    const paste = this.hasPaste();
    const lines = paste ? this.expandedLines(value, width) : this.editor.render(width).slice(1, -1);
    this.width = width;
    this.most = Math.max(1, most);
    this.totalLines = lines.length;
    if (lines.length <= this.most) {
      this.top = 0;
      for (let i = 0; i < lines.length; i++) this.seen.add(i);
      return lines;
    }
    // Keep one row for the cut indicator whenever there is room.
    const body = Math.max(1, this.most - 1);
    const maxTop = Math.max(0, lines.length - body);
    let top: number;
    if (this.scrollOverride !== null) {
      top = Math.max(0, Math.min(maxTop, this.scrollOverride));
    } else if (whole) {
      // For a single-line answer, start from the top so scrolling goes forward.
      top = 0;
    } else {
      const cursor = paste ? lines.length - 1 : Math.max(0, lines.findIndex((line) => line.includes(CURSOR)));
      top = Math.max(0, Math.min(cursor - body + 1, maxTop));
    }
    this.top = top;
    const shown = lines.slice(top, top + body);
    for (let i = top; i < top + shown.length; i++) this.seen.add(i);
    if (this.most <= 1) return shown;
    const above = top;
    const below = Math.max(0, lines.length - (top + shown.length));
    const notes = [
      ...(above ? [`↑ ${above} more above`] : []),
      ...(below ? [`↓ ${below} more below`] : []),
    ];
    const hint = `${notes.join(" · ")}${paste ? " (paste)" : ""}`;
    return [...shown, hint];
  }
}
