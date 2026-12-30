// Diagram spec, ported from Gentle Shell GPUI (MIT): gentle_core::genui::diagram and the `gentle_ui` tool's
// normalize/applyPatch. Same wire format, limits and error messages; text is also stripped of terminal sequences.
import { sanitizeText } from "../shared/sanitize.ts";

export const NODE_KINDS = ["service", "database", "queue", "cache", "client", "external", "storage", "function", "note"] as const;
export const STATUSES = ["planned", "existing", "deprecated", "risk"] as const;
export const EDGE_STYLES = ["sync", "async", "data", "dependency"] as const;
export const COLORS = ["blue", "green", "yellow", "red", "purple", "teal", "pink", "gold", "gray"] as const;
export const LIMITS = { nodes: 200, edges: 400, groups: 50, id: 64, label: 80, text: 1000, errors: 10, listed: 60 } as const;

/** A generated edge id joins two node ids ("<from>-><to>#<n>"), and must stay valid when parsed again. */
const EDGE_ID_MAX = 2 * LIMITS.id + 8;

export type NodeKind = (typeof NODE_KINDS)[number];
export type Status = (typeof STATUSES)[number];
export type EdgeStyle = (typeof EDGE_STYLES)[number];
export type Direction = "LR" | "TB";

export interface CodeRef {
  path: string;
  line?: number;
  endLine?: number;
}

export interface DiagramNode {
  id: string;
  label: string;
  kind: NodeKind;
  group?: string;
  description?: string;
  tech?: string;
  status?: Status;
  /** Pinned position in upstream diagram units (see layout.ts for the cell scale). */
  x?: number;
  y?: number;
  ref?: CodeRef;
  color?: string;
  icon?: string;
}

export interface DiagramEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  style: EdgeStyle;
  color?: string;
}

export interface DiagramGroup {
  id: string;
  label: string;
  description?: string;
  color?: string;
}

