// User edits as discrete changes, ported from Gentle Shell GPUI (MIT) gentle_core::genui::changes: diffed from
// two versions in apply order and described in plain sentences for the agent. The JSON is the upstream wire format.
import { type Boxes, groupBoxes, layoutBoxes, type Rect } from "./layout.ts";
import { applyPatch, type Diagram, type DiagramEdge, type DiagramGroup, type DiagramNode, freshEdgeId } from "./spec.ts";

export type Change = Record<string, unknown> & { op: string };

const NODE_FIELDS = ["label", "kind", "group", "description", "tech", "status"] as const;

/** Changes turning `old` into `next`, in apply order: remove_edge, remove_node, remove_group, add_group,
 * update_group, set_direction, add_node, update_node, move, add_edge, update_edge. */
export function diff(old: Diagram, next: Diagram): Change[] {
  const node = (d: Diagram, id: string) => d.nodes.find((n) => n.id === id);
  const group = (d: Diagram, id: string) => d.groups.find((g) => g.id === id);
  const edge = (d: Diagram, id: string) => d.edges.find((e) => e.id === id);
  const removedNodes = new Set(old.nodes.filter((n) => !node(next, n.id)).map((n) => n.id));
  const removedGroups = new Set(old.groups.filter((g) => !group(next, g.id)).map((g) => g.id));
  // An edge whose endpoints changed is a different connection: remove + add.
  const kept = (e: DiagramEdge) => {
    const n = edge(next, e.id);
    return n && n.from === e.from && n.to === e.to ? n : undefined;
  };
  const changes: Change[] = [];
  for (const e of old.edges) {
    if (!kept(e) && !removedNodes.has(e.from) && !removedNodes.has(e.to)) changes.push({ op: "remove_edge", edge: e.id });
  }
  for (const n of old.nodes) if (removedNodes.has(n.id)) changes.push({ op: "remove_node", node: n.id });
  for (const g of old.groups) if (removedGroups.has(g.id)) changes.push({ op: "remove_group", group: g.id });
  for (const g of next.groups) if (!group(old, g.id)) changes.push({ op: "add_group", group: { ...g } });
  for (const g of next.groups) {
    const o = group(old, g.id);
    if (!o || (o.label === g.label && o.description === g.description)) continue;
    const change: Change = { op: "update_group", group: g.id };
    if (o.label !== g.label) change.label = g.label;
    if (o.description !== g.description) change.description = g.description ?? null;
    changes.push(change);
  }
  if (old.direction !== next.direction) changes.push({ op: "set_direction", direction: next.direction });
  for (const n of next.nodes) if (!node(old, n.id)) changes.push({ op: "add_node", node: { ...n } });
  const moves: Change[] = [];
  for (const n of next.nodes) {
    const o = node(old, n.id);
    if (!o) continue;
    const before: DiagramNode = { ...o, group: o.group !== undefined && removedGroups.has(o.group) ? undefined : o.group };
    const change: Change = { op: "update_node", node: n.id };
    for (const field of NODE_FIELDS) if (before[field] !== n[field]) change[field] = n[field] ?? null;
    if (Object.keys(change).length > 2) changes.push(change);
    // Unpinning can't be expressed; the editor only ever pins.
    if (n.x !== undefined && n.y !== undefined && (o.x !== n.x || o.y !== n.y)) moves.push({ op: "move", node: n.id, x: n.x, y: n.y });
  }
  changes.push(...moves);
  const updates: Change[] = [];
  for (const e of next.edges) {
    const o = edge(old, e.id);
    if (!o || o.from !== e.from || o.to !== e.to) {
      changes.push({ op: "add_edge", edge: { ...e } });
      continue;
    }
    if (o.label === e.label && o.style === e.style) continue;
    const change: Change = { op: "update_edge", edge: e.id };
    if (o.label !== e.label) change.label = e.label ?? null;
    if (o.style !== e.style) change.style = e.style;
    updates.push(change);
  }
  changes.push(...updates);
  return changes;
}

