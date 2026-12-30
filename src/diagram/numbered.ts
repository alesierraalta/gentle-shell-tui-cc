// The card's form for diagrams whose labelled drawing does not fit: nodes on a grid with groups as blocks, edges routed
// so that they only ever cross at right angles, and a number on each edge's own line that a list under it explains.
import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { type Cell, type Dir, GROUP_PAD, type Layout, nodeMarks, nodeTitle, type Rect, type Route } from "./layout.ts";
import { drawView, type Paint, prepareDrawing } from "./render.ts";
import type { Diagram } from "./spec.ts";

/** Past these a grid of boxes is no longer readable, and the search no longer quick. */
const MAX_NODES = 16;
const MAX_EDGES = 30;
const BOX_H = 3;
const MIN_W = 12;
/** Free cells around the grid, for edges that have to go round it. */
const MARGIN = { x: 3, y: 2 };
/** Blank cells between grid columns and rows, tried from roomy to tight. */
const GAPS = [{ x: 7, y: 4 }, { x: 7, y: 3 }, { x: 5, y: 5 }, { x: 5, y: 3 }, { x: 4, y: 3 }, { x: 5, y: 2 }];
const MIN_GAP = { x: 4, y: 2 };
const MAX_COLUMNS = 5;
const READABLE_W = 100;
const STEPS = 2500;

const DIRS = ["up", "right", "down", "left"] as const satisfies Dir[];
const DX = [0, 1, 0, -1];
const DY = [-1, 0, 1, 0];
/** What a cell holds, in bits: a line along the row, one along the column, and a turn or an end that nothing may cross. */
const ROW = 1;
const COL = 2;
const FIXED = 4;

interface Placement {
  /** Grid column and row of each node. */
  at: { c: number; r: number }[];
  cost: number;
}

interface Canvas {
  width: number;
  height: number;
  nodes: Rect[];
  groups: (Rect | undefined)[];
}

interface Routed extends Canvas {
  edges: Route[];
  labels: (Cell & { text: string; edge: number })[];
  score: number;
}

/** A repeatable stream, so that one diagram always draws the same way. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 1) | 0;
    return (state >>> 0) / 4294967296;
  };
}

const boxWidth = (node: Diagram["nodes"][number]) => {
  const marks = visibleWidth(nodeMarks(node));
  return Math.max(MIN_W, visibleWidth(nodeTitle(node)) + (marks && marks + 1) + 4);
};

/** Cell rectangles of a grid placement; undefined when a group's block would hold a stranger or meet another group. */
function canvas(d: Diagram, at: Placement["at"], gap: (typeof GAPS)[number]): Canvas | undefined {
  const cols = Math.max(...at.map((p) => p.c)) + 1;
  const rows = Math.max(...at.map((p) => p.r)) + 1;
  const blocks = d.groups.map((g) => {
    const members = at.filter((_, v) => d.nodes[v]!.group === g.id);
    return members.length === 0
      ? undefined
      : { c0: Math.min(...members.map((p) => p.c)), c1: Math.max(...members.map((p) => p.c)), r0: Math.min(...members.map((p) => p.r)), r1: Math.max(...members.map((p) => p.r)) };
  });
  for (const [g, block] of blocks.entries()) {
    if (!block) continue;
    const holds = (p: { c: number; r: number }) => p.c >= block.c0 && p.c <= block.c1 && p.r >= block.r0 && p.r <= block.r1;
    if (at.some((p, v) => d.nodes[v]!.group !== d.groups[g]!.id && holds(p))) return undefined;
    if (blocks.some((o, h) => h > g && o && o.c0 <= block.c1 && block.c0 <= o.c1 && o.r0 <= block.r1 && block.r0 <= o.r1)) return undefined;
  }
  // A group's border takes room in the gap on the side it stands.
  const borders = (from: "c0" | "c1" | "r0" | "r1", i: number) => (blocks.some((b) => b?.[from] === i) ? GROUP_PAD : 0);
  const widths = Array.from({ length: cols }, (_, c) => Math.max(0, ...d.nodes.map((node, v) => (at[v]!.c === c ? boxWidth(node) : 0))));
  const xs: number[] = [];
  let x = MARGIN.x + borders("c0", 0);
  for (let c = 0; c < cols; c += 1) {
    xs.push(x);
    x += widths[c]! + gap.x + borders("c1", c) + borders("c0", c + 1);
  }
  const ys: number[] = [];
  let y = MARGIN.y + borders("r0", 0);
  for (let r = 0; r < rows; r += 1) {
    ys.push(y);
    y += BOX_H + gap.y + borders("r1", r) + borders("r0", r + 1);
  }
  const nodes = at.map((p) => ({ x: xs[p.c]!, y: ys[p.r]!, w: widths[p.c]!, h: BOX_H }));
  const groups = blocks.map((block, g): Rect | undefined => {
    if (!block) return undefined;
    const left = xs[block.c0]! - GROUP_PAD;
    const top = ys[block.r0]! - GROUP_PAD;
    const own = xs[block.c1]! + widths[block.c1]! + GROUP_PAD - left;
    // A title longer than its members widens the box.
    return { x: left, y: top, w: Math.max(own, visibleWidth(d.groups[g]!.label) + 6), h: ys[block.r1]! + BOX_H + GROUP_PAD - top };
  });
  const meets = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  for (const [g, box] of groups.entries()) {
    if (!box) continue;
    if (groups.some((o, h) => h > g && o && meets(box, o))) return undefined;
    if (nodes.some((r, v) => d.nodes[v]!.group !== d.groups[g]!.id && meets(box, r))) return undefined;
  }
  const right = Math.max(...[...nodes, ...groups].map((r) => (r ? r.x + r.w : 0)));
  const bottom = Math.max(...[...nodes, ...groups].map((r) => (r ? r.y + r.h : 0)));
  return { width: right + MARGIN.x, height: bottom + MARGIN.y, nodes, groups };
}

