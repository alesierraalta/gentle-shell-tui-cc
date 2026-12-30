// Layered auto-layout in character cells, ported from Gentle Shell GPUI (MIT) gentle_core::genui::layout:
// break cycles (DFS back edges run reversed), rank by longest path, one band per group across ranks, dummy
// vertices where an edge skips ranks, barycenter sweeps plus adjacent transpositions keeping the ordering with
// the fewest crossings, then orthogonal routes: straight through the dummies, across in a channel of each rank
// gap, every edge turning in a gap getting its own channel. Cells replace pixels: sizes are integers, gaps
// widen to fit their channels and labels, and edges touching a pinned node are routed around boxes on the grid.
// A valid spec can span tens of millions of cells, so nothing here is stored per cell of the area: lines are kept as
// segments, and the automatic part (the plan) is reused while only pins change.
import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { cut, type Diagram, LIMITS } from "./spec.ts";

/** `names` is compact with boxes as wide as the longest name, for the conversation card. */
export type Level = "full" | "compact" | "names";
export type Dir = "up" | "down" | "left" | "right";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Cell {
  x: number;
  y: number;
}

/** An orthogonal polyline of cells; the last one holds the arrowhead, pointing `head` into the target. */
export interface Route {
  points: Cell[];
  head: Dir;
}

/** `nodes` and `edges` align with the diagram's, `groups` too (undefined: no members). */
export interface Layout {
  level: Level;
  nodes: Rect[];
  groups: (Rect | undefined)[];
  edges: Route[];
  width: number;
  height: number;
  /** Where pin (0, 0) sits: pins left of or above the automatic layout shift everything right and down. */
  origin: Cell;
  /** Pass the layout back to `layoutDiagram` to reuse this while only pins change. */
  plan: Plan;
}

/** The automatic layout, with every node where it goes when it is not pinned. */
interface Plan {
  d: Diagram;
  level: Level;
  margin: number;
  ends: (readonly [number, number] | undefined)[];
  boxes: Rect[];
  routes: (Route | undefined)[];
  /** The routes no pin touches, for the set of pinned nodes `lines.pinned` names. */
  lines?: { pinned: string; free: Lines };
}

/** Node boxes in pin cells, before the shift to `origin`. */
export interface Boxes {
  nodes: Rect[];
  origin: Cell;
}

interface Sizing {
  nodeH: number;
  minW: number;
  maxW: number;
  /** Base rank gap along the main axis, in columns (LR) or rows (TB). */
  gap: { LR: number; TB: number };
  /** Gap between neighbors across the main axis. */
  cross: { LR: number; TB: number };
}

export interface Label extends Cell {
  text: string;
}

const SIZING: Record<Level, Sizing> = {
  full: { nodeH: 4, minW: 12, maxW: 28, gap: { LR: 8, TB: 4 }, cross: { LR: 1, TB: 3 } },
  compact: { nodeH: 3, minW: 8, maxW: 24, gap: { LR: 6, TB: 3 }, cross: { LR: 1, TB: 2 } },
  names: { nodeH: 3, minW: 8, maxW: LIMITS.label + 8, gap: { LR: 6, TB: 3 }, cross: { LR: 1, TB: 2 } },
};

/** Upstream diagram units per cell, for pinned `x`/`y`. */
export const UNITS = { x: 8, y: 16 } as const;
/** Furthest a pin reaches, in cells, unless the automatic layout is larger: a spec must not size the canvas freely. */
const PIN_MAX = { x: 2000, y: 1000 } as const;
/** Grid cells all routes of one layout may visit together; past it, edges fall back to a plain elbow that can cross boxes. */
const ROUTE_BUDGET = 400_000;
/** The same past `ROUTE_LARGE` nodes, where every key would wait for it. */
const ROUTE_BUDGET_LARGE = 150_000;
const ROUTE_LARGE = 40;
/** What a turn costs a routed edge, in cells. */
const TURN_COST = 4;
/** Group boxes sit this far outside their members: a border and one blank cell. */
export const GROUP_PAD = 2;
const GROUP_GAP = 1;
/** Widest an edge label is drawn, in columns. */
export const LABEL_MAX = 24;
const ORDER_SWEEPS = 4;
/** Vertices, dummies included, past which ordering makes one round trip only: a tangle that size stays a tangle. */
const ORDER_LARGE = 8_000;
const TRANSPOSE_PASSES = 4;
/** Spots tried for all the labels of one diagram; past it, a label goes on its edge's longest run. */
const LABEL_TRIES = 100_000;
const SOLID = -1;
const BORDER = -2;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

type Node = Diagram["nodes"][number];

// Single-column glyphs common monospace fonts carry; a kind without a good one shows its word only.
const KIND_ICONS: Partial<Record<Node["kind"], string>> = { database: "≡", queue: "»", function: "ƒ", note: "¶" };
// GPUI's icon names and aliases that one of those glyphs can stand for.
const ICONS = new Map([
  ...["database", "database-zap", "db", "postgres", "sql"].map((name) => [name, "≡"] as const),
  ...["layers", "queue", "stream", "kafka"].map((name) => [name, "»"] as const),
  ...["square-function", "lambda", "function", "fn"].map((name) => [name, "ƒ"] as const),
  ...["file", "file-text"].map((name) => [name, "¶"] as const),
]);
const STATUS_MARKS = { planned: "+", existing: "√", deprecated: "×", risk: "!" } as const;
/** Says a node points at code. */
export const REF_BADGE = "<>";

/** The first row of a box: its glyph and label. */
export function nodeTitle(node: Node): string {
  const icon = ICONS.get(node.icon ?? "") ?? KIND_ICONS[node.kind];
  return icon ? `${icon} ${node.label}` : node.label;
}

/** What sits at the right of the title; the code badge stays last. */
export function nodeMarks(node: Node): string {
  return [node.status && STATUS_MARKS[node.status], node.ref && REF_BADGE].filter(Boolean).join(" ");
}

/** The label as a box `width` columns wide shows it, the marks keeping their place beside it. */
export function titleLines(node: Node, width: number): string[] {
  const marks = visibleWidth(nodeMarks(node));
  const room = Math.max(1, width - (marks && marks + 1));
  const lines = wrapTextWithAnsi(nodeTitle(node), room);
  return lines.length > 1 && /^[≡»ƒ¶]$/.test(lines[0]!) && room >= 3
    ? wrapTextWithAnsi(`${lines[0]!}\u00a0${node.label}`, room).map((l) => l.replace("\u00a0", " "))
    : lines;
}

/** The whole description, wrapped to `width` columns. */
export function descriptionLines(node: Node, width: number): string[] {
  return node.description ? wrapTextWithAnsi(node.description, width) : [];
}

