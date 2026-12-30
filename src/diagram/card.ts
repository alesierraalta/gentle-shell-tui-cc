// The diagram as a conversation card shows it: whole at the width given, as boxes when a drawing fits and as an outline when none does.
import { stripVTControlCharacters } from "node:util";
import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { descriptionLines, type Level, layoutDiagram, nodeMarks, nodeTitle } from "./layout.ts";
import { numberedCard } from "./numbered.ts";
import { type Drawing, drawView, type Paint, prepareDrawing } from "./render.ts";
import type { Diagram } from "./spec.ts";

export interface CardOptions {
  width: number;
  /** Undefined shows everything. */
  rows?: number;
  paint?: Paint;
}

/** Cells the smallest box takes: more nodes than the card has room for need no layout to know they do not fit. */
const BOX_CELLS = 24;
const UNBOUNDED_ROWS = 200;

export function cardBody(d: Diagram, { width, rows, paint = (_role, text) => text }: CardOptions): string[] {
  return drawing(d, width, rows, paint) ?? numberedCard(d, width, rows, paint) ?? outline(d, width, rows, paint);
}

/** The first form that holds every box and every name; the user's pins count only while they keep it that way. */
function drawing(d: Diagram, width: number, rows: number | undefined, paint: Paint): string[] | undefined {
  if (d.nodes.length * BOX_CELLS > width * (rows ?? UNBOUNDED_ROWS)) return undefined;
  const pinned = d.nodes.some((node) => node.x !== undefined && node.y !== undefined);
  const free: Diagram = pinned ? { ...d, nodes: d.nodes.map(({ x: _x, y: _y, ...node }) => node) } : d;
  const turned: Diagram = { ...free, direction: d.direction === "LR" ? "TB" : "LR" };
  for (const level of ["full", "names"] satisfies Level[]) {
    for (const spec of pinned ? [d, free, turned] : [free, turned]) {
      const layout = layoutDiagram(spec, level);
      const drawn = prepareDrawing(spec, layout);
      const height = drawn.height - drawn.top;
      if (drawn.width - drawn.left > width || (rows !== undefined && height > rows)) continue;
      const cutBox = spec.nodes.some((node, i) => {
        const marks = visibleWidth(nodeMarks(node));
        return visibleWidth(nodeTitle(node)) > layout.nodes[i]!.w - 4 - (marks && marks + 1);
      });
      const cutGroup = layout.groups.some((box, g) => box && !drawn.titles.some((t) => t.group === g && t.text.trim() === spec.groups[g]!.label.trim()));
      const dropped = drawn.labels.length < spec.edges.filter((e) => e.label).length;
      // A description ending in an ellipsis of the box's making means this much detail does not fit.
      const cutText = level === "full" && spec.nodes.some((node, i) => {
        const shown = descriptionLines(node, layout.nodes[i]!.w - 4).at(-1);
        return shown?.endsWith("…") && !node.description!.endsWith("…");
      });
      if (cutBox || cutGroup || cutText || dropped || unclearLabel(drawn)) continue;
      const lines = drawView(spec, drawn, { x: drawn.left, y: drawn.top, width, height }, {}, paint);
      const blank = lines.map((line) => stripVTControlCharacters(line).trim() === "");
      // Far pins leave a canvas of empty rows between boxes.
      if (spec === d && pinned && blank.some((is, i) => is && blank[i + 1] && blank[i + 2] && blank.slice(i).includes(false))) continue;
      return lines.slice(blank.indexOf(false), blank.lastIndexOf(false) + 1);
    }
  }
  return undefined;
}

/** Whether a label has another edge's line right beside it, so that it could be read as that edge's. */
function unclearLabel({ layout, labels }: Drawing): boolean {
  return labels.some((label) => {
    const lo = label.x - 4;
    const hi = label.x + visibleWidth(label.text) + 3;
    return layout.edges.some((route, i) => i !== label.edge && route.points.slice(1).some((b, k) => {
      const a = route.points[k]!;
      return Math.min(a.y, b.y) <= label.y && label.y <= Math.max(a.y, b.y) && Math.min(a.x, b.x) <= hi && lo <= Math.max(a.x, b.x);
    }));
  });
}

/** Groups, their nodes and who sends what to whom, wrapped rather than cut. */
function outline(d: Diagram, width: number, rows: number | undefined, paint: Paint): string[] {
  const out: string[] = [];
  const add = (role: Parameters<Paint>[0], indent: number, text: string) => {
    wrapTextWithAnsi(text, Math.max(1, width - indent - 2)).forEach((line, i) => {
      const pad = " ".repeat(Math.min(indent + (i && 2), Math.max(0, width - visibleWidth(line))));
      out.push(pad + paint(role, line));
    });
  };
  const name = (node: Diagram["nodes"][number]) => (node.status ? `${node.label} (${node.status})` : node.label);
  const grouped = new Set(d.groups.map((g) => g.id));
  for (const node of d.nodes) if (node.group === undefined || !grouped.has(node.group)) add("text", 0, name(node));
  for (const group of d.groups) {
    const members = d.nodes.filter((node) => node.group === group.id);
    if (members.length === 0) continue;
    add("accent", 0, group.label);
    for (const node of members) add("text", 2, name(node));
  }
  const labels = new Map(d.nodes.map((node) => [node.id, node.label]));
  if (d.edges.length > 0) add("dim", 0, "Flows");
  for (const e of d.edges) add("muted", 2, `${labels.get(e.from)} → ${labels.get(e.to)}${e.label ? `: ${e.label}` : ""}`);
  if (rows === undefined || out.length <= rows) return out;
  const rest = out.length - rows + 1;
  return [...out.slice(0, rows - 1), paint("dim", wrapTextWithAnsi(`… ${rest} more lines`, width)[0]!)];
}