/** How hard a placement looks to draw: long edges, edges through boxes or across each other, and reading backwards. */
function cost(d: Diagram, ends: [number, number][], at: Placement["at"], width: number, room: number): number {
  const drawn = canvas(d, at, MIN_GAP);
  if (!drawn) return Infinity;
  let total = (Math.max(0, drawn.width - 2 * MARGIN.x - width) + Math.max(0, drawn.height - 2 * MARGIN.y - room)) * 100 + Math.max(...at.map((p) => p.r)) * 1.5;
  const lr = d.direction === "LR";
  const side = (a: { c: number; r: number }, b: { c: number; r: number }, p: { c: number; r: number }) =>
    Math.sign((b.c - a.c) * (p.r - a.r) - (b.r - a.r) * (p.c - a.c));
  ends.forEach(([from, to], i) => {
    const a = at[from]!;
    const b = at[to]!;
    const dc = b.c - a.c;
    const dr = b.r - a.r;
    total += Math.abs(dc) * 2 + Math.abs(dr) * 2 + (dc !== 0 && dr !== 0 ? 2 : 0);
    // Reading against the diagram's direction costs most; against the other reading order, less.
    if (dc < 0) total += lr ? 7 : 3;
    if (dr < 0) total += lr ? 3 : 7;
    total += at.filter((p) => (dr === 0 && p.r === a.r && (p.c - a.c) * (p.c - b.c) < 0) || (dc === 0 && p.c === a.c && (p.r - a.r) * (p.r - b.r) < 0)).length * 6;
    for (let j = i + 1; j < ends.length; j += 1) {
      const u = at[ends[j]![0]]!;
      const v = at[ends[j]![1]]!;
      if (side(a, b, u) * side(a, b, v) < 0 && side(u, v, a) * side(u, v, b) < 0) total += 5;
    }
  });
  return total;
}