/** The text a node box shows on its last rows (full level). */
export function kindLine(node: Node): string {
  return [node.kind, node.status, node.tech].filter(Boolean).join(" · ");
}

export function edgeLabel(text: string): string {
  let out = text;
  while (visibleWidth(out) > LABEL_MAX) out = cut(out, Array.from(out).length - 1);
  return out;
}

/** Whether `plan` still holds for `d`: nothing but pins and text no box shows differs. */
function holds(plan: Plan, d: Diagram, level: Level): boolean {
  const was = plan.d;
  return (
    plan.level === level && was.direction === d.direction && was.groups === d.groups && was.edges === d.edges && was.nodes.length === d.nodes.length &&
    d.nodes.every((n, i) => {
      const o = was.nodes[i]!;
      return n === o || (n.id === o.id && n.group === o.group && nodeTitle(n) === nodeTitle(o) && nodeMarks(n) === nodeMarks(o) && kindLine(n) === kindLine(o) && n.description === o.description);
    })
  );
}

function planFor(d: Diagram, level: Level, previous?: Layout): Plan {
  return previous && holds(previous.plan, d, level) ? previous.plan : arrange(d, level);
}

function arrange(d: Diagram, level: Level): Plan {
  const sizing = SIZING[level];
  const lr = d.direction === "LR";
  const n = d.nodes.length;
  const full = level === "full";
  const content = Math.max(0, ...d.nodes.map((node) => {
    const marks = visibleWidth(nodeMarks(node));
    const title = visibleWidth(nodeTitle(node)) + (marks && marks + 1);
    if (!full) return title;
    // Half a description asks for a box wide enough to show it on its two lines.
    return Math.max(title, visibleWidth(kindLine(node)), Math.ceil(visibleWidth(node.description ?? "") / 2));
  }));
  const nodeW = Math.min(sizing.maxW, Math.max(sizing.minW, content + 4));
  // Every box is as tall as the one with the most to say; `sizing.nodeH` already holds one title and one kind row.
  const inner = nodeW - 4;
  const nodeH = sizing.nodeH + Math.max(0, ...d.nodes.map((node) =>
    titleLines(node, inner).length - 1 + (full ? descriptionLines(node, inner).length + wrapTextWithAnsi(kindLine(node), inner).length - 1 : 0)));
  const mainSize = lr ? nodeW : nodeH;
  const crossSize = lr ? nodeH : nodeW;
  const crossGap = sizing.cross[d.direction];
  const grouped = d.groups.length > 0 && d.nodes.some((node) => node.group !== undefined);
  const margin = grouped ? GROUP_PAD : 0;

  const index = new Map(d.nodes.map((node, i) => [node.id, i]));
  const ends = d.edges.map((e) => {
    const a = index.get(e.from);
    const b = index.get(e.to);
    return a === undefined || b === undefined ? undefined : ([a, b] as const);
  });
  const back = backEdges(n, ends);
  const forward = ends.flatMap((e, i) => (e && !back[i] && e[0] !== e[1] ? [e] : []));
  const ranks = longestPathRanks(n, forward);
  const links = ends.map((e, i) => (e && e[0] !== e[1] ? (back[i] ? ([e[1], e[0]] as const) : e) : undefined));
  const rankCount = n === 0 ? 0 : Math.max(...ranks) + 1;

  const { cross, dummies } = place(d, ranks, links, rankCount, crossSize, crossGap, margin);

  // Ports: the links leaving (or entering) one side spread along it in the order of where they head to.
  const crossOf = (v: number) => cross[v]!;
  const slots = crossSize - 2;
  const outs: [number, number][][] = Array.from({ length: n }, () => []);
  const ins: [number, number][][] = Array.from({ length: n }, () => []);
  links.forEach((link, i) => {
    if (!link) return;
    const [lo, hi] = link;
    const ds = dummies[i]!;
    outs[lo]!.push([ds.length > 0 ? ds[0]! : crossOf(hi) + crossSize / 2, i]);
    ins[hi]!.push([ds.length > 0 ? ds.at(-1)! : crossOf(lo) + crossSize / 2, i]);
  });
  const outPort = new Array<number>(links.length).fill(0);
  const inPort = new Array<number>(links.length).fill(0);
  for (let v = 0; v < n; v += 1) {
    spreadPorts(outs[v]!, slots, lr ? 1 : 2, outPort);
    spreadPorts(ins[v]!, slots, lr ? 1 : 2, inPort);
  }
  const steps = links.map((link, i) => (link ? [crossOf(link[0]) + 1 + outPort[i]!, ...dummies[i]!, crossOf(link[1]) + 1 + inPort[i]!] : []));

  // Jogs per gap, then gap sizes: room for every channel, and for a label on the arriving run in LR.
  const c0 = grouped ? 3 : 1;
  const c1 = grouped ? 3 : 2;
  const base = sizing.gap[d.direction];
  const jogs: [number, number, number, number][][] = Array.from({ length: rankCount }, () => []);
  const labelNeed = new Array<number>(rankCount).fill(0);
  links.forEach((link, i) => {
    if (!link) return;
    const s = steps[i]!;
    for (let k = 0; k + 1 < s.length; k += 1) if (s[k] !== s[k + 1]) jogs[ranks[link[0]]! + k]!.push([i, k, s[k]!, s[k + 1]!]);
    const label = d.edges[i]!.label;
    if (lr && label && ranks[link[1]]! - ranks[link[0]]! === 1) {
      const g = ranks[link[0]]!;
      // The arriving run holds the label with a line cell on each side, clear of the target group's border.
      labelNeed[g] = Math.max(labelNeed[g]!, visibleWidth(edgeLabel(label)) + 3 + (grouped ? 1 : 0));
    }
  });
  const zone = jogs.map((list) => Math.max(list.length, base - c0 - c1));
  const gaps = zone.map((z, g) => Math.max(base, c0 + z + c1, c0 + z + labelNeed[g]!));
  const starts: number[] = [];
  let cursor = margin;
  for (let r = 0; r < rankCount; r += 1) {
    starts.push(cursor);
    cursor += mainSize + gaps[r]!;
  }
  const channel = steps.map((s) => new Array<number>(Math.max(0, s.length - 1)).fill(0));
  jogs.forEach((list, g) => {
    const lo = starts[g]! + mainSize + c0;
    channels(list).forEach(([i, k], slot) => {
      channel[i]![k] = lo + Math.floor(((slot + 1) * zone[g]!) / (list.length + 1));
    });
  });

  const nodes: Rect[] = d.nodes.map((_, v) =>
    lr ? { x: starts[ranks[v]!]!, y: cross[v]!, w: nodeW, h: nodeH } : { x: cross[v]!, y: starts[ranks[v]!]!, w: nodeW, h: nodeH },
  );
  const at = (main: number, c: number): Cell => (lr ? { x: main, y: c } : { x: c, y: main });
  const routes: (Route | undefined)[] = links.map((link, i) => {
    if (!link) return undefined;
    const [lo, hi] = link;
    const s = steps[i]!;
    const from = nodes[lo]!;
    const to = nodes[hi]!;
    const points = [at(lr ? from.x + from.w : from.y + from.h, s[0]!)];
    for (let k = 0; k + 1 < s.length; k += 1) {
      if (s[k] !== s[k + 1]) points.push(at(channel[i]![k]!, s[k]!), at(channel[i]![k]!, s[k + 1]!));
    }
    points.push(at((lr ? to.x : to.y) - 1, s.at(-1)!));
    const forwardRoute: Route = { points, head: lr ? "right" : "down" };
    return back[i] ? { points: [...points].reverse(), head: lr ? "left" : "up" } : forwardRoute;
  });

  return { d, level, margin, ends, boxes: nodes, routes };
}