/** One change applied to `onto`; undefined when the part it edits is gone, or the part it adds is taken. */
function applyChange({ op, ...rest }: Change, onto: Diagram): Diagram | undefined {
  const has = (items: { id: string }[], id: unknown) => items.some((item) => item.id === id);
  const patched = (patch: Record<string, unknown>) => {
    const result = applyPatch(onto, patch);
    return result.ok ? result.diagram : undefined;
  };
  switch (op) {
    case "remove_node":
      return patched({ remove: { nodes: [rest.node] } });
    case "remove_edge":
      return patched({ remove: { edges: [rest.edge] } });
    case "remove_group":
      return patched({ remove: { groups: [rest.group] } });
    case "set_direction":
      return patched({ direction: rest.direction });
    case "add_group":
      return has(onto.groups, (rest.group as DiagramGroup).id) ? undefined : patched({ groups: [rest.group] });
    case "add_node":
      return has(onto.nodes, (rest.node as DiagramNode).id) ? undefined : patched({ nodes: [rest.node] });
    case "add_edge": {
      const e = rest.edge as DiagramEdge;
      return patched({ edges: [has(onto.edges, e.id) ? { ...e, id: freshEdgeId(onto, e.from, e.to) } : e] });
    }
    case "update_node":
    case "move": {
      const { node: id, ...fields } = rest;
      return has(onto.nodes, id) ? patched({ nodes: [{ id, ...fields }] }) : undefined;
    }
    case "update_group": {
      const { group: id, ...fields } = rest;
      return has(onto.groups, id) ? patched({ groups: [{ id, ...fields }] }) : undefined;
    }
    case "update_edge": {
      const { edge: id, ...fields } = rest;
      return has(onto.edges, id) ? patched({ edges: [{ id, ...fields }] }) : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * The diagram with each dropped node in the group it landed in, judged by the group boxes from before the move:
 * another group's box wins over its own, and a group's only member stays in it when dropped outside.
 */
export function regroup(moved: Diagram, ids: Iterable<string>, before: Boxes, after: Boxes): Diagram {
  const frames = groupBoxes(moved, before.nodes);
  let next = moved;
  for (const id of ids) {
    const i = next.nodes.findIndex((n) => n.id === id);
    const node = next.nodes[i];
    if (!node) continue;
    const box = after.nodes[i]!;
    // Both sides in pin cells: a pin past the left or top edge shifts the whole canvas.
    const x = box.x + box.w / 2 - after.origin.x + before.origin.x;
    const y = box.y + box.h / 2 - after.origin.y + before.origin.y;
    const inside = next.groups.filter((_, g) => {
      const r = frames[g];
      return r !== undefined && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
    });
    const current = node.group;
    const target = inside.findLast((g) => g.id !== current)?.id ?? inside.find((g) => g.id === current)?.id;
    if (target === current || (target === undefined && !next.nodes.some((n) => n !== node && n.group === current))) continue;
    const { group: _left, ...rest } = node;
    next = { ...next, nodes: next.nodes.map((n) => (n === node ? (target === undefined ? rest : { ...node, group: target }) : n)) };
  }
  return next;
}

/** The editor's changes since `base` applied to a newer version of the diagram; `misfits` are those that no longer apply. */
export function rebase(changes: Change[], onto: Diagram, base: Diagram): { diagram: Diagram; misfits: Change[] } {
  let diagram = onto;
  const misfits: Change[] = [];
  // Parts of the user whose id the agent took: what hangs from them must not end up on the agent's.
  const lost = { nodes: new Set<unknown>(), groups: new Set<unknown>() };
  const count = (d: Diagram, e: DiagramEdge) => d.edges.filter((o) => o.from === e.from && o.to === e.to).length;
  const agreed = new Map<string, number>();
  for (const change of changes) {
    const node = change.op === "add_node" ? (change.node as DiagramNode) : undefined;
    const edge = change.op === "add_edge" ? (change.edge as DiagramEdge) : undefined;
    if (edge) {
      // A connection the agent added meanwhile stays as the agent drew it.
      const key = JSON.stringify([edge.from, edge.to]);
      const used = agreed.get(key) ?? 0;
      if (used < count(onto, edge) - count(base, edge)) { agreed.set(key, used + 1); continue; }
    }
    const theirs = change.op === "remove_edge" ? onto.edges.find((e) => e.id === change.edge) : undefined;
    const mine = theirs && base.edges.find((e) => e.id === theirs.id);
    const stray = (mine && (mine.from !== theirs.from || mine.to !== theirs.to))
      || (edge ? lost.nodes.has(edge.from) || lost.nodes.has(edge.to) : lost.groups.has(node ? node.group : change.op === "update_node" ? change.group : undefined));
    const next = stray ? undefined : applyChange(change, diagram);
    if (next) { diagram = next; continue; }
    misfits.push(change);
    if (node) lost.nodes.add(node.id);
    if (change.op === "add_group") lost.groups.add((change.group as DiagramGroup).id);
  }
  return { diagram, misfits };
}

/** One sentence about `change`, using labels rather than ids. */
export function describe(change: Change, before: Diagram, after: Diagram): string {
  const label = (id: string) => (after.nodes.find((n) => n.id === id) ?? before.nodes.find((n) => n.id === id))?.label ?? id;
  const groupLabel = (d: Diagram, id: string) => d.groups.find((g) => g.id === id)?.label ?? id;
  const connection = (id: string) => {
    const e = after.edges.find((x) => x.id === id) ?? before.edges.find((x) => x.id === id);
    return e ? `${label(e.from)} → ${label(e.to)}` : id;
  };
  const id = (key: string) => String(change[key]);
  switch (change.op) {
    case "move": {
      const other = nearest(after, id("node"));
      return other ? `moved ${label(id("node"))} next to ${other}` : `moved ${label(id("node"))}`;
    }
    case "update_node": {
      const name = label(id("node"));
      const parts: string[] = [];
      if ("label" in change) parts.push(`renamed ${before.nodes.find((n) => n.id === id("node"))?.label ?? id("node")} to ${change.label}`);
      if ("kind" in change) parts.push(`changed ${name}'s kind to ${change.kind}`);
      if ("status" in change) parts.push(change.status === null ? `cleared ${name}'s status` : `set ${name}'s status to ${change.status}`);
      if ("description" in change) parts.push(change.description === null ? `cleared ${name}'s description` : `updated ${name}'s description`);
      if ("tech" in change) parts.push(change.tech === null ? `cleared ${name}'s tech` : `updated ${name}'s tech to ${change.tech}`);
      if ("group" in change) {
        const old = before.nodes.find((n) => n.id === id("node"))?.group;
        parts.push(change.group === null ? (old ? `took ${name} out of ${groupLabel(before, old)}` : `took ${name} out of its group`) : `moved ${name} into ${groupLabel(after, String(change.group))}`);
      }
      return parts.length > 0 ? parts.join(", ") : `updated ${name}`;
    }
    case "add_node": {
      const n = change.node as DiagramNode;
      return `added ${n.label} (${n.kind})`;
    }
    case "remove_node": {
      const count = before.edges.filter((e) => e.from === id("node") || e.to === id("node")).length;
      const name = label(id("node"));
      return count === 0 ? `removed ${name}` : `removed ${name} (and its ${count} connection${count === 1 ? "" : "s"})`;
    }
    case "add_edge": {
      const e = change.edge as DiagramEdge;
      return `connected ${label(e.from)} → ${label(e.to)}${e.label ? ` (label: ${e.label})` : ""}`;
    }
    case "update_edge": {
      const link = connection(id("edge"));
      const parts: string[] = [];
      if ("label" in change) parts.push(change.label === null ? `removed the label of ${link}` : `relabeled ${link} to “${change.label}”`);
      if ("style" in change) parts.push(`made ${link} ${change.style}`);
      return parts.length > 0 ? parts.join(", ") : `updated ${link}`;
    }
    case "remove_edge":
      return `disconnected ${connection(id("edge"))}`;
    case "add_group":
      return `created the group ${(change.group as DiagramGroup).label}`;
    case "update_group": {
      const old = groupLabel(before, id("group"));
      const name = typeof change.label === "string" ? change.label : old;
      const parts: string[] = [];
      if ("label" in change) parts.push(`renamed the group ${old} to ${change.label}`);
      if ("description" in change) parts.push(change.description === null ? `cleared the description of ${name}` : `updated the description of ${name}`);
      return parts.length > 0 ? parts.join(", ") : `updated the group ${name}`;
    }
    case "remove_group": {
      const name = groupLabel(before, id("group"));
      const members = before.nodes.filter((n) => n.group === id("group")).length;
      if (members === 0) return `removed the group ${name}`;
      return members === 1 ? `removed the group ${name} (its 1 node is now ungrouped)` : `removed the group ${name} (its ${members} nodes are now ungrouped)`;
    }
    case "set_direction":
      return change.direction === "TB" ? "laid the diagram out top to bottom" : "laid the diagram out left to right";
    default:
      return `changed the diagram`;
  }
}

/** Every move sentence of one change list asks for the same boxes, so the last answer is kept. */
let lastBoxes: { d: Diagram; boxes: Rect[] } | undefined;
function nodeBoxes(d: Diagram): Rect[] {
  if (lastBoxes?.d !== d) lastBoxes = { d, boxes: layoutBoxes(d, "full").nodes };
  return lastBoxes.boxes;
}

/** The label of the other node whose box center is nearest to `id`'s. */
function nearest(d: Diagram, id: string): string | undefined {
  const i = d.nodes.findIndex((n) => n.id === id);
  if (i < 0 || d.nodes.length < 2) return undefined;
  const boxes = nodeBoxes(d);
  const center = (k: number) => ({ x: boxes[k]!.x + boxes[k]!.w / 2, y: (boxes[k]!.y + boxes[k]!.h / 2) * 2 });
  const c = center(i);
  let best = -1;
  let bestDistance = Infinity;
  boxes.forEach((_, k) => {
    if (k === i) return;
    const o = center(k);
    const distance = Math.hypot(o.x - c.x, o.y - c.y);
    if (distance < bestDistance) [best, bestDistance] = [k, distance];
  });
  return d.nodes[best]?.label;
}

export function summarize(old: Diagram, next: Diagram): { changes: Change[]; summary: string[] } {
  const changes = diff(old, next);
  return { changes, summary: changes.map((c) => describe(c, old, next)) };
}

/** Ids of what `changes` added or changed. */
export interface Touched {
  nodes: Set<string>;
  edges: Set<string>;
  groups: Set<string>;
}

export function touched(changes: Change[], into: Touched = { nodes: new Set(), edges: new Set(), groups: new Set() }): Touched {
  for (const change of changes) {
    const [verb, kind] = change.op.split("_") as [string, "node" | "edge" | "group" | undefined];
    if (change.op === "move") into.nodes.add(change.node as string);
    else if (verb === "add") into[`${kind!}s`].add((change[kind!] as { id: string }).id);
    else if (verb === "update") into[`${kind!}s`].add(change[kind!] as string);
  }
  return into;
}
