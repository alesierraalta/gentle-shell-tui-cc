import { closeSync, constants, lstatSync, openSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { sanitizeText } from "../shared/sanitize.ts";
import type { Diagram, DiagramNode, EdgeStyle, NodeKind, Status } from "./spec.ts";

export const FORMATS = { mermaid: { name: "Mermaid", extension: "mmd" }, text: { name: "text", extension: "txt" }, json: { name: "JSON", extension: "json" } } as const;
export type Format = keyof typeof FORMATS;
/** The longest Mermaid an "add to docs" request carries, as upstream. */
export const MAX_DOCS_TEXT = 60_000;

const SHAPES: Record<NodeKind, [string, string]> = {
  database: ["[(", ")]"], storage: ["[(", ")]"], queue: ["[[", "]]"], cache: ["{{", "}}"],
  client: ["([", "])"], external: [">", "]"], function: ["(", ")"], service: ["[", "]"], note: ["[", "]"],
};
const ARROWS: Record<EdgeStyle, string> = { sync: "-->", async: "-.->", data: "==>", dependency: "--o" };
const CLASSES: [Status, string][] = [["planned", "stroke-dasharray: 5 5"], ["deprecated", "opacity: 0.55"], ["risk", "stroke: #dc2626, stroke-width: 2px"]];

/** Text inside a quoted label. Entity codes keep it from ending the string, opening a `%%{…}%%` directive or a tag. */
const escaped = (text: string) => text.replace(/["#%&<>`|\\]/g, (ch) => `#${ch.charCodeAt(0)};`).replace(/\s+/g, " ");

function ids(prefix: string, raw: string[]): Map<string, string> {
  const used = new Set<string>();
  return new Map(
    raw.map((id) => {
      const base = prefix + id.replace(/[^A-Za-z0-9]/g, "_");
      let candidate = base;
      for (let n = 2; used.has(candidate); n += 1) candidate = `${base}_${n}`;
      used.add(candidate);
      return [id, candidate];
    }),
  );
}

export function mermaid(d: Diagram, title: string): string {
  const nodes = ids("n_", d.nodes.map((n) => n.id));
  const groups = ids("g_", d.groups.map((g) => g.id));
  const line = (node: DiagramNode, indent: string) => {
    const [open, close] = SHAPES[node.kind];
    const tech = node.tech ? `<br/><small>${escaped(node.tech)}</small>` : "";
    return `${indent}${nodes.get(node.id)}${open}"${escaped(node.label)}${tech}"${close}`;
  };
  // A YAML string on one line; `%` written as an escape so no directive is read out of it.
  const out = ["---", `title: ${JSON.stringify(title).replaceAll("%", "\\u0025")}`, "---", `flowchart ${d.direction}`];
  for (const group of d.groups) {
    out.push(`  subgraph ${groups.get(group.id)}["${escaped(group.label)}"]`, ...d.nodes.filter((n) => n.group === group.id).map((n) => line(n, "    ")), "  end");
  }
  out.push(...d.nodes.filter((n) => n.group === undefined).map((n) => line(n, "  ")));
  for (const edge of d.edges) {
    const label = edge.label ? `|"${escaped(edge.label)}"|` : "";
    out.push(`  ${nodes.get(edge.from)} ${ARROWS[edge.style]}${label} ${nodes.get(edge.to)}`);
  }
  for (const [status, style] of CLASSES) {
    const of = d.nodes.filter((n) => n.status === status).map((n) => nodes.get(n.id));
    if (of.length > 0) out.push(`  classDef ${status} ${style}`, `  class ${of.join(",")} ${status}`);
  }
  for (const node of d.nodes) {
    if (node.ref) out.push(`  %% ${nodes.get(node.id)}: ${node.ref.path.replaceAll("%", "%25").replace(/\s+/g, " ")}${node.ref.line === undefined ? "" : `:${node.ref.line}`}`);
  }
  return `${out.join("\n")}\n`;
}

export function fileName(title: string, format: Format): string {
  const slug = [...title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+/, "")].slice(0, 60).join("").replace(/-+$/, "");
  return `${slug || "diagram"}.${FORMATS[format].extension}`;
}

/** Where Save starts: the project's `docs/` when it is a real folder. */
export function defaultPath(root: string, title: string, format: Format): string {
  const docs = lstatSync(join(root, "docs"), { throwIfNoEntry: false })?.isDirectory();
  return docs ? join("docs", fileName(title, format)) : fileName(title, format);
}

export type Target = { ok: true; path: string; exists: boolean } | { ok: false; error: string };

const refused = (why: string): Target => ({ ok: false, error: sanitizeText(why, 1000) });

/** The exact file `input` names inside `root`, refused when it leaves it or any part of it is a symlink. */
export function target(root: string, input: string): Target {
  // Joiners belong to ordinary emoji and Persian words; next to plain letters they would only hide.
  const seen = input.replace(/(?<=[^\x00-\x7f])[\u200c\u200d](?=[^\x00-\x7f])/gu, "");
  if (input.trim() === "" || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(seen)) return refused("not a file name");
  try {
    const base = realpathSync(root);
    const path = resolve(base, input);
    const inside = relative(base, path);
    if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return refused("it is outside the project folder");
    let at = base;
    for (const part of inside.split(sep)) {
      at = join(at, part);
      const found = lstatSync(at, { throwIfNoEntry: false });
      if (found?.isSymbolicLink()) return refused(`${relative(base, at)} is a symlink`);
      if (at === path) {
        if (found && !found.isFile()) return refused(`${basename(at)} is not a file`);
        // Writing into it would change the other names, which may be outside the project.
        if (found && found.nlink > 1) return refused(`${basename(at)} has another hard link`);
        return { ok: true, path, exists: found !== undefined };
      }
      if (!found?.isDirectory()) return refused(`there is no folder ${relative(base, dirname(path))}`);
    }
    return refused("not a file name");
  } catch (error) {
    return refused((error as Error).message);
  }
}

/** Writes `content`, replacing a file only when `overwrite` says so. Returns why it did not. */
export function save(root: string, input: string, content: string, overwrite: boolean): string | undefined {
  const to = target(root, input);
  if (!to.ok) return to.error;
  if (to.exists && !overwrite) return "it already exists";
  try {
    const { O_WRONLY, O_CREAT, O_EXCL, O_TRUNC, O_NOFOLLOW, O_NONBLOCK } = constants;
    const fd = openSync(to.path, O_WRONLY | O_NOFOLLOW | O_NONBLOCK | (overwrite ? O_CREAT | O_TRUNC : O_CREAT | O_EXCL), 0o644);
    try {
      writeFileSync(fd, content);
    } finally {
      closeSync(fd);
    }
    return undefined;
  } catch (error) {
    return sanitizeText((error as Error).message, 1000);
  }
}
