import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPatch, parseDiagram } from "../../src/diagram/spec.ts";

const errorsOf = (raw: unknown): string[] => {
  const result = parseDiagram(raw);
  assert.equal(result.ok, false, "expected an invalid spec");
  return result.ok ? [] : result.errors;
};

test("rejects invalid specs with errors the agent can act on", () => {
  assert.deepEqual(errorsOf([]), ["spec must be an object with a nodes array"]);
  assert.deepEqual(errorsOf({ nodes: "a" }), ["spec.nodes must be an array"]);
  assert.deepEqual(
    errorsOf({
      groups: [{ id: "g" }, { id: "g" }],
      nodes: [{ label: "x" }, { id: "api", group: "core" }, { id: "api" }],
      edges: [{ from: "api", to: "db" }, { id: "e", from: "api", to: "api" }, { id: "e", from: "api", to: "api" }],
    }),
    [
      'duplicate group id "g"',
      "node 1 has no id",
      'node "api" is in group "core", which is not in groups',
      'duplicate node id "api"',
      'edge 1 ends at "db", which is not a node',
      'duplicate edge id "e"',
    ],
  );
});

test("bounds the spec size and the number of errors", () => {
  const nodes = Array.from({ length: 201 }, (_, i) => ({ id: `n${i}` }));
  assert.deepEqual(errorsOf({ nodes }), ["too many nodes (201, at most 200)"]);
  const edges = Array.from({ length: 30 }, (_, i) => ({ from: "a", to: `x${i}` }));
  assert.equal(errorsOf({ nodes: [{ id: "a" }], edges }).length, 10);
  assert.deepEqual(errorsOf({ nodes: [{ id: "x".repeat(65) }] }), [`node id "${"x".repeat(19)}…" is longer than 64 characters`]);
});

test("fills defaults, assigns edge ids and strips terminal sequences from text", () => {
  const result = parseDiagram({
    direction: "tb",
    nodes: [
      { id: "a", label: "  \u001b[31mRed\u001b[0m\u001b]0;pwned\u0007 API\nv2 ", kind: "spaceship", status: "meh", x: 10 },
      { id: "b", label: "x".repeat(100), kind: "Database", x: 8.4, y: 31.6 },
    ],
    edges: [
      { from: "a", to: "b", style: "weird" },
      { id: "a->b#3", from: "b", to: "a", style: "async" },
      { from: "a", to: "b", label: "" },
    ],
  });
  assert.ok(result.ok);
  const d = result.diagram;
  assert.equal(d.direction, "TB");
  assert.deepEqual(d.nodes[0], { id: "a", label: "Red API v2", kind: "service" });
  assert.equal(d.nodes[1]!.label, `${"x".repeat(79)}…`);
  assert.deepEqual([d.nodes[1]!.kind, d.nodes[1]!.x, d.nodes[1]!.y], ["database", 8, 32]);
  assert.deepEqual(d.edges.map((e) => [e.id, e.style, e.label]), [
    ["a->b", "sync", undefined],
    ["a->b#3", "async", undefined],
    ["a->b#2", "sync", undefined],
  ]);
  assert.deepEqual(parseDiagram(JSON.parse(JSON.stringify(d))), { ok: true, diagram: d });
});

test("a generated edge id between long node ids stays valid when the spec is read back", () => {
  const [a, b] = ["a".repeat(64), "b".repeat(64)];
  const first = parseDiagram({ nodes: [{ id: a }, { id: b }], edges: [{ from: a, to: b }] });
  assert.ok(first.ok);
  assert.deepEqual(parseDiagram(first.diagram), first);
});

test("an update patch upserts, removes and revalidates", () => {
  const base = parseDiagram({ nodes: [{ id: "a" }, { id: "b" }, { id: "c" }], edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }] });
  assert.ok(base.ok);
  const next = applyPatch(base.diagram, {
    nodes: [{ id: "a", label: "Gateway" }, { id: "d", kind: "cache" }],
    edges: [{ from: "a", to: "b", label: "calls" }, { from: "c", to: "d" }],
    remove: { edges: ["b->c"] },
    direction: "TB",
  });
  assert.ok(next.ok);
  assert.deepEqual(next.diagram.nodes.map((n) => [n.id, n.label]), [["a", "Gateway"], ["b", "b"], ["c", "c"], ["d", "d"]]);
  assert.deepEqual(next.diagram.edges.map((e) => [e.id, e.label]), [["a->b", "calls"], ["c->d", undefined]]);
  const removed = applyPatch(base.diagram, { remove: { nodes: ["b"] } });
  assert.ok(removed.ok);
  assert.deepEqual([removed.diagram.nodes.length, removed.diagram.edges.length], [2, 0]);
  assert.equal(next.diagram.direction, "TB");
  const broken = applyPatch(base.diagram, { edges: [{ from: "a", to: "zz" }] });
  assert.deepEqual(broken, { ok: false, errors: ['edge 3 ends at "zz", which is not a node'] });
  assert.deepEqual(applyPatch(base.diagram, { nodes: [{ label: "x" }] }), { ok: false, errors: ["every item in patch.nodes needs an id"] });
});