export interface Diagram {
  direction: Direction;
  groups: DiagramGroup[];
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

export type Parsed = { ok: true; diagram: Diagram } | { ok: false; errors: string[] };

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

const COLOR_SYNONYMS: Record<string, string> = {
  orange: "yellow", amber: "yellow", violet: "purple", indigo: "purple", cyan: "teal", aqua: "teal",
  magenta: "pink", rose: "pink", grey: "gray", slate: "gray", neutral: "gray",
};

/** Cuts to `max` code points with a trailing "…", like upstream. */
export function cut(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

/** Terminal-safe single-line text: sequences stripped, tabs and newlines folded to spaces, trimmed and cut. */
export function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = sanitizeText(value, max * 4).replace(/\s+/g, " ").trim();
  return text === "" ? undefined : cut(text, max);
}

function color(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim().toLowerCase();
  const mapped = COLOR_SYNONYMS[name] ?? name;
  return (COLORS as readonly string[]).includes(mapped) ? mapped : undefined;
}

function icon(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim().toLowerCase().replace(/[ _]/g, "-");
  return /^[a-z0-9-]{1,40}$/.test(name) ? name : undefined;
}

function codeRef(value: unknown, where: string, fail: (message: string) => void): CodeRef | undefined {
  if (value === undefined || value === null) return undefined;
  let path: unknown;
  let line: unknown;
  let endLine: unknown;
  if (typeof value === "string") {
    const match = /^(.+?):([1-9]\d*)(?:-(\d+))?$/.exec(value.trim());
    [path, line, endLine] = match ? [match[1], Number(match[2]), match[3] === undefined ? undefined : Number(match[3])] : [value, undefined, undefined];
  } else if (isObject(value)) {
    [path, line, endLine] = [value.path, value.line, value.endLine ?? value.end_line];
  } else {
    fail(`${where}: ref must be an object {path, line?, endLine?} or "path:line"`);
    return undefined;
  }
  const text = cleanText(path, LIMITS.text)?.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  if (text === undefined) {
    fail(`${where}: ref needs a path`);
    return undefined;
  }
  if (text.startsWith("/") || /^[A-Za-z]:\//.test(text) || text.split("/").includes("..")) {
    fail(`${where}: ref path "${cut(text, 80)}" is outside the workspace`);
    return undefined;
  }
  const positive = (n: unknown) => (typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined);
  const ref: CodeRef = { path: text };
  if (positive(line) !== undefined) ref.line = positive(line);
  if (ref.line !== undefined && positive(endLine) !== undefined && (endLine as number) >= ref.line) ref.endLine = endLine as number;
  return ref;
}

/** A diagram spec with defaults filled and edge ids assigned, or the readable hard errors. */
export function parseDiagram(raw: unknown): Parsed {
  const errors: string[] = [];
  const fail = (message: string) => {
    if (errors.length < LIMITS.errors) errors.push(message);
  };
  if (!isObject(raw)) return { ok: false, errors: ["spec must be an object with a nodes array"] };
  if (!Array.isArray(raw.nodes)) return { ok: false, errors: ["spec.nodes must be an array"] };
  const list = (key: "groups" | "edges"): unknown[] => {
    const value = raw[key];
    if (value === undefined || value === null) return [];
    if (Array.isArray(value)) return value;
    fail(`spec.${key} must be an array`);
    return [];
  };
  const rawGroups = list("groups");
  const rawEdges = list("edges");
  if (raw.nodes.length > LIMITS.nodes) fail(`too many nodes (${raw.nodes.length}, at most ${LIMITS.nodes})`);
  if (rawEdges.length > LIMITS.edges) fail(`too many edges (${rawEdges.length}, at most ${LIMITS.edges})`);
  if (rawGroups.length > LIMITS.groups) fail(`too many groups (${rawGroups.length}, at most ${LIMITS.groups})`);
  if (errors.length > 0) return { ok: false, errors };
  const idOf = (item: unknown, what: string, index: number): string | undefined => {
    const id = isObject(item) && typeof item.id === "string" ? item.id.trim() : "";
    if (id === "") return void fail(`${what} ${index + 1} has no id`);
    if (id.length > LIMITS.id) return void fail(`${what} id "${cut(cleanText(id, 40) ?? "", 20)}" is longer than ${LIMITS.id} characters`);
    if (cleanText(id, LIMITS.id) !== id) return void fail(`${what} ${index + 1}: id "${cut(cleanText(id, 40) ?? "", 20)}" has control characters or spaces at its ends`);
    return id;
  };

  const groups: DiagramGroup[] = [];
  const groupIds = new Set<string>();
  rawGroups.forEach((item, index) => {
    const id = idOf(item, "group", index);
    if (id === undefined || !isObject(item)) return;
    if (groupIds.has(id)) return fail(`duplicate group id "${id}"`);
    groupIds.add(id);
    groups.push(prune({ id, label: cleanText(item.label, LIMITS.label) ?? id, description: cleanText(item.description, LIMITS.text), color: color(item.color) }));
  });

  const nodes: DiagramNode[] = [];
  const nodeIds = new Set<string>();
  raw.nodes.forEach((item, index) => {
    const id = idOf(item, "node", index);
    if (id === undefined || !isObject(item)) return;
    if (nodeIds.has(id)) return fail(`duplicate node id "${id}"`);
    nodeIds.add(id);
    const group = typeof item.group === "string" && item.group !== "" ? item.group : undefined;
    if (group !== undefined && !groupIds.has(group)) fail(`node "${id}" is in group "${cut(cleanText(group, 40) ?? "", 40)}", which is not in groups`);
    const kind = typeof item.kind === "string" ? item.kind.trim().toLowerCase() : "";
    const status = typeof item.status === "string" ? item.status.trim().toLowerCase() : "";
    const placed = Number.isFinite(item.x) && Number.isFinite(item.y);
    nodes.push(prune({
      id,
      label: cleanText(item.label, LIMITS.label) ?? id,
      kind: (NODE_KINDS as readonly string[]).includes(kind) ? (kind as NodeKind) : "service",
      group,
      description: cleanText(item.description, LIMITS.text),
      tech: cleanText(item.tech, LIMITS.label),
      status: (STATUSES as readonly string[]).includes(status) ? (status as Status) : undefined,
      x: placed ? Math.round(item.x as number) : undefined,
      y: placed ? Math.round(item.y as number) : undefined,
      ref: codeRef(item.ref, `node "${id}"`, fail),
      color: color(item.color),
      icon: icon(item.icon),
    }));
  });

  const edges: DiagramEdge[] = [];
  // Explicit ids first, so a generated one never takes an id a later edge names.
  const edgeIds = new Set(rawEdges.flatMap((e) => (isObject(e) && typeof e.id === "string" && e.id.trim() ? [e.id.trim()] : [])));
  const seenEdges = new Set<string>();
  rawEdges.forEach((item, index) => {
    if (!isObject(item)) return fail(`edge ${index + 1} must be an object`);
    const from = typeof item.from === "string" ? item.from : "";
    const to = typeof item.to === "string" ? item.to : "";
    if (!nodeIds.has(from)) return fail(`edge ${index + 1} starts at "${cut(cleanText(from, 40) ?? "", 40)}", which is not a node`);
    if (!nodeIds.has(to)) return fail(`edge ${index + 1} ends at "${cut(cleanText(to, 40) ?? "", 40)}", which is not a node`);
    let id = typeof item.id === "string" ? item.id.trim() : "";
    if (id === "") {
      id = freshEdgeIdAmong(edgeIds, from, to);
      edgeIds.add(id);
    } else if (id.length > EDGE_ID_MAX || cleanText(id, EDGE_ID_MAX) !== id) {
      return fail(`edge ${index + 1}: id "${cut(cleanText(id, 40) ?? "", 20)}" is not a valid id`);
    }
    if (seenEdges.has(id)) return fail(`duplicate edge id "${id}"`);
    seenEdges.add(id);
    const style = typeof item.style === "string" ? item.style.trim().toLowerCase() : "";
    edges.push(prune({
      id,
      from,
      to,
      label: cleanText(item.label, LIMITS.label),
      style: (EDGE_STYLES as readonly string[]).includes(style) ? (style as EdgeStyle) : "sync",
      color: color(item.color),
    }));
  });

  if (errors.length > 0) return { ok: false, errors };
  const direction: Direction = typeof raw.direction === "string" && raw.direction.trim().toUpperCase() === "TB" ? "TB" : "LR";
  return { ok: true, diagram: { direction, groups, nodes, edges } };
}

/** `spec` with an upstream update patch applied: lists upsert by id (edges also by from+to), null clears a field,
 * `remove: {nodes, edges, groups}` deletes; the result is validated again. */
export function applyPatch(spec: Diagram, patch: unknown): Parsed {
  if (!isObject(patch)) return { ok: false, errors: ["patch must be an object"] };
  const next = JSON.parse(JSON.stringify(spec)) as { direction: string; groups: Json[]; nodes: Json[]; edges: Json[] };
  const ids = (value: unknown) => new Set(Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);
  const items = (key: string): Json[] | string => {
    const value = patch[key];
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || !value.every(isObject)) return `patch.${key} must be an array of objects`;
    return value;
  };
  const remove = isObject(patch.remove) ? patch.remove : {};
  const goneNodes = ids(remove.nodes);
  const goneEdges = ids(remove.edges);
  const goneGroups = ids(remove.groups);
  next.nodes = next.nodes.filter((n) => !goneNodes.has(n.id as string));
  next.edges = next.edges.filter((e) => !goneEdges.has(e.id as string) && !goneNodes.has(e.from as string) && !goneNodes.has(e.to as string));
  next.groups = next.groups.filter((g) => !goneGroups.has(g.id as string));
  for (const node of next.nodes) if (goneGroups.has(node.group as string)) delete node.group;