const isPinned = (node: Diagram["nodes"][number]) => node.x !== undefined && node.y !== undefined;

/** The plan's routes between nodes that are not pinned. */
function freeLines(plan: Plan, d: Diagram): Lines {
  const pinned = d.nodes.map((n) => (isPinned(n) ? "1" : "0")).join("");
  if (plan.lines?.pinned !== pinned) {
    const free = new Lines();
    plan.routes.forEach((route, i) => {
      const e = plan.ends[i];
      if (route && e && pinned[e[0]] === "0" && pinned[e[1]] === "0") free.add(route.points, i);
    });
    plan.lines = { pinned, free };
  }
  return plan.lines.free;
}

/** Pinned boxes never land on another box or on an auto-routed edge: they slide across the main axis. */
function placeBoxes(plan: Plan, d: Diagram): Boxes {
  const lr = d.direction === "LR";
  const limit: { x: number; y: number } = { ...PIN_MAX };
  for (const r of plan.boxes) {
    limit.x = Math.max(limit.x, r.x + r.w);
    limit.y = Math.max(limit.y, r.y + r.h);
  }
  const clamp = (cell: number, max: number) => Math.min(max, Math.max(-max, Math.round(cell)));
  const pinned = d.nodes.map(isPinned);
  const origin = { x: 0, y: 0 };
  const nodes = d.nodes.map((node, v): Rect => {
    const box = plan.boxes[v]!;
    if (!pinned[v]) return { ...box };
    const at = { x: clamp(node.x! / UNITS.x, limit.x), y: clamp(node.y! / UNITS.y, limit.y) };
    origin.x = Math.max(origin.x, plan.margin - at.x);
    origin.y = Math.max(origin.y, plan.margin - at.y);
    return { ...box, ...at };
  });
  if (!pinned.includes(true)) return { nodes, origin };
  const free = freeLines(plan, d);
  const along = lr ? "y" : "x";
  nodes.forEach((rect, v) => {
    if (!pinned[v]) return;
    // Taken in order along the push, one pass clears a whole pile of boxes instead of one box per pass.
    const obstacles = nodes.filter((_, j) => j !== v && !(pinned[j] && j > v)).sort((a, b) => a[along] - b[along]);
    for (;;) {
      const was = rect[along];
      for (const o of obstacles) if (intersects(inflate(o, 1), rect)) rect[along] = (lr ? o.y + o.h : o.x + o.w) + 1;
      const line = free.past(inflate(rect, 1), lr ? "down" : "right");
      if (line !== undefined) rect[along] = line + 1;
      if (rect[along] === was) return;
    }
  });
  return { nodes, origin };
}

/** Where the boxes go, without routing any edge. */
export function layoutBoxes(d: Diagram, level: Level, previous?: Layout): Boxes {
  const plan = planFor(d, level, previous);
  const placed = placeBoxes(plan, d);
  knownGroups.set(placed.nodes, {
    sig: "",
    groups: [],
    routes: () => {
      const bound = extentOf(placed.nodes, tightGroups(d, placed.nodes), placed.origin);
      return routeEdges(plan, d, placed.nodes, placed.origin, bound.right + 4, bound.bottom + 4);
    },
  });
  return placed;
}

const groupSig = (d: Diagram) => JSON.stringify([d.groups.map((g) => [g.id, g.label]), d.nodes.map((n) => n.group ?? "")]);
const knownGroups = new WeakMap<Rect[], { sig: string; groups: (Rect | undefined)[]; routes: () => Route[] }>();

function tightGroups(d: Diagram, nodes: Rect[]): (Rect | undefined)[] {
  return d.groups.map((g) => {
    const members = nodes.filter((_, v) => d.nodes[v]!.group === g.id);
    return members.length === 0 ? undefined : inflate(members.reduce(union), GROUP_PAD);
  });
}

function extentOf(nodes: Rect[], groups: (Rect | undefined)[], origin: Cell): { right: number; bottom: number } {
  let right = -origin.x - 1;
  let bottom = -origin.y - 1;
  for (const r of [...nodes, ...groups]) {
    if (r) {
      right = Math.max(right, r.x + r.w - 1);
      bottom = Math.max(bottom, r.y + r.h - 1);
    }
  }
  return { right, bottom };
}

function routeEdges(plan: Plan, d: Diagram, nodes: Rect[], origin: Cell, right: number, bottom: number): Route[] {
  const loops = plan.ends.map((e) => (e && e[0] === e[1] ? selfLoop(nodes[e[0]]!) : undefined));
  const routing = d.nodes.some(isPinned) ? routingGrid(nodes, origin, right, bottom, freeLines(plan, d)) : undefined;
  loops.forEach((loop, i) => {
    if (loop) routing?.added.add(loop.points, i);
  });
  return d.edges.map((_, i): Route => {
    const e = plan.ends[i];
    if (!e) return { points: [{ x: 0, y: 0 }], head: "right" };
    const kept = loops[i] ?? (isPinned(d.nodes[e[0]]!) || isPinned(d.nodes[e[1]]!) ? undefined : plan.routes[i]);
    if (kept) return kept;
    const route = gridRoute(nodes[e[0]]!, nodes[e[1]]!, routing!);
    routing!.added.add(route.points, i);
    return route;
  });
}

export const outline = (b: Rect): Cell[] => {
  const [x, y] = [b.x + b.w - 1, b.y + b.h - 1];
  return [{ x: b.x, y: b.y }, { x, y: b.y }, { x, y }, { x: b.x, y }, { x: b.x, y: b.y }];
};