/** The cheapest placement found on `columns` by `rows`, by swapping slots. */
function place(d: Diagram, ends: [number, number][], columns: number, rows: number, width: number, room: number): Placement | undefined {
  const n = d.nodes.length;
  const random = seeded(columns * 31 + rows);
  // Members of one group start side by side, so that the first placement is usually a valid one.
  const rank = (v: number) => d.groups.findIndex((g) => g.id === d.nodes[v]!.group);
  const order = Array.from({ length: n }, (_, v) => v).sort((a, b) => rank(a) - rank(b));
  const slots = new Array<number>(columns * rows).fill(-1);
  order.forEach((v, i) => {
    slots[i] = v;
  });
  const positions = () => {
    const at = new Array<{ c: number; r: number }>(n);
    slots.forEach((v, s) => {
      if (v >= 0) at[v] = { c: s % columns, r: Math.floor(s / columns) };
    });
    return at;
  };
  let now = cost(d, ends, positions(), width, room);
  let best: Placement | undefined = now < Infinity ? { at: positions(), cost: now } : undefined;
  for (let step = 0; step < STEPS; step += 1) {
    const a = Math.floor(random() * slots.length);
    const b = Math.floor(random() * slots.length);
    if (slots[a] === slots[b]) continue;
    [slots[a], slots[b]] = [slots[b]!, slots[a]!];
    const next = cost(d, ends, positions(), width, room);
    const heat = 6 * (1 - step / STEPS) + 0.1;
    if (next < Infinity && (now === Infinity || next < now || random() < Math.exp((now - next) / heat))) {
      now = next;
      if (!best || now < best.cost) best = { at: positions(), cost: now };
    } else if (now === Infinity && next === Infinity) {
      continue;
    } else [slots[a], slots[b]] = [slots[b]!, slots[a]!];
  }
  return best;
}

interface Port extends Cell {
  /** The direction out of the box. */
  dir: number;
  off: number;
}

function ports(r: Rect): Port[] {
  const out: Port[] = [
    { x: r.x - 1, y: r.y + 1, dir: 3, off: 0 },
    { x: r.x + r.w, y: r.y + 1, dir: 1, off: 0 },
  ];
  const middle = r.x + Math.floor(r.w / 2);
  for (let x = r.x + 2; x <= r.x + r.w - 3; x += 1) {
    const off = Math.abs(x - middle);
    out.push({ x, y: r.y - 1, dir: 0, off }, { x, y: r.y + r.h, dir: 2, off });
  }
  return out;
}

/** Routes every edge in turn, or says which one found no way. */
class Router {
  private readonly held: Uint8Array;
  /** 1: nothing passes; 2: a group's side, crossed along the row only; 3: its top or bottom, along the column only. */
  private readonly wall: Uint8Array;
  private readonly beside: Uint8Array;
  private readonly width: number;
  private readonly height: number;
  private readonly d: Diagram;
  private readonly drawn: Canvas;
  turns = 0;
  crossings = 0;
  /** Cells of line that run beside a box or a border. */
  hugged = 0;
  /** Times an edge between two members leaves their group. */
  detours = 0;
  length = 0;