  for (const key of ["groups", "nodes"] as const) {
    const list = items(key);
    if (typeof list === "string") return { ok: false, errors: [list] };
    for (const item of list) {
      if (typeof item.id !== "string" || item.id.trim() === "") return { ok: false, errors: [`every item in patch.${key} needs an id`] };
      const found = next[key].find((existing) => existing.id === item.id);
      if (found) merge(found, item);
      else next[key].push({ ...item });
    }
  }
  const edgeItems = items("edges");
  if (typeof edgeItems === "string") return { ok: false, errors: [edgeItems] };
  for (const item of edgeItems) {
    const found = typeof item.id === "string" && item.id !== ""
      ? next.edges.find((e) => e.id === item.id)
      : next.edges.find((e) => e.from === item.from && e.to === item.to);
    if (found) merge(found, item);
    else next.edges.push({ ...item });
  }
  if (typeof patch.direction === "string") next.direction = patch.direction;
  return parseDiagram(next);
}

function merge(target: Json, item: Json): void {
  for (const [key, value] of Object.entries(item)) {
    if (key === "id") continue;
    if (value === null) delete target[key];
    else target[key] = value;
  }
}

/** Drops undefined fields so specs compare and serialize like upstream's JSON round trip. */
function prune<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) if (value[key] === undefined) delete value[key];
  return value;
}

