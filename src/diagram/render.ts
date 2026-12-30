// Draws a laid-out diagram with box-drawing characters. Only the visible cells are ever stored: a valid spec can span
// tens of millions of them. What depends on the whole diagram (where labels and titles go) is worked out once per
// layout from its lines; each view is then painted from that. Lines meet through connection bitmasks, so crossings
// and forks get their junction glyphs; wide characters take two cells and are never split at a view edge.
import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { type Cell, edgeLabel, descriptionLines, kindLine, type Label, nodeMarks, outline, placeTexts, routeSegments, titleLines, type Layout, type Level, layoutDiagram, type Rect } from "./layout.ts";
import type { COLORS, Diagram, EdgeStyle, NodeKind } from "./spec.ts";

/** Theme roles the drawing uses; the caller maps them to colors. */
export type Role =
  | "text" | "muted" | "dim" | "borderMuted" | "accent" | "warning" | "error" | "success"
  | "mdLink" | "thinkingHigh" | "syntaxVariable" | "syntaxString";
export type Paint = (role: Role, text: string) => string;

export interface Marks {
  /** The selected node (accent) and the node an action would target (warning). */
  selected?: string;
  target?: string;
  /** Nodes selected together (accent). */
  marked?: ReadonlySet<string>;
  /** Draw the selected node's connect handle, see `handleOf`. */
  handle?: boolean;
  /** The node under the pointer, which shows its handles too. */
  over?: string;
  /** The selected group: its border and title (accent). */
  group?: string;
  /** The selected edge and the one under the pointer. */
  edge?: string;
  hover?: string;
  /** What the agent’s last update added or changed, marked until the next key. */
  changed?: { nodes: ReadonlySet<string>; edges: ReadonlySet<string>; groups: ReadonlySet<string> };
  stamp?: Stamp;
  /** Faint dots on the empty cells of the whole view. */
  grid?: boolean;
  /** Moves the dashes of async and data edges; `seen` reports that one was drawn. */
  march?: { phase: number; seen: boolean };
}

/** Cells drawn over the view, in its own coordinates, except inside the `skip` boxes. */
export interface Stamp {
  x: number;
  y: number;
  rows: [string, Role][][];
  skip: Rect[];
}

/** A layout with its texts placed. Cells from `left`, `top` up to `width`, `height` hold something. */
export interface Drawing {
  layout: Layout;
  width: number;
  height: number;
  left: number;
  top: number;
  titles: (Label & { group: number })[];
  labels: (Label & { edge: number })[];
}

export interface View {
  x: number;
  y: number;
  width: number;
  height: number;
}

const N = 1;
const E = 2;
const S = 4;
const W = 8;
const STRAIGHT: Record<EdgeStyle, [string, string]> = {
  sync: ["─", "│"],
  async: ["╌", "╎"],
  data: ["━", "┃"],
  dependency: ["┄", "┆"],
};
const JUNCTION: Record<number, string> = {
  [N | E]: "╰", [E | S]: "╭", [S | W]: "╮", [W | N]: "╯",
  [N | E | S]: "├", [E | S | W]: "┬", [S | W | N]: "┤", [W | N | E]: "┴", [N | E | S | W]: "┼",
};
const HEAD = { up: "▲", down: "▼", left: "◀", right: "▶" } as const;
// The selection has glyphs of its own, so it reads without colour and over any tone.
const DOUBLE: Record<number, string> = {
  [E]: "═", [W]: "═", [E | W]: "═", [N]: "║", [S]: "║", [N | S]: "║",
  [N | E]: "╚", [E | S]: "╔", [S | W]: "╗", [W | N]: "╝",
  [N | E | S]: "╠", [E | S | W]: "╦", [S | W | N]: "╣", [W | N | E]: "╩", [N | E | S | W]: "╬",
};
const SELECTED_HEAD = { up: "△", down: "▽", left: "◁", right: "▷" } as const;
/** Theme tokens for the upstream palette and for each kind's default, as GPUI assigns them. */
const TONES: Record<(typeof COLORS)[number], Role> = {
  blue: "mdLink", green: "success", yellow: "warning", red: "error", purple: "thinkingHigh",
  teal: "syntaxVariable", pink: "accent", gold: "syntaxString", gray: "muted",
};
const KIND_TONES: Record<NodeKind, Role> = {
  service: "mdLink", function: "thinkingHigh", database: "success", storage: "syntaxVariable", queue: "warning",
  cache: "error", client: "accent", external: "muted", note: "syntaxString",
};
const EDGE_TONES: Record<EdgeStyle, Role> = { sync: "borderMuted", async: "warning", data: "mdLink", dependency: "dim" };
const toneOf = (color: string | undefined, fallback: Role): Role => TONES[color as keyof typeof TONES] ?? fallback;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Columns and rows between grid dots, twice as far apart at compact detail. */
const DOTS = { full: [4, 2], compact: [8, 4], names: [8, 4] } as const;
/** Cells a marching dash takes to repeat. */
const DASH = 3;