  constructor(d: Diagram, drawn: Canvas) {
    this.d = d;
    this.drawn = drawn;
    this.width = drawn.width;
    this.height = drawn.height;
    this.held = new Uint8Array(this.width * this.height);
    this.wall = new Uint8Array(this.width * this.height);
    this.beside = new Uint8Array(this.width * this.height);
    drawn.groups.forEach((box, g) => {
      if (!box) return;
      for (let y = box.y; y < box.y + box.h; y += 1) this.wall[y * this.width + box.x] = this.wall[y * this.width + box.x + box.w - 1] = 2;
      for (let x = box.x; x < box.x + box.w; x += 1) this.wall[box.y * this.width + x] = this.wall[(box.y + box.h - 1) * this.width + x] = 3;
      for (const [x, y] of [[box.x, box.y], [box.x + box.w - 1, box.y], [box.x, box.y + box.h - 1], [box.x + box.w - 1, box.y + box.h - 1]] as const) this.wall[y * this.width + x] = 1;
      // A line running along a border, one cell off, reads as part of it.
      for (let y = box.y + 1; y < box.y + box.h - 1; y += 1) for (const x of [box.x - 1, box.x + 1, box.x + box.w - 2, box.x + box.w]) if (x >= 0 && x < this.width) this.beside[y * this.width + x] = 1;
      // The title keeps its stretch of the top border.
      for (let x = box.x + 1; x < box.x + Math.min(box.w - 1, visibleWidth(d.groups[g]!.label) + 5); x += 1) this.wall[box.y * this.width + x] = 1;
    });
    for (const r of drawn.nodes) {
      for (let y = r.y - 1; y <= r.y + r.h; y += 1) {
        for (let x = r.x - 1; x <= r.x + r.w; x += 1) {
          if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) this.wall[y * this.width + x] = 1;
          else this.beside[y * this.width + x] = 1;
        }
      }
    }
  }

  /** The cells from a port of `from` to one of `to`, cheapest first; undefined when there is no way. */
  route(from: Rect, to: Rect): Cell[] | undefined {
    const { width, height, held, wall } = this;
    const free = (i: number) => wall[i] !== 1 && (held[i]! & FIXED) === 0;
    const within = this.drawn.groups.some((box) => box && [from, to].every((r) => r.x > box.x && r.x < box.x + box.w && r.y > box.y && r.y < box.y + box.h));
    // A port stands clear of the other ports on its side.
    const clear = (p: Port) => {
      const i = p.y * width + p.x;
      if (wall[i] || held[i]) return false;
      return p.dir === 1 || p.dir === 3 || [-2, -1, 1, 2].every((by) => !held[i + by]);
    };
    const goals = new Map<number, number>();
    for (const p of ports(to)) if (clear(p)) goals.set((p.y * width + p.x) * 4 + ((p.dir + 2) % 4), p.off);
    const best = new Int32Array(width * height * 4).fill(2 ** 30);
    const back = new Int32Array(width * height * 4).fill(-1);
    const queue: number[][] = [];
    const push = (state: number, at: number, previous: number) => {
      if (at >= best[state]!) return;
      best[state] = at;
      back[state] = previous;
      (queue[at] ??= []).push(state);
    };
    for (const p of ports(from)) if (clear(p)) push((p.y * width + p.x) * 4 + p.dir, 1 + p.off, -1);
    let found = -1;
    let cheapest = 2 ** 30;
    for (let at = 0; at < queue.length && at < cheapest; at += 1) {
      for (const state of queue[at] ?? []) {
        if (best[state] !== at) continue;
        const i = state >> 2;
        const dir = state & 3;
        const previous = back[state]!;
        const goal = goals.get(state);
        // A head straight after a bend is allowed, where rows leave no room for more, but a straight run reads better.
        if (goal !== undefined && previous >= 0 && !held[i]) {
          const total = at + goal + ((previous & 3) === dir ? 0 : 4);
          if (total < cheapest) {
            cheapest = total;
            found = state;
          }
        }
        const x = i % width;
        const y = (i - x) / width;
        for (let next = 0; next < 4; next += 1) {
          if (next === (dir + 2) % 4) continue;
          const turn = next !== dir;
          // No turn on a port's own cell, on another line or on a group's border.
          if (turn && (previous < 0 || held[i] || wall[i])) continue;
          const nx = x + DX[next]!;
          const ny = y + DY[next]!;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          const along = next % 2 === 1 ? ROW : COL;
          if (!free(j) || held[j]! & along || (wall[j] === 2 && along !== ROW) || (wall[j] === 3 && along !== COL)) continue;
          const side = next % 2 === 1 ? width : 1;
          const crowded = (j - side >= 0 && held[j - side]! & along) || (j + side < held.length && held[j + side]! & along);
          const hugging = this.beside[j] ? 3 : 0;
          push(j * 4 + next, at + 1 + (turn ? 4 : 0) + (held[j] ? 10 : 0) + (crowded ? 6 : 0) + hugging + (within && wall[j] ? 12 : 0), state);
        }
      }
    }
    if (found < 0) return undefined;
    const cells: Cell[] = [];
    for (let state = found; state >= 0; state = back[state]!) cells.push({ x: (state >> 2) % width, y: Math.floor((state >> 2) / width) });
    if (within && cells.some((c) => wall[c.y * width + c.x])) this.detours += 1;
    return cells.reverse();
  }

  keep(cells: Cell[], into: [number, number], out: [number, number]): void {
    const path = [{ x: cells[0]!.x - out[0], y: cells[0]!.y - out[1] }, ...cells, { x: cells.at(-1)!.x + into[0], y: cells.at(-1)!.y + into[1] }];
    this.length += cells.length;
    for (let k = 1; k + 1 < path.length; k += 1) {
      const i = path[k]!.y * this.width + path[k]!.x;
      this.hugged += this.beside[i]!;
      const before = path[k - 1]!.y === path[k]!.y ? ROW : COL;
      const after = path[k + 1]!.y === path[k]!.y ? ROW : COL;
      if (this.held[i]) this.crossings += 1;
      this.held[i]! |= before | after | (before !== after || k === 1 || k === path.length - 2 ? FIXED : 0);
      if (before !== after) this.turns += 1;
    }
  }

  /** Where `number` sits on `cells`: in a straight run of the line with nothing beside it that it could be read with. */
  spot(cells: Cell[], number: string): Cell | undefined {
    const { width, held, wall } = this;
    const k = number.length;
    const bare = (x: number, y: number) => {
      const i = y * width + x;
      return !held[i] && !wall[i] && !this.drawn.nodes.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
    };
    const flat: Cell[] = [];
    // Spots with line on both sides, before those that touch the arrowhead.
    const clearOfHead: Cell[] = [];
    const upright: Cell[] = [];
    for (let s = 1; s + 1 < cells.length; s += 1) {
      const { x, y } = cells[s]!;
      const i = y * width + x;
      if (wall[i]) continue;
      const row = cells.slice(s - 1, s + k + 1);
      if (row.length === k + 2 && row.every((c) => c.y === y)) {
        const lo = Math.min(...row.slice(1, -1).map((c) => c.x));
        const inner = Array.from({ length: k }, (_, j) => lo + j);
        if (inner.every((cx) => held[y * width + cx] === ROW && !wall[y * width + cx] && bare(cx, y - 1) && bare(cx, y + 1))) {
          flat.push({ x: lo, y });
          const ends = [cells[s - 1]!, cells[s + k]!];
          if (s + k < cells.length - 1 && ends.every((c) => !wall[c.y * width + c.x])) clearOfHead.push({ x: lo, y });
        }
      }
      // A border right above or below would break the line the digit is read on.
      const column = [cells[s - 1]!, cells[s + 1]!].every((c) => c.x === x && !wall[c.y * width + c.x]);
      // A second digit needs the cell to the right, and a gap after it.
      const room = bare(x - 1, y) && !held[y * width + x - 2] && !held[y * width + x + k + 1] && Array.from({ length: k }, (_, j) => bare(x + 1 + j, y)).every(Boolean);
      if (column && held[i] === COL && room) upright.push({ x, y });
    }
    const spots = [clearOfHead, upright, flat].find((found) => found.length > 0) ?? [];
    return spots[Math.floor(spots.length / 2)];
  }
}