/** Straight runs between a route's corners, ends excluded. */
export function routeSegments(route: Route): { x: number; y: number; len: number; horizontal: boolean }[] {
  const out: { x: number; y: number; len: number; horizontal: boolean }[] = [];
  for (let k = 0; k + 1 < route.points.length; k += 1) {
    const a = route.points[k]!;
    const b = route.points[k + 1]!;
    const horizontal = a.y === b.y;
    const lo = horizontal ? Math.min(a.x, b.x) : Math.min(a.y, b.y);
    const hi = horizontal ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
    const len = hi - lo - 1;
    if (len > 0) out.push(horizontal ? { x: lo + 1, y: a.y, len, horizontal } : { x: a.x, y: lo + 1, len, horizontal });
  }
  return out;
}

function fitTitle(value: string, max: number): string {
  if (visibleWidth(value) <= max) return value;
  let out = "";
  for (const { segment } of graphemes.segment(value)) {
    if (visibleWidth(out + segment) > max - 1) break;
    out += segment;
  }
  return `${out}…`;
}

/** Places group titles on top-border stretches no line crosses, and edge labels clear of borders, titles and boxes; a label with no such spot may break a frame's side. */
export function placeTexts(
  d: Diagram,
  nodes: Rect[],
  groups: (Rect | undefined)[],
  edges: Route[],
  bounds: { left: number; top: number; right: number; bottom: number },
): { titles: (Label & { group: number })[]; labels: (Label & { edge: number })[] } {
  const lines = new Lines();
  edges.forEach((route, i) => lines.add(route.points, i));
  for (const box of groups) if (box) lines.add(outline(box), BORDER);
  const titles = groups.flatMap((box, g) => {
    if (!box) return [];
    const title = ` ${d.groups[g]!.label} `;
    const need = visibleWidth(title);
    let best = { at: 0, room: 0 };
    for (let x = box.x + 2, run = 0; x < box.x + box.w - 2 && best.room < need; x += 1) {
      run = lines.column(x, box.y, box.y) ? 0 : run + 1;
      if (run > best.room) best = { at: x - run + 1, room: run };
    }
    const room = Math.min(best.room, need);
    return room >= 3 ? [{ x: best.at, y: box.y, text: fitTitle(title, room), group: g }] : [];
  });
  for (const t of titles) lines.add([t, { x: t.x + visibleWidth(t.text) - 1, y: t.y }], SOLID);
  for (const r of nodes) for (let y = r.y; y < r.y + r.h; y += 1) lines.add([{ x: r.x, y }, { x: r.x + r.w - 1, y }], SOLID);

  let tries = LABEL_TRIES;
  let through: number | undefined;
  const free = (x: number, y: number, len: number, run?: number) => {
    tries -= 1;
    if (tries < 0 || x < bounds.left || y < bounds.top || x + len > bounds.right || y >= bounds.bottom || lines.row(y, x, x + len - 1, run)) return false;
    for (let k = 0; k < len; k += 1) if (lines.column(x + k, y, y, through)) return false;
    return true;
  };
  const spot = (route: Route, i: number, w: number): Cell | undefined => {
    const runs = routeSegments(route).sort((a, b) => b.len - a.len);
    for (const run of runs) {
      const x = run.x + Math.floor((run.len - w) / 2);
      if (run.horizontal && run.len >= w + 2 && free(x - 1, run.y, w + 2, i)) return { x, y: run.y };
    }
    for (const run of runs) {
      if (run.horizontal) continue;
      for (let k = 0; k < run.len && tries > 0; k += 1) {
        const y = run.y + Math.floor(run.len / 2) + (k % 2 === 0 ? k / 2 : -(k + 1) / 2);
        if (y < run.y || y >= run.y + run.len) continue;
        if (free(run.x + 1, y, w + 1)) return { x: run.x + 2, y };
        if (free(run.x - w - 1, y, w + 1)) return { x: run.x - w - 1, y };
      }
    }
    for (let reach = 0; reach <= 4; reach += 1) {
      for (const p of route.points) {
        for (const y of [p.y + reach, p.y - reach]) {
          if (free(p.x + 1, y, w + 1)) return { x: p.x + 2, y };
          if (free(p.x - w - 1, y, w + 1)) return { x: p.x - w - 1, y };
        }
      }
    }
    const longest = runs.find((r) => r.horizontal && r.len >= w);
    return longest && { x: longest.x + Math.floor((longest.len - w) / 2), y: longest.y };
  };
  const labels = edges.flatMap((route, i) => {
    const raw = d.edges[i]!.label;
    if (!raw) return [];
    const text = edgeLabel(raw);
    const w = visibleWidth(text);
    let at = spot(route, i, w);
    if (!at) {
      // Rather than vanish, a label breaks a frame's side.
      through = BORDER;
      at = spot(route, i, w);
      through = undefined;
    }
    if (!at) return [];
    lines.add([at, { x: at.x + w - 1, y: at.y }], SOLID);
    return [{ ...at, text, edge: i }];
  });
  return { titles, labels };
}