/** The handles a node is connected by with the mouse, on corners no edge ever attaches to: ○ in, ● out. */
export const handlesOf = (r: Rect) => ({ in: { x: r.x, y: r.y }, out: { x: r.x + r.w - 1, y: r.y + r.h - 1 } });

/** Places the group titles and edge labels of a layout. */
export function prepareDrawing(d: Diagram, layout: Layout): Drawing {
  // Room right of the layout for labels set beside vertical runs.
  const bound = layout.width + Math.max(0, ...d.edges.map((e) => (e.label ? visibleWidth(edgeLabel(e.label)) + 2 : 0)));
  const drawing: Drawing = { layout, width: layout.width, height: layout.height, left: Infinity, top: Infinity, titles: [], labels: [] };
  const reach = (x: number, y: number) => {
    drawing.left = Math.min(drawing.left, x);
    drawing.top = Math.min(drawing.top, y);
  };
  for (const box of [...layout.nodes, ...layout.groups]) if (box) reach(box.x, box.y);
  for (const route of layout.edges) for (const p of route.points) reach(p.x, p.y);
  if (d.groups.length > 0 || d.edges.some((e) => e.label)) {
    const placed = placeTexts(d, layout.nodes, layout.groups, layout.edges, { left: 0, top: 0, right: bound, bottom: layout.height });
    drawing.titles = placed.titles;
    drawing.labels = placed.labels;
  }
  for (const label of drawing.labels) {
    reach(label.x, label.y);
    drawing.width = Math.max(drawing.width, label.x + visibleWidth(label.text));
  }
  if (drawing.left === Infinity) drawing.left = drawing.top = 0;
  return drawing;
}

/** The edge on a cell: by its label, else by its line, else by the line one column aside. */
export function edgeAt(drawing: Drawing, at: Cell): number | undefined {
  const label = drawing.labels.find((l) => l.y === at.y && at.x >= l.x && at.x < l.x + visibleWidth(l.text));
  if (label) return label.edge;
  const on = (x: number) => (a: Cell, i: number, points: Cell[]) => {
    const b = points[i + 1];
    return b !== undefined && x >= Math.min(a.x, b.x) && x <= Math.max(a.x, b.x) && at.y >= Math.min(a.y, b.y) && at.y <= Math.max(a.y, b.y);
  };
  for (const x of [at.x, at.x - 1, at.x + 1]) {
    // The last drawn is the one on top.
    const i = drawing.layout.edges.findLastIndex((route) => route.points.some(on(x)));
    if (i >= 0) return i;
  }
  return undefined;
}

/** The view's rows, each as wide as what the drawing has there. */
const CHANGED = "✱";