/** Edges routed on one placement, each with its number; undefined when one of them finds no way or no spot. */
function wire(d: Diagram, ends: [number, number][], drawn: Canvas): Routed | undefined {
  const span = ([a, b]: [number, number]) => Math.abs(drawn.nodes[a]!.x - drawn.nodes[b]!.x) / 4 + Math.abs(drawn.nodes[a]!.y - drawn.nodes[b]!.y);
  let order = ends.map((_, i) => i).sort((a, b) => span(ends[a]!) - span(ends[b]!));
  // An edge that finds no way is tried again ahead of the ones that closed it off.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const router = new Router(d, drawn);
    const paths: Cell[][] = [];
    const stuck = order.find((i) => {
      const [a, b] = ends[i]!;
      const cells = router.route(drawn.nodes[a]!, drawn.nodes[b]!);
      if (!cells) return true;
      const step = (from: Cell, to: Cell): [number, number] => [to.x - from.x, to.y - from.y];
      const first = drawn.nodes[a]!;
      const last = cells.at(-1)!;
      const start = cells[0]!;
      const out: [number, number] = start.y < first.y ? [0, -1] : start.y >= first.y + first.h ? [0, 1] : start.x < first.x ? [-1, 0] : [1, 0];
      router.keep(cells, step(cells.at(-2)!, last), out);
      paths[i] = cells;
      return false;
    });
    if (stuck !== undefined) {
      order = [stuck, ...order.filter((i) => i !== stuck)];
      continue;
    }
    const labels: Routed["labels"] = [];
    let spotless: number | undefined;
    for (let i = 0, n = 0; i < ends.length && spotless === undefined; i += 1) {
      if (!d.edges[i]!.label) continue;
      const text = String((n += 1));
      const spot = router.spot(paths[i]!, text);
      if (spot) labels.push({ ...spot, text, edge: i });
      else spotless = i;
    }
    if (spotless !== undefined) {
      order = [spotless, ...order.filter((i) => i !== spotless)];
      continue;
    }
    const edges = paths.map((cells): Route => {
      const [before, last] = [cells.at(-2)!, cells.at(-1)!];
      const head = DIRS.findIndex((_, k) => DX[k] === last.x - before.x && DY[k] === last.y - before.y);
      const points = cells.filter((c, k) => {
        const p = cells[k - 1];
        const q = cells[k + 1];
        return !p || !q || !((p.x === c.x && c.x === q.x) || (p.y === c.y && c.y === q.y));
      });
      return { points, head: DIRS[head]! };
    });
    return { ...drawn, edges, labels, score: router.crossings * 14 + router.turns * 3 + router.length * 0.15 + router.hugged + router.detours * 20 + drawn.height };
  }
  return undefined;
}