function freshEdgeIdAmong(taken: Set<string>, from: string, to: string): string {
  const base = `${from}->${to}`;
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}#${n}`;
  return id;
}

/** `"<from>-><to>"`, or with `#2`, `#3`… appended when taken. */
export function freshEdgeId(d: Diagram, from: string, to: string): string {
  return freshEdgeIdAmong(new Set(d.edges.map((e) => e.id)), from, to);
}

/** Slug of `base` ("New node" → "new-node"), then "-2", "-3"… until no item has it; `fallback` when nothing is left. */
export function freshId(items: { id: string }[], base: string, fallback: string): string {
  let slug = "";
  for (const c of base.toLowerCase()) {
    if (/[\p{L}\p{N}_]/u.test(c)) slug += c;
    else if (slug !== "" && !slug.endsWith("-")) slug += "-";
  }
  // The id limit counts UTF-16 units: cut by them, without splitting a character.
  let short = "";
  for (const c of slug.replace(/-+$/, "")) {
    if (short.length + c.length > LIMITS.id - 4) break;
    short += c;
  }
  slug = short || fallback;
  const taken = new Set(items.map((n) => n.id));
  let id = slug;
  for (let n = 2; taken.has(id); n += 1) id = `${slug}-${n}`;
  return id;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const listed = (label: string, items: string[]) =>
  `${label}: ${items.slice(0, LIMITS.listed).join(", ")}${items.length > LIMITS.listed ? `, … and ${items.length - LIMITS.listed} more` : ""}`;

/** What the model sees of a diagram (upstream `summary`). */
export function summarize(id: string, title: string, version: number, spec: Diagram): string[] {
  const lines = [
    `Diagram "${title}" (${id}, v${version}) is shown to the user ` +
      `(${plural(spec.nodes.length, "node")}, ${plural(spec.edges.length, "edge")}, ${plural(spec.groups.length, "group")}, ${spec.direction}).`,
  ];
  if (spec.groups.length > 0) lines.push(listed("Groups", spec.groups.map((g) => `${g.id} "${g.label}"`)));
  if (spec.nodes.length > 0) lines.push(listed("Nodes", spec.nodes.map((n) => `${n.id} "${n.label}" (${[n.kind, n.group, n.status].filter(Boolean).join(", ")})`)));
  if (spec.edges.length > 0) {
    lines.push(listed("Edges", spec.edges.map((e) => `${e.from} → ${e.to}${e.label ? ` "${e.label}"` : ""}${e.style === "sync" ? "" : ` [${e.style}]`}`)));
  }
  return lines;
}
