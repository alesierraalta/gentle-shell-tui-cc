import type { Cell, Rect } from "./layout.ts";
import type { Drawing, Role, Stamp } from "./render.ts";

/** Cells inside the frame. */
const INNER = { w: 22, h: 6 };
const SIZE = { w: INNER.w + 2, h: INNER.h + 2 };
/** The smallest canvas that still has room for it. */
const ROOM = { w: 48, h: 14 };

export const fits = (d: Drawing, width: number, height: number) => d.width - d.left <= width && d.height - d.top <= height;

const crosses = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Where it goes on a `width` x `height` canvas: the first corner clear of `avoid`, or nowhere. */
export function place(width: number, height: number, avoid: Rect[]): Rect | undefined {
  if (width < ROOM.w || height < ROOM.h) return undefined;
  const [right, bottom] = [width - SIZE.w, height - SIZE.h];
  return [[right, bottom], [right, 0], [0, bottom], [0, 0]]
    .map(([x, y]) => ({ x: x!, y: y!, ...SIZE }))
    .find((map) => !avoid.some((box) => crosses(map, box)));
}

const scale = (d: Drawing) => ({ x: Math.max(1, d.width - d.left) / INNER.w, y: Math.max(1, d.height - d.top) / INNER.h });

/** The layout cell under the minimap cell `at`, counted from its frame's corner. */
export function worldAt(d: Drawing, at: Cell): Cell {
  const s = scale(d);
  const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max - 1));
  return { x: d.left + (clamp(at.x - 1, INNER.w) + 0.5) * s.x, y: d.top + (clamp(at.y - 1, INNER.h) + 0.5) * s.y };
}

/** The frame, a shade over what the view shows, and a mark per node. */
export function stamp(d: Drawing, ids: string[], view: Rect, at: Rect, selected: string | undefined, skip: Rect[]): Stamp {
  const s = scale(d);
  const cell = (x: number, y: number) => ({
    x: Math.max(0, Math.min(Math.floor((x - d.left) / s.x), INNER.w - 1)),
    y: Math.max(0, Math.min(Math.floor((y - d.top) / s.y), INNER.h - 1)),
  });
  const rows: [string, Role][][] = Array.from({ length: INNER.h }, () => Array.from({ length: INNER.w }, () => [" ", "dim"]));
  const from = cell(view.x, view.y);
  const to = cell(view.x + view.w - 1, view.y + view.h - 1);
  for (let y = from.y; y <= to.y; y += 1) for (let x = from.x; x <= to.x; x += 1) rows[y]![x] = ["░", "dim"];
  d.layout.nodes.forEach((r, i) => {
    const { x, y } = cell(r.x + r.w / 2, r.y + r.h / 2);
    if (ids[i] === selected) rows[y]![x] = ["■", "accent"];
    else if (rows[y]![x]![0] !== "■") rows[y]![x] = ["▪", "muted"];
  });
  const border = (text: string) => [...text].map((ch): [string, Role] => [ch, "borderMuted"]);
  const framed = [
    border(`┌ map ${"─".repeat(INNER.w - 5)}┐`),
    ...rows.map((row) => [...border("│"), ...row, ...border("│")]),
    border(`└${"─".repeat(INNER.w)}┘`),
  ];
  return { x: at.x, y: at.y, rows: framed, skip };
}