/** The numbered list under the drawing, in two columns when both fit. */
function legend(labels: string[], width: number): string[] {
  const entries = labels.map((label, i) => `${String(i + 1).padStart(labels.length > 9 ? 2 : 1)} ${label}`);
  const column = Math.max(0, ...entries.map((e) => visibleWidth(e)));
  if (column * 2 + 3 > width) return entries.flatMap((e) => wrapTextWithAnsi(e, width));
  const half = Math.ceil(entries.length / 2);
  return entries.slice(0, half).map((left, i) => {
    const right = entries[half + i];
    return right === undefined ? left : `${left}${" ".repeat(column - visibleWidth(left) + 3)}${right}`;
  });
}

/** Boxes, numbered arrows and their list within `width` and `rows`; undefined when the diagram cannot be drawn so. */
export function numberedCard(d: Diagram, width: number, rows: number | undefined, paint: Paint): string[] | undefined {
  // A grid spread over a very wide card reads worse, so it is only spread when the diagram needs it.
  return (width > READABLE_W ? draw(d, READABLE_W, rows, paint) : undefined) ?? draw(d, width, rows, paint);
}

function draw(d: Diagram, width: number, rows: number | undefined, paint: Paint): string[] | undefined {
  if (d.nodes.length === 0 || d.nodes.length > MAX_NODES || d.edges.length > MAX_EDGES) return undefined;
  const index = new Map(d.nodes.map((node, i) => [node.id, i]));
  const ends = d.edges.map((e): [number, number] => [index.get(e.from)!, index.get(e.to)!]);
  if (ends.some(([a, b]) => a === b)) return undefined;
  const list = legend(d.edges.flatMap((e) => (e.label ? [e.label] : [])), width);
  const room = rows === undefined ? Infinity : rows - list.length;
  const n = d.nodes.length;

  const placements: Placement[] = [];
  for (let columns = 1; columns <= MAX_COLUMNS; columns += 1) {
    for (let extra = 0; extra < 3; extra += 1) {
      const gridRows = Math.ceil(n / columns) + extra;
      if (gridRows * (BOX_H + MIN_GAP.y) - MIN_GAP.y > room) continue;
      const found = place(d, ends, columns, gridRows, width, room);
      if (found) placements.push(found);
    }
  }
  placements.sort((a, b) => a.cost - b.cost);

  let best: Routed | undefined;
  for (const placement of placements) {
    for (const gap of GAPS) {
      const drawn = canvas(d, placement.at, gap);
      // The margins are trimmed where no edge uses them.
      if (!drawn || drawn.width - 2 * MARGIN.x > width || drawn.height - 2 * MARGIN.y > room) continue;
      const routed = wire(d, ends, drawn);
      if (!routed) continue;
      const used = [...routed.nodes, ...routed.groups.flatMap((g) => g ?? []), ...routed.edges.flatMap((e) => e.points.map((p) => ({ ...p, w: 1, h: 1 })))];
      const across = Math.max(...used.map((r) => r.x + r.w)) - Math.min(...used.map((r) => r.x));
      const down = Math.max(...used.map((r) => r.y + r.h)) - Math.min(...used.map((r) => r.y));
      if (across > width || down > room) continue;
      if (!best || routed.score + placement.cost < best.score) best = { ...routed, score: routed.score + placement.cost };
    }
  }
  if (!best) return undefined;

  const bare: Diagram = { ...d, edges: d.edges.map(({ label: _label, ...edge }) => edge) };
  const layout: Layout = { level: "names", nodes: best.nodes, groups: best.groups, edges: best.edges, width: best.width, height: best.height, origin: { x: 0, y: 0 }, plan: undefined as never };
  const drawing = prepareDrawing(bare, layout);
  drawing.labels = best.labels;
  const view = { x: drawing.left, y: drawing.top, width, height: drawing.height - drawing.top };
  const lines = drawView(bare, drawing, view, {}, paint);
  return [...lines.filter((line) => line.trim() !== ""), ...list.map((line) => paint("muted", line))];
}