/** Widens group frames to fit their titles without crossing neighbours or outside nodes. */
function growGroups(d: Diagram, nodes: Rect[], edges: Route[]): (Rect | undefined)[] {
  const base = tightGroups(d, nodes);
  if (!base.some(Boolean)) return base;
  const edgeLines = new Lines();
  edges.forEach((route, i) => edgeLines.add(route.points, i));
  const needs = base.map((box, g) => (box ? visibleWidth(d.groups[g]!.label) + 2 : 0));
  const groups = base.map((b) => b && { ...b });
  // What placeTexts will not write a title over: edges and the other frames' sides.
  const taken = (g: number, x: number, y: number) =>
    edgeLines.column(x, y, y) !== undefined || groups.some((o, h) => h !== g && o !== undefined && (x === o.x || x === o.x + o.w - 1) && y >= o.y && y < o.y + o.h);
  const topStats = (g: number, left: number, right: number, y: number) => {
    let best = 0;
    let run = 0;
    let head = 0;
    let seenBreak = false;
    for (let x = left + 2; x < right - 2; x += 1) {
      if (taken(g, x, y)) {
        run = 0;
        seenBreak = true;
      } else {
        run += 1;
        if (!seenBreak) head = run;
        if (run > best) best = run;
      }
    }
    return { best, head, tail: run };
  };
  if (base.every((box, g) => !box || topStats(g, box.x, box.x + box.w, box.y).best >= needs[g]!)) return base;

  const minNodeX = Math.min(...nodes.map((r) => r.x));
  let maxEdgeX = Math.max(...nodes.map((r) => r.x + r.w));
  for (const route of edges) for (const p of route.points) if (p.x > maxEdgeX) maxEdgeX = p.x;
  const order = base.flatMap((box, g) => (box ? [g] : [])).sort((a, b) => base[a]!.x - base[b]!.x || base[a]!.y - base[b]!.y || a - b);

  for (const g of order) {
    const box = groups[g]!;
    const need = needs[g]!;
    const initial = topStats(g, box.x, box.x + box.w, box.y);
    if (initial.best >= need) continue;
    // Pins can put boxes left of 0, and the canvas starts at the leftmost of them.
    let minLeft = Math.min(0, minNodeX - GROUP_PAD);
    let maxRight = maxEdgeX + need + 4;
    const clamp = (r: Rect, gap: number) => {
      if (r.y >= box.y + box.h || box.y >= r.y + r.h) return;
      if (r.x >= box.x + box.w) maxRight = Math.min(maxRight, Math.max(box.x + box.w, r.x - gap));
      else if (r.x + r.w <= box.x) minLeft = Math.max(minLeft, Math.min(box.x, r.x + r.w + gap));
      else {
        // Already overlapping: no growth on a side the neighbour reaches past.
        if (r.x + r.w > box.x + box.w) maxRight = box.x + box.w;
        if (r.x < box.x) minLeft = box.x;
      }
    };
    groups.forEach((other, h) => {
      if (h !== g && other) clamp(other, GROUP_GAP);
    });
    nodes.forEach((r, v) => {
      if (d.nodes[v]!.group !== d.groups[g]!.id) clamp(r, 1);
    });

    let bestRun = initial.best;
    let bestRight = box.x + box.w;
    let tail = initial.tail;
    for (let right = box.x + box.w + 1; right <= maxRight && bestRun < need; right += 1) {
      tail = taken(g, right - 3, box.y) ? 0 : tail + 1;
      if (tail > bestRun) {
        bestRun = tail;
        bestRight = right;
      }
    }
    let bestLeft = box.x;
    if (bestRun < need && minLeft < box.x) {
      let head = topStats(g, box.x, bestRight, box.y).head;
      for (let left = box.x - 1; left >= minLeft && bestRun < need; left -= 1) {
        head = taken(g, left + 2, box.y) ? 0 : head + 1;
        if (head > bestRun) {
          bestRun = head;
          bestLeft = left;
        }
      }
    }
    groups[g] = { ...box, x: bestLeft, w: bestRight - bestLeft };
  }
  return groups;
}

/** The box of each group around its members' boxes, grown to fit its title where room allows; undefined without members. */
export function groupBoxes(d: Diagram, nodes: Rect[]): (Rect | undefined)[] {
  const sig = groupSig(d);
  const hit = knownGroups.get(nodes);
  if (hit) {
    if (hit.sig !== sig) {
      hit.groups = growGroups(d, nodes, hit.routes());
      hit.sig = sig;
    }
    return hit.groups.map((g) => g && { ...g });
  }
  return tightGroups(d, nodes);
}

export function layoutDiagram(d: Diagram, level: Level, previous?: Layout): Layout {
  const plan = planFor(d, level, previous);
  const { nodes, origin } = placeBoxes(plan, d);
  let { right, bottom } = extentOf(nodes, tightGroups(d, nodes), origin);
  const grow = (x: number, y: number) => {
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  };
  const edges = routeEdges(plan, d, nodes, origin, right + 4, bottom + 4);
  for (const route of edges) for (const p of route.points) grow(p.x, p.y);
  const groups = growGroups(d, nodes, edges);
  for (const box of groups) if (box) grow(box.x + box.w - 1, box.y + box.h - 1);

  const shift = <T extends Cell>(c: T): T => ({ ...c, x: c.x + origin.x, y: c.y + origin.y });
  const still = origin.x === 0 && origin.y === 0;
  const outNodes = still ? nodes : nodes.map(shift);
  const outGroups = still ? groups : groups.map((g) => g && shift(g));
  const outEdges = still ? edges : edges.map((r) => ({ head: r.head, points: r.points.map((p) => ({ x: p.x + origin.x, y: p.y + origin.y })) }));
  knownGroups.set(outNodes, { sig: groupSig(d), groups: outGroups, routes: () => outEdges });
  return {
    level,
    nodes: outNodes,
    groups: outGroups,
    edges: outEdges,
    width: right + 1 + origin.x,
    height: bottom + 1 + origin.y,
    origin,
    plan,
  };
}

interface Segment {
  lo: number;
  hi: number;
  id: number;
}

/** Orthogonal lines by the row or column they run along, cut in stretches of 64 cells so a lookup reads only the
 * segments near it. Costs memory by the length of the lines over 64, never by the area they span. */
export class Lines {
  private readonly rows = new Map<number, Segment[]>();
  private readonly columns = new Map<number, Segment[]>();

  add(points: Cell[], id: number): void {
    if (points.length === 1) this.put(this.rows, points[0]!.y, points[0]!.x, points[0]!.x, id);
    for (let k = 0; k + 1 < points.length; k += 1) {
      const a = points[k]!;
      const b = points[k + 1]!;
      if (a.y === b.y) this.put(this.rows, a.y, a.x, b.x, id);
      else this.put(this.columns, a.x, a.y, b.y, id);
    }
  }

  private put(lines: Map<number, Segment[]>, at: number, a: number, b: number, id: number): void {
    const segment = { lo: Math.min(a, b), hi: Math.max(a, b), id };
    for (let part = segment.lo >> 6; part <= segment.hi >> 6; part += 1) {
      const list = lines.get(stretch(at, part));
      if (list) list.push(segment);
      else lines.set(stretch(at, part), [segment]);
    }
  }

  has(x: number, y: number): boolean {
    return this.column(x, y, y) !== undefined || this.row(y, x, x) !== undefined;
  }

  /** A segment along row `y` touching columns `lo` to `hi`, other than those of `except`. */
  row(y: number, lo: number, hi: number, except?: number): Segment | undefined {
    return find(this.rows, y, lo, hi, except);
  }

  /** A segment along column `x` touching rows `lo` to `hi`. */
  column(x: number, lo: number, hi: number, except?: number): Segment | undefined {
    return find(this.columns, x, lo, hi, except);
  }

  /** The furthest cell something moving `toward` has to pass to leave the lines touching `r`. */
  past(r: Rect, toward: "right" | "down"): number | undefined {
    const [right, bottom] = [r.x + r.w - 1, r.y + r.h - 1];
    let furthest: number | undefined;
    const pass = (cell: number | undefined) => {
      if (cell !== undefined) furthest = Math.max(furthest ?? -Infinity, cell + 1);
    };
    for (let y = r.y; y <= bottom; y += 1) {
      const hit = this.row(y, r.x, right);
      if (hit) pass(toward === "down" ? y : hit.hi);
    }
    for (let x = r.x; x <= right; x += 1) {
      const hit = this.column(x, r.y, bottom);
      if (hit) pass(toward === "right" ? x : hit.hi);
    }
    return furthest;
  }
}