export function drawView(d: Diagram, drawing: Drawing, view: View, marks: Marks = {}, paint: Paint = (_role, text) => text): string[] {
  const { layout } = drawing;
  // Left of or above the diagram the view is blank.
  const x0 = view.x;
  const y0 = view.y;
  // A stamp sits in a corner of the whole view, past what the drawing covers.
  const whole = marks.stamp !== undefined || marks.grid === true;
  const width = Math.max(0, whole ? view.width : Math.min(drawing.width, view.x + view.width) - x0);
  const height = Math.max(0, whole ? view.height : Math.min(drawing.height, view.y + view.height) - y0);
  const size = width * height;
  const chars = new Array<string>(size).fill(" ");
  const roles = new Array<Role>(size).fill("text");
  const bits = new Uint8Array(size);
  const styles = new Array<EdgeStyle>(size).fill("sync");
  const solid = new Uint8Array(size); // 1: node box, 2: text
  const chosen = new Uint8Array(size); // cells of the selected edge
  // Which way a line's cell runs, for marching: ±1 along a row, ±2 along a column.
  const flow = new Int8Array(marks.march ? size : 0);
  const inside = (x: number, y: number) => x >= x0 && y >= y0 && x < x0 + width && y < y0 + height;
  const idx = (x: number, y: number) => (y - y0) * width + x - x0;
  const visible = (r: Rect) => r.x < x0 + width && r.x + r.w > x0 && r.y < y0 + height && r.y + r.h > y0;

  const link = (x: number, y: number, bit: number, style: EdgeStyle, role: Role, selected = false) => {
    if (!inside(x, y)) return;
    const i = idx(x, y);
    // The selected edge runs clean over the lines it shares or crosses.
    if (selected && !chosen[i]) {
      chosen[i] = 1;
      bits[i] = 0;
    }
    bits[i]! |= bit;
    styles[i] = style;
    roles[i] = role;
  };
  const line = (points: Cell[], style: EdgeStyle, role: Role, selected = false) => {
    for (let k = 0; k + 1 < points.length; k += 1) {
      const a = points[k]!;
      const b = points[k + 1]!;
      if (a.y === b.y) {
        if (a.y < y0 || a.y >= y0 + height) continue;
        const [lo, hi] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
        for (let x = Math.max(lo, x0); x <= Math.min(hi, x0 + width - 1); x += 1) {
          link(x, a.y, (x < hi ? E : 0) | (x > lo ? W : 0), style, role, selected);
          if (marks.march) flow[idx(x, a.y)] = b.x > a.x ? 1 : -1;
        }
      } else {
        if (a.x < x0 || a.x >= x0 + width) continue;
        const [lo, hi] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
        for (let y = Math.max(lo, y0); y <= Math.min(hi, y0 + height - 1); y += 1) {
          link(a.x, y, (y < hi ? S : 0) | (y > lo ? N : 0), style, role, selected);
          if (marks.march) flow[idx(a.x, y)] = b.y > a.y ? 2 : -2;
        }
      }
    }
  };

  layout.groups.forEach((box, g) => {
    if (box) line(outline(box), "sync", d.groups[g]!.id === marks.group ? "accent" : toneOf(d.groups[g]!.color, "borderMuted"));
  });
  const picked = marks.edge === undefined ? -1 : d.edges.findIndex((e) => e.id === marks.edge);
  const edgeRole = (i: number): Role => {
    const e = d.edges[i]!;
    const lit = i === picked || e.id === marks.hover || (marks.selected !== undefined && (e.from === marks.selected || e.to === marks.selected));
    return lit ? "accent" : toneOf(e.color, EDGE_TONES[e.style]);
  };
  layout.edges.forEach((route, i) => {
    if (i !== picked) line(route.points, d.edges[i]!.style, edgeRole(i));
  });
  if (picked >= 0) line(layout.edges[picked]!.points, d.edges[picked]!.style, "accent", true);

  const put = (x: number, y: number, ch: string, role: Role) => {
    if (!inside(x, y)) return;
    const i = idx(x, y);
    chars[i] = ch;
    roles[i] = role;
    solid[i] = solid[i] || 2;
  };
  /** Glyphs wider than a column, filled in as texts are written. */
  const wide = new Map<string, number>();
  const text = (at: Cell, value: string, role: Role) => {
    if (at.y < y0 || at.y >= y0 + height) return;
    let x = at.x;
    for (const { segment } of graphemes.segment(value)) {
      const w = visibleWidth(segment);
      if (w > 1) wide.set(segment, w);
      for (let k = 0; k < w; k += 1) put(x + k, at.y, k === 0 ? segment : "", role);
      x += w;
    }
  };
  for (const title of drawing.titles) {
    const group = d.groups[title.group]!;
    text(title, title.text, group.id === marks.group ? "accent" : toneOf(group.color, "muted"));
  }

  // Node boxes cover everything under them; a side an edge leaves through shows a junction.
  const starts = new Map<number, number>();
  const boxOf = new Map(d.nodes.map((n, v) => [n.id, layout.nodes[v]!]));
  layout.edges.forEach((route, i) => {
    const p = route.points[0]!;
    const r = boxOf.get(d.edges[i]!.from);
    if (!r) return;
    const bit = p.x === r.x + r.w ? E : p.x === r.x - 1 ? W : p.y === r.y + r.h ? S : p.y === r.y - 1 ? N : 0;
    if (bit === 0) return;
    const bx = bit === E ? r.x + r.w - 1 : bit === W ? r.x : p.x;
    const by = bit === S ? r.y + r.h - 1 : bit === N ? r.y : p.y;
    if (inside(bx, by)) starts.set(idx(bx, by), (starts.get(idx(bx, by)) ?? 0) | bit);
    // The first cell also reaches back to the box, so a route that turns right away shows the turn.
    if (i === picked || !chosen[idx(p.x, p.y)]) link(p.x, p.y, bit === E ? W : bit === W ? E : bit === S ? N : S, d.edges[i]!.style, edgeRole(i), i === picked);
  });
  d.nodes.forEach((node, v) => {
    const r = layout.nodes[v]!;
    if (!visible(r)) return;
    const active = node.id === marks.target ? "warning" : node.id === marks.selected || marks.marked?.has(node.id) ? "accent" : undefined;
    const role: Role = active ?? (node.status === "risk" ? "error" : node.status === "deprecated" ? "dim" : toneOf(node.color, KIND_TONES[node.kind]));
    box(r, role, active !== undefined, node.status === "planned");
    if (marks.handle && (node.id === marks.selected || node.id === marks.over)) {
      const handles = handlesOf(r);
      put(handles.in.x, handles.in.y, "○", role);
      put(handles.out.x, handles.out.y, "●", role);
    }
    const tags = nodeMarks(node);
    const title = titleLines(node, r.w - 4);
    title.forEach((line, i) => text({ x: r.x + 2, y: r.y + 1 + i }, line, node.id === marks.selected ? "accent" : "text"));
    if (tags) text({ x: r.x + r.w - 2 - visibleWidth(tags), y: r.y + 1 }, tags, node.status === "risk" ? "error" : "muted");
    if (layout.level !== "full") return;
    descriptionLines(node, r.w - 4).forEach((line, i) => text({ x: r.x + 2, y: r.y + 1 + title.length + i }, line, "muted"));
    const kind = wrapTextWithAnsi(kindLine(node), r.w - 4);
    kind.forEach((line, i) => text({ x: r.x + 2, y: r.y + r.h - 1 - kind.length + i }, line, "muted"));
  });
  function box(r: Rect, role: Role, double: boolean, dashed: boolean) {
    const [tl, tr, bl, br, h, v] = double ? "╔╗╚╝═║" : dashed ? "┌┐└┘╌╎" : "┌┐└┘─│";
    // Where an edge leaves through the top, bottom, left or right side.
    const [up, down, west, east] = double ? "╧╤╢╟" : "┴┬┤├";
    for (let y = r.y; y < r.y + r.h; y += 1) {
      for (let x = r.x; x < r.x + r.w; x += 1) {
        if (!inside(x, y)) continue;
        const i = idx(x, y);
        const top = y === r.y;
        const bottom = y === r.y + r.h - 1;
        const left = x === r.x;
        const right = x === r.x + r.w - 1;
        const out = starts.get(i) ?? 0;
        let ch = " ";
        if ((top || bottom) && (left || right)) ch = (top ? (left ? tl : tr) : left ? bl : br)!;
        else if (top || bottom) ch = (out & (top ? N : S) ? (top ? up : down) : h)!;
        else if (left || right) ch = (out & (left ? W : E) ? (left ? west : east) : v)!;
        chars[i] = ch;
        roles[i] = role;
        bits[i] = 0;
        solid[i] = 1;
      }
    }
  }

  // Lines become glyphs where nothing solid covers them.
  for (let i = 0; i < size; i += 1) {
    if (solid[i] || bits[i] === 0) continue;
    const b = bits[i]!;
    const [h, v] = STRAIGHT[styles[i]!];
    chars[i] = chosen[i] ? DOUBLE[b]! : b === (E | W) || b === E || b === W ? h : b === (N | S) || b === N || b === S ? v : JUNCTION[b]!;
    const way = marks.march && !chosen[i] && (styles[i] === "async" || styles[i] === "data") && (chars[i] === h || chars[i] === v) ? flow[i]! : 0;
    if (way === 0) continue;
    marks.march!.seen = true;
    const along = Math.sign(way) * (Math.abs(way) === 1 ? x0 + (i % width) : y0 + Math.floor(i / width));
    if ((((along - marks.march!.phase) % DASH) + DASH) % DASH === 0) chars[i] = " ";
  }
  for (const label of drawing.labels) text(label, label.text, label.edge === picked || d.edges[label.edge]!.id === marks.hover ? "accent" : "muted");
  // The selected edge's head goes last: edges into one port share the cell.
  const order = layout.edges.map((_, i) => i).filter((i) => i !== picked);
  if (picked >= 0) order.push(picked);
  order.forEach((i) => {
    const route = layout.edges[i]!;
    const end = route.points.at(-1)!;
    if (!inside(end.x, end.y) || solid[idx(end.x, end.y)] === 1) return;
    chars[idx(end.x, end.y)] = (i === picked ? SELECTED_HEAD : HEAD)[route.head];
    roles[idx(end.x, end.y)] = edgeRole(i);
  });

  if (marks.changed) {
    const { nodes, edges, groups } = marks.changed;
    layout.groups.forEach((box, g) => {
      if (box && groups.has(d.groups[g]!.id)) put(box.x + box.w - 1, box.y, CHANGED, "success");
    });
    d.nodes.forEach((node, v) => {
      const r = layout.nodes[v]!;
      if (nodes.has(node.id)) put(r.x + r.w - 1, r.y, CHANGED, "success");
    });
    layout.edges.forEach((route, i) => {
      if (!edges.has(d.edges[i]!.id)) return;
      // The middle of the longest run, clear of the boxes at both ends.
      const run = routeSegments(route).sort((a, b) => b.len - a.len)[0];
      const at = run ? { x: run.x + (run.horizontal ? run.len >> 1 : 0), y: run.y + (run.horizontal ? 0 : run.len >> 1) } : route.points[0]!;
      put(at.x, at.y, CHANGED, "success");
    });
  }
  if (marks.grid) {
    const [dx, dy] = DOTS[layout.level];
    for (let y = Math.ceil(y0 / dy) * dy; y < y0 + height; y += dy) {
      for (let x = Math.ceil(x0 / dx) * dx; x < x0 + width; x += dx) {
        const i = idx(x, y);
        if (solid[i] || bits[i] || chars[i] !== " ") continue;
        chars[i] = "·";
        roles[i] = "dim";
      }
    }
  }
  marks.stamp?.rows.forEach((row, dy) => {
    row.forEach(([ch, role], dx) => {
      const at = { x: x0 + marks.stamp!.x + dx, y: y0 + marks.stamp!.y + dy };
      if (!marks.stamp!.skip.some((r) => at.x >= r.x && at.x < r.x + r.w && at.y >= r.y && at.y < r.y + r.h)) put(at.x, at.y, ch, role);
    });
  });

  const lines: string[] = [];
  for (let row = 0; row < height; row += 1) {
    let out = "";
    let run = "";
    let runRole: Role | undefined;
    const flush = () => {
      out += run !== "" && runRole ? paint(runRole, run) : run;
      run = "";
    };
    let covered = 0;
    const end = (row + 1) * width;
    for (let i = row * width; i < end; i += 1) {
      let ch = chars[i]!;
      // A wide glyph shows only whole: cut by a box or an edge of the view, its columns become spaces.
      if (ch === "" && covered > 0) covered -= 1;
      else {
        covered = (wide.get(ch) ?? 1) - 1;
        const whole = i + covered < end && chars.slice(i + 1, i + 1 + covered).every((c) => c === "");
        if (ch === "" || !whole) {
          ch = " ";
          covered = 0;
        }
      }
      const role = ch === " " ? undefined : roles[i];
      if (ch !== "" && role !== runRole) {
        flush();
        runRole = role;
      }
      run += ch;
    }
    flush();
    lines.push(out);
  }
  return lines;
}

export interface RenderOptions extends Marks {
  level: Level;
  width: number;
  height?: number;
  x?: number;
  y?: number;
  paint?: Paint;
}

/** Lays out and draws in one call; `clipped` says the drawing is larger than the view. */
export function renderDiagram(d: Diagram, options: RenderOptions): { lines: string[]; clipped: boolean; layout: Layout } {
  const layout = layoutDiagram(d, options.level);
  const drawing = prepareDrawing(d, layout);
  const view = { x: options.x ?? drawing.left, y: options.y ?? drawing.top, width: options.width, height: options.height ?? drawing.height - drawing.top };
  const lines = drawView(d, drawing, view, options, options.paint);
  const clipped = view.x > drawing.left || view.y > drawing.top || drawing.width > view.x + view.width || drawing.height > view.y + view.height;
  return { lines, clipped, layout };
}
