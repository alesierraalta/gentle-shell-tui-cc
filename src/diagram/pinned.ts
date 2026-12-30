// The pinned diagram: a few read-only rows above Pi's input, windowed on what changed last.
import { type Component, truncateToWidth } from "@earendil-works/pi-tui";
import { summarize, touched } from "./changes.ts";
import { layoutDiagram, type Rect } from "./layout.ts";
import { drawView, type Paint, prepareDrawing } from "./render.ts";
import type { Diagram } from "./spec.ts";
import type { Surface } from "./view.ts";

/** Narrower than this, no box can be read: the diagram is counted instead. */
const MIN_WIDTH = 24;

export interface Pinned {
  surface: Surface;
  /** The version before the last change, when there was one. */
  before?: Diagram;
}

export class PinnedDiagram implements Component {
  private cache: { surface: Surface; width: number; height: number; lines: string[] } | undefined;
  private readonly read: () => Pinned | undefined;
  private readonly paint: Paint;
  private readonly rows: () => number;

  constructor(read: () => Pinned | undefined, paint: Paint, rows: () => number) {
    this.read = read;
    this.paint = paint;
    this.rows = rows;
  }

  invalidate(): void {
    this.cache = undefined;
  }

  render(width: number): string[] {
    const pinned = this.read();
    if (!pinned) return [];
    const { surface, before } = pinned;
    // Set by the terminal's size only, so typing and updates never move Pi's screen.
    const height = Math.max(3, Math.min(8, Math.floor(this.rows() / 4)));
    if (this.cache?.surface === surface && this.cache.width === width && this.cache.height === height) return this.cache.lines;
    const header = this.paint("muted", `${surface.title} · v${surface.version} · pinned, alt+i unpins`);
    const lines = [header, ...this.body(surface, before, width, height - 1)].map((line) => truncateToWidth(line, width));
    while (lines.length < height) lines.push("");
    this.cache = { surface, width, height, lines };
    return lines;
  }

  private body(surface: Surface, before: Diagram | undefined, width: number, height: number): string[] {
    const d = surface.spec;
    if (width < MIN_WIDTH) return [this.paint("dim", `${d.nodes.length} nodes, ${d.edges.length} edges`), this.paint("dim", `/diagram ${surface.id}`)];
    const layout = layoutDiagram(d, "compact");
    const drawing = prepareDrawing(d, layout);
    const changed = before && touched(summarize(before, d).changes);
    const edge = d.edges.find((e) => changed?.edges.has(e.id));
    const node = d.nodes.findIndex((n) => changed?.nodes.has(n.id) || n.id === edge?.from);
    const group = d.groups.findIndex((g) => changed?.groups.has(g.id));
    // Before any change, the first node: a corner of a large drawing can be empty.
    const at: Rect | undefined = layout.nodes[node] ?? layout.groups[group] ?? layout.nodes[0];
    /** Centers `from`..`from + size` in the room, without leaving the drawing. */
    const window = (from: number | undefined, size: number, room: number, min: number, max: number) =>
      from === undefined ? min : Math.max(min, Math.min(from + (size >> 1) - (room >> 1), max - room));
    const x = window(at?.x, at?.w ?? 0, width, drawing.left, drawing.width);
    const y = window(at?.y, Math.min(at?.h ?? 0, height), height, drawing.top, drawing.height);
    return drawView(d, drawing, { x, y, width, height }, { changed }, this.paint);
  }
}