const stretch = (at: number, part: number) => at * 65536 + part;

function find(lines: Map<number, Segment[]>, at: number, lo: number, hi: number, except?: number): Segment | undefined {
  for (let part = lo >> 6; part <= hi >> 6; part += 1) {
    const list = lines.get(stretch(at, part));
    if (list) for (const s of list) if (s.lo <= hi && s.hi >= lo && s.id !== except) return s;
  }
  return undefined;
}

/** Out of the right side's first row, around the corner, back in through the bottom. */
function selfLoop(r: Rect): Route {
  const right = r.x + r.w;
  return {
    points: [
      { x: right, y: r.y + 1 },
      { x: right + 1, y: r.y + 1 },
      { x: right + 1, y: r.y + r.h },
      { x: right - 2, y: r.y + r.h },
    ],
    head: "up",
  };
}

const intersects = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inflate = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by });
const union = (a: Rect, b: Rect): Rect => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/** Edges a DFS (in spec order) finds pointing back into the current path. */
function backEdges(n: number, ends: (readonly [number, number] | undefined)[]): boolean[] {
  const out: [number, number][][] = Array.from({ length: n }, () => []);
  ends.forEach((e, i) => {
    if (e && e[0] !== e[1]) out[e[0]]!.push([i, e[1]]);
  });
  const state = new Array<0 | 1 | 2>(n).fill(0);
  const back = new Array<boolean>(ends.length).fill(false);
  for (let root = 0; root < n; root += 1) {
    if (state[root] !== 0) continue;
    state[root] = 1;
    const stack: [number, number][] = [[root, 0]];
    while (stack.length > 0) {
      const top = stack.at(-1)!;
      const next = out[top[0]]![top[1]];
      if (next) {
        top[1] += 1;
        const [edge, w] = next;
        if (state[w] === 0) {
          state[w] = 1;
          stack.push([w, 0]);
        } else if (state[w] === 1) back[edge] = true;
      } else {
        state[top[0]] = 2;
        stack.pop();
      }
    }
  }
  return back;
}

function longestPathRanks(n: number, forward: (readonly [number, number])[]): number[] {
  const out: number[][] = Array.from({ length: n }, () => []);
  const indegree = new Array<number>(n).fill(0);
  for (const [a, b] of forward) {
    out[a]!.push(b);
    indegree[b]! += 1;
  }
  const ranks = new Array<number>(n).fill(0);
  const queue = [...Array(n).keys()].filter((v) => indegree[v] === 0);
  for (let head = 0; head < queue.length; head += 1) {
    const v = queue[head]!;
    for (const w of out[v]!) {
      ranks[w] = Math.max(ranks[w]!, ranks[v]! + 1);
      indegree[w]! -= 1;
      if (indegree[w] === 0) queue.push(w);
    }
  }
  return ranks;
}

