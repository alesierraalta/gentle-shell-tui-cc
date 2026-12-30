import assert from "node:assert/strict";
import { test } from "node:test";
import { diff, rebase } from "../../src/diagram/changes.ts";
import { applyPatch, type Diagram, freshId, parseDiagram } from "../../src/diagram/spec.ts";

const parse = (raw: unknown): Diagram => {
  const result = parseDiagram(raw);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.diagram;
};
const patched = (d: Diagram, patch: unknown): Diagram => {
  const result = applyPatch(d, patch);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.diagram;
};
/** The rebased diagram, whatever shape the result takes around it. */
const moved = (old: Diagram, next: Diagram, onto: Diagram): Diagram => {
  const result = rebase(diff(old, next), onto, old) as { diagram?: Diagram };
  assert.ok(result.diagram, JSON.stringify(result));
  return result.diagram;
};

const BASE = parse({
  groups: [{ id: "g", label: "Old" }, { id: "h", label: "Gone" }],
  nodes: [{ id: "a", label: "A", group: "g" }, { id: "b", label: "B", group: "h" }],
  edges: [{ from: "a", to: "b", label: "reads" }],
});
const AGENT = patched(BASE, { nodes: [{ id: "q", label: "Queue" }] });

test("a changed edge label and style survive a rebase", () => {
  const next = patched(BASE, { edges: [{ id: "a->b", label: null, style: "data" }] });
  const edge = moved(BASE, next, AGENT).edges[0]!;
  assert.deepEqual([edge.label, edge.style], [undefined, "data"]);
});

test("a renamed and a removed group survive a rebase", () => {
  const next = patched(BASE, { groups: [{ id: "g", label: "New" }], remove: { groups: ["h"] } });
  const out = moved(BASE, next, AGENT);
  assert.deepEqual(out.groups.map((g) => g.label), ["New"]);
  assert.equal(out.nodes[1]!.group, undefined);
});

test("an edge the agent added too keeps the agent's version", () => {
  const next = patched(BASE, { edges: [{ from: "b", to: "a" }] });
  const agent = patched(BASE, { edges: [{ from: "b", to: "a", style: "async" }] });
  assert.deepEqual(moved(BASE, next, agent).edges.map((e) => e.style), ["sync", "async"]);
});

test("a generated id stays within the id limit for characters outside the basic plane", () => {
  const id = freshId([], "\u{1D400}".repeat(33), "node");
  assert.ok(parseDiagram({ nodes: [{ id, label: "x" }] }).ok, `${id.length} units`);
});

const pair = { nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }], edges: [{ id: "a->b", from: "a", to: "b", label: "reads" }] };

test("a second connection between two nodes survives a rebase", () => {
  const old = parse(pair);
  const next = patched(old, { edges: [{ id: "a->b#2", from: "a", to: "b" }] });
  assert.equal(moved(old, next, patched(old, { nodes: [{ id: "a", label: "Renamed" }] })).edges.length, 2);
  // The agent drew one of the two the user added: the other is still the user's.
  const two = patched(next, { edges: [{ id: "a->b#3", from: "a", to: "b" }] });
  assert.equal(moved(old, two, patched(old, { edges: [{ id: "theirs", from: "a", to: "b" }] })).edges.length, 3);
});

test("what the user tied to a part whose id the agent took is a conflict, never tied to the agent's part", () => {
  const old = parse({ nodes: [{ id: "api", label: "API" }, { id: "db", label: "DB" }] });
  const next = patched(old, { nodes: [{ id: "cache", label: "Cache" }, { id: "db", group: "g" }], groups: [{ id: "g", label: "Trusted" }], edges: [{ from: "cache", to: "api" }] });
  const onto = patched(old, { nodes: [{ id: "cache", label: "Payments vendor" }], groups: [{ id: "g", label: "Public internet" }] });
  const { diagram, misfits } = rebase(diff(old, next), onto, old);
  assert.deepEqual(diagram, onto);
  assert.deepEqual(misfits.map((change) => change.op).sort(), ["add_edge", "add_group", "add_node", "update_node"]);
});

test("a removed edge whose id the agent gave to another connection is a conflict, and that one stays", () => {
  const old = parse({ nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "c", label: "C" }], edges: [{ id: "e1", from: "a", to: "b" }] });
  const onto = parse({ nodes: old.nodes, edges: [{ id: "e1", from: "b", to: "c" }] });
  const { diagram, misfits } = rebase(diff(old, patched(old, { remove: { edges: ["e1"] } })), onto, old);
  assert.equal(diagram.edges.length, 1);
  assert.equal(misfits.length, 1);
});