/** Cross-axis start of every node and the cross cell of each link's dummies, in rank order. */
function place(
  d: Diagram,
  ranks: number[],
  links: (readonly [number, number] | undefined)[],
  rankCount: number,
  crossSize: number,
  crossGap: number,
  margin: number,
): { cross: number[]; dummies: number[][] } {
  const n = d.nodes.length;
  if (n === 0) return { cross: [], dummies: links.map(() => []) };
  const groupIndex = new Map(d.groups.map((g, i) => [g.id, i]));
  const nodeGroup = d.nodes.map((node) => (node.group === undefined ? undefined : groupIndex.get(node.group)));
  const { band: bandOf, bandGroup } = bands(d.groups.length, nodeGroup, links);

  const rankOf = [...ranks];
  const up: number[][] = Array.from({ length: n }, () => []);
  const down: number[][] = Array.from({ length: n }, () => []);
  const dummyRanges: [number, number][] = [];
  for (const link of links) {
    const start = rankOf.length;
    if (link) {
      const [lo, hi] = link;
      let prev = lo;
      for (let r = ranks[lo]! + 1; r < ranks[hi]!; r += 1) {
        const v = rankOf.length;
        rankOf.push(r);
        bandOf.push(bandOf[hi]!);
        up.push([prev]);
        down.push([]);
        down[prev]!.push(v);
        prev = v;
      }
      down[prev]!.push(hi);
      up[hi]!.push(prev);
    }
    dummyRanges.push([start, rankOf.length]);
  }
  const size = rankOf.map((_, v) => (v < n ? crossSize : 1));
  const cells: number[][][] = bandGroup.map(() => Array.from({ length: rankCount }, () => []));
  bandOf.forEach((b, v) => {
    cells[b]![rankOf[v]!]!.push(v);
  });

  const extent = (cell: number[]) => cell.reduce((sum, v) => sum + size[v]! + crossGap, 0) - crossGap;
  const content = cells.map((row) => Math.max(0, ...row.map(extent)));
  const contentStart = new Array<number>(cells.length).fill(0);
  // In TB, bands run horizontally, so each group's band reserves enough width for its title past any top-border crossings.
  const layBands = () => {
    let cursor = margin;
    cells.forEach((row, b) => {
      const g = bandGroup[b];
      const pad = g !== undefined ? GROUP_PAD : 0;
      const most = content[b]!;
      let span = most;
      if (d.direction === "TB" && g !== undefined) {
        const need = visibleWidth(d.groups[g]!.label) + 2;
        const rMin = row.findIndex((cell) => cell.some((v) => v < n));
        if (rMin >= 0) {
          // Real members can sit inset from `contentStart` when another rank of the band holds dummy lines.
          let memberLeft = most;
          let memberRight = 0;
          for (const cell of row) {
            let at = Math.floor((most - extent(cell)) / 2);
            for (const v of cell) {
              if (v < n) {
                memberLeft = Math.min(memberLeft, at);
                memberRight = Math.max(memberRight, at + size[v]!);
              }
              at += size[v]! + crossGap;
            }
          }
          let at = Math.floor((most - extent(row[rMin]!)) / 2);
          const xs: number[] = [];
          for (const v of row[rMin]!) {
            const k = up[v]!.length;
            if (k > 0) {
              const slots = crossSize - 2;
              if (v >= n) xs.push(at);
              else if (k === 1) xs.push(at + 1 + Math.floor((slots - 1) / 2));
              else {
                const sp = Math.max(1, Math.min(2, Math.floor((slots - 1) / (k - 1))));
                const st = Math.max(0, Math.floor((slots - 1 - sp * (k - 1)) / 2));
                for (let j = 0; j < k; j += 1) xs.push(at + 1 + Math.min(slots - 1, k > slots ? Math.floor((j * slots) / k) : st + j * sp));
              }
            }
            at += size[v]! + crossGap;
          }
          let from = memberLeft;
          let end = memberRight;
          let fit = false;
          for (const x of xs) {
            if (x < memberLeft) continue;
            if (x - from >= need) {
              end = Math.max(memberRight, from + need);
              fit = true;
              break;
            }
            from = Math.max(from, x + 1);
          }
          if (!fit) end = Math.max(memberRight, from + need);
          span = Math.max(most, end);
        }
      }
      contentStart[b] = cursor + pad;
      cursor += pad + span + pad + GROUP_GAP;
    });
  };
  layBands();

  const pos = new Array<number>(size.length).fill(0);
  const center = (v: number) => pos[v]! + size[v]! / 2;
  const setCross = (b: number, r: number) => {
    const cell = cells[b]![r]!;
    let at = contentStart[b]! + Math.floor((content[b]! - extent(cell)) / 2);
    for (const v of cell) {
      pos[v] = at;
      at += size[v]! + crossGap;
    }
  };
  const setAll = () => {
    for (let b = 0; b < cells.length; b += 1) for (let r = 0; r < rankCount; r += 1) setCross(b, r);
  };
  const sweep = (r: number, downward: boolean) => {
    const adjacent = downward ? up : down;
    cells.forEach((row, b) => {
      const cell = row[r]!;
      if (cell.length < 2) return;
      const keyed = cell.map((v) => {
        const near = adjacent[v]!;
        return [near.length === 0 ? center(v) : near.reduce((s, w) => s + center(w), 0) / near.length, v] as const;
      });
      keyed.sort((a, c) => a[0] - c[0]);
      keyed.forEach(([, v], i) => {
        cell[i] = v;
      });
      setCross(b, r);
    });
  };
  const pairCrossings = (u: number, v: number): [number, number] => {
    const counts: [number, number] = [0, 0];
    for (const adjacent of [up, down]) {
      for (const a of adjacent[u]!) {
        for (const c of adjacent[v]!) {
          if (center(a) > center(c)) counts[0] += 1;
          else if (center(a) < center(c)) counts[1] += 1;
        }
      }
    }
    return counts;
  };
  const transpose = () => {
    for (let pass = 0; pass < TRANSPOSE_PASSES; pass += 1) {
      let improved = false;
      cells.forEach((row, b) => {
        row.forEach((cell, r) => {
          for (let i = 1; i < cell.length; i += 1) {
            const [kept, swapped] = pairCrossings(cell[i - 1]!, cell[i]!);
            if (swapped < kept) {
              [cell[i - 1], cell[i]] = [cell[i]!, cell[i - 1]!];
              setCross(b, r);
              improved = true;
            }
          }
        });
      });
      if (!improved) break;
    }
  };
  const crossings = () => {
    let total = 0;
    for (let r = 0; r + 1 < rankCount; r += 1) {
      const pairs: [number, number][] = [];
      for (const row of cells) for (const u of row[r]!) for (const w of down[u]!) pairs.push([center(u), center(w)]);
      pairs.sort((a, c) => a[0] - c[0] || a[1] - c[1]);
      for (let i = 0; i < pairs.length; i += 1) for (let j = i + 1; j < pairs.length; j += 1) if (pairs[i]![1] > pairs[j]![1]) total += 1;
    }
    return total;
  };

  setAll();
  let best = crossings();
  let bestCells = cells.map((row) => row.map((cell) => [...cell]));
  const sweeps = size.length > ORDER_LARGE ? 2 : 2 * ORDER_SWEEPS;
  for (let i = 0; i < sweeps && best > 0; i += 1) {
    if (i % 2 === 0) for (let r = 1; r < rankCount; r += 1) sweep(r, true);
    else for (let r = rankCount - 2; r >= 0; r -= 1) sweep(r, false);
    transpose();
    const count = crossings();
    if (count < best) {
      best = count;
      bestCells = cells.map((row) => row.map((cell) => [...cell]));
    }
  }
  bestCells.forEach((row, b) => {
    cells[b] = row;
  });
  layBands();
  setAll();
  return { cross: pos.slice(0, n), dummies: dummyRanges.map(([a, b]) => pos.slice(a, b)) };
}

/** Band per node and which group each band holds: ungrouped first, then groups chained by how much they link. */
function bands(groupCount: number, nodeGroup: (number | undefined)[], links: (readonly [number, number] | undefined)[]) {
  const k = groupCount + 1;
  const slot = (v: number) => nodeGroup[v] ?? groupCount;
  const weight = new Array<number>(k * k).fill(0);
  for (const link of links) {
    if (!link) continue;
    const [sa, sb] = [slot(link[0]), slot(link[1])];
    if (sa !== sb) {
      weight[sa * k + sb]! += 1;
      weight[sb * k + sa]! += 1;
    }
  }
  const total = (s: number) => weight.slice(s * k, (s + 1) * k).reduce((a, b) => a + b, 0);
  const chain: number[] = nodeGroup.includes(undefined) ? [groupCount] : [];
  const left = [...Array(groupCount).keys()].filter((g) => nodeGroup.includes(g));
  while (left.length > 0) {
    const pull = (s: number) => chain.toReversed().reduce((sum, placed, dist) => sum + weight[s * k + placed]! / (dist + 1), 0);
    let best = 0;
    for (let i = 1; i < left.length; i += 1) {
      const [g, h] = [left[i]!, left[best]!];
      const order = pull(g) - pull(h) || total(g) - total(h) || h - g;
      if (order > 0) best = i;
    }
    chain.push(left.splice(best, 1)[0]!);
  }
  const bandOfSlot = new Array<number>(k).fill(0);
  chain.forEach((s, band) => {
    bandOfSlot[s] = band;
  });
  return { band: nodeGroup.map((_, v) => bandOfSlot[slot(v)]!), bandGroup: chain.map((s) => (s === groupCount ? undefined : s)) };
}

/** Writes each link's port offset along a side with `slots` cells, `gap` apart around the middle when room allows. */
function spreadPorts(side: [number, number][], slots: number, gap: number, offsets: number[]): void {
  if (side.length === 0) return;
  side.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const count = side.length;
  if (count === 1) {
    offsets[side[0]![1]] = Math.floor((slots - 1) / 2);
    return;
  }
  const spacing = Math.max(1, Math.min(gap, Math.floor((slots - 1) / (count - 1))));
  const start = Math.max(0, Math.floor((slots - 1 - spacing * (count - 1)) / 2));
  side.forEach(([, i], k) => {
    offsets[i] = Math.min(slots - 1, count > slots ? Math.floor((k * slots) / count) : start + k * spacing);
  });
}

/** Channel order for the jogs sharing one gap (upstream `channels`): jogs heading to higher crosses first, the one
 * entering (then leaving) furthest along leading; jogs heading back mirror that. */
function channels(jogs: [number, number, number, number][]): [number, number][] {
  const ahead = (j: [number, number, number, number]) => j[3] > j[2];
  const sorted = [...jogs].sort((p, q) => {
    const byHeading = Number(ahead(q)) - Number(ahead(p));
    if (byHeading !== 0) return byHeading;
    const order = p[2] - q[2] || p[3] - q[3];
    return (ahead(p) ? -order : order) || p[0] - q[0] || p[1] - q[1];
  });
  return sorted.map(([i, k]) => [i, k]);
}

interface Grid {
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Cells of the node boxes. */
  blocked: Set<number>;
  taken: (x: number, y: number) => boolean;
  /** Routes made on this grid; the next ones avoid running along them. */
  added: Lines;
  /** Cells the routes still to come may visit. */
  budget: number;
}

function routingGrid(nodes: Rect[], origin: Cell, right: number, bottom: number, free: Lines): Grid {
  const blocked = new Set<number>();
  for (const r of nodes) for (let y = r.y; y < r.y + r.h; y += 1) for (let x = r.x; x < r.x + r.w; x += 1) blocked.add(cellKey(x, y));
  const added = new Lines();
  return { left: -origin.x, top: -origin.y, right, bottom, blocked, added, taken: (x, y) => free.has(x, y) || added.has(x, y), budget: nodes.length > ROUTE_LARGE ? ROUTE_BUDGET_LARGE : ROUTE_BUDGET };
}

const cellKey = (x: number, y: number) => y * 1048576 + x;

/** A* over the cell grid with a turn penalty, from beside `from` to beside `to`, around the boxes. */
function gridRoute(from: Rect, to: Rect, grid: Grid): Route {
  const { blocked, taken } = grid;
  const side = (r: Rect, toward: Rect): { cell: Cell; into: Dir } => {
    const dx = toward.x + toward.w / 2 - (r.x + r.w / 2);
    const dy = (toward.y + toward.h / 2 - (r.y + r.h / 2)) * 2;
    // The free cell nearest the middle of the side facing `toward`, corners excluded.
    const along = (len: number, place: (k: number) => Cell): Cell => {
      const mid = Math.floor((len - 1) / 2);
      for (let k = 0; k < len; k += 1) {
        const c = place(1 + mid + (k % 2 === 0 ? k / 2 : -(k + 1) / 2));
        if (!taken(c.x, c.y)) return c;
      }
      return place(1 + mid);
    };
    if (Math.abs(dx) >= Math.abs(dy)) {
      const x = dx >= 0 ? r.x + r.w : r.x - 1;
      return { cell: along(r.h - 2, (k) => ({ x, y: r.y + k })), into: dx >= 0 ? "left" : "right" };
    }
    const y = dy >= 0 ? r.y + r.h : r.y - 1;
    return { cell: along(r.w - 2, (k) => ({ x: r.x + k, y })), into: dy >= 0 ? "up" : "down" };
  };
  const start = side(from, to).cell;
  const goal = side(to, from);
  const inside = (x: number, y: number) => x >= grid.left && y >= grid.top && x <= grid.right && y <= grid.bottom && !blocked.has(cellKey(x, y));
  if (!inside(start.x, start.y) || !inside(goal.cell.x, goal.cell.y)) return { points: [start, { x: goal.cell.x, y: start.y }, goal.cell], head: goal.into };
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
  const width = grid.right - grid.left + 1;
  const key = (x: number, y: number, dir: number) => ((y - grid.top) * width + x - grid.left) * 4 + dir;
  // Best cost so far times 4, plus the direction the step before it went: whole numbers, one map.
  const reached = new Map<number, number>();
  const heap: [number, number][] = [];
  const push = (f: number, k: number) => {
    heap.push([f, k]);
    for (let i = heap.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (heap[p]![0] <= heap[i]![0]) break;
      [heap[p], heap[i]] = [heap[i]!, heap[p]!];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l;
        if (r < heap.length && heap[r]![0] < heap[m]![0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i]!, heap[m]!];
        i = m;
      }
    }
    return top;
  };
  // Distance plus the turn any route off both of the goal's axes still has to make, weighed up: a slightly longer
  // route found at once beats the shortest one while a node is being dragged.
  const h = (x: number, y: number) => 1.5 * (Math.abs(x - goal.cell.x) + Math.abs(y - goal.cell.y) + (x !== goal.cell.x && y !== goal.cell.y ? TURN_COST : 0));
  for (let dir = 0; dir < 4; dir += 1) {
    reached.set(key(start.x, start.y, dir), dir);
    push(h(start.x, start.y), key(start.x, start.y, dir));
  }
  let found: Cell | undefined;
  let dir = 0;
  while (heap.length > 0 && grid.budget > 0) {
    grid.budget -= 1;
    const [f, k] = pop();
    dir = k % 4;
    const cell = (k - dir) / 4;
    const x = (cell % width) + grid.left;
    const y = Math.floor(cell / width) + grid.top;
    const cost = reached.get(k)! >> 2;
    if (f - h(x, y) > cost + 0.5) continue;
    if (x === goal.cell.x && y === goal.cell.y) {
      found = { x, y };
      break;
    }
    DIRS.forEach(([sx, sy], nd) => {
      const nx = x + sx;
      const ny = y + sy;
      if (!inside(nx, ny)) return;
      const nk = key(nx, ny, nd);
      const c = cost + 1 + (nd === dir ? 0 : TURN_COST) + (taken(nx, ny) ? 6 : 0);
      const known = reached.get(nk);
      if (known === undefined || c < known >> 2) {
        reached.set(nk, c * 4 + dir);
        push(c + h(nx, ny), nk);
      }
    });
  }
  if (!found) return { points: [start, { x: goal.cell.x, y: start.y }, goal.cell], head: goal.into };
  const cells: Cell[] = [found];
  for (let { x, y } = found; x !== start.x || y !== start.y; cells.push({ x, y })) {
    const before = reached.get(key(x, y, dir))! % 4;
    x -= DIRS[dir]![0];
    y -= DIRS[dir]![1];
    dir = before;
  }
  cells.reverse();
  // Keep only the corners: the painter draws straight runs between consecutive points.
  const points = cells.filter((c, i) => {
    const p = cells[i - 1];
    const q = cells[i + 1];
    return !p || !q || (p.x !== q.x && p.y !== q.y);
  });
  return { points, head: goal.into };
}
