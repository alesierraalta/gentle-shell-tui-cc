import assert from "node:assert/strict";
import { type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { parseDiagram } from "../../src/diagram/spec.ts";
import { DiagramView, type Surface, type ViewOptions } from "../../src/diagram/view.ts";

export const KEY = { up: "\u001b[A", down: "\u001b[B", right: "\u001b[C", left: "\u001b[D", enter: "\r", esc: "\u001b", backspace: "\u007f" };

export function open(raw: unknown, options: Partial<ViewOptions> = {}, size = { width: 120, height: 30 }) {
  const parsed = parseDiagram(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const surface: Surface = { id: "arch", title: "Architecture", version: 1, spec: parsed.diagram };
  const closed: (string | undefined)[] = [];
  const view = new DiagramView({
    surface,
    theme: { fg: (_role: string, text: string) => text, bold: (text: string) => text },
    keybindings: { matches: (data, id) => (id === "tui.select.cancel" ? data === KEY.esc : id === "tui.select.confirm" ? data === KEY.enter : false) },
    mouse: true,
    rows: () => size.height,
    requestRender: () => {},
    done: (reference) => closed.push(reference),
    send: (sent) => ({ ok: true, surface: { ...surface, version: sent.baseVersion + 1, spec: sent.spec } }),
    ...options,
  });
  const lines = () => view.render(size.width);
  const screen = () => lines().join("\n");
  const find = (text: string) => {
    const all = lines();
    const y = all.findIndex((l) => l.includes(text));
    assert.ok(y >= 0, `${text} is on screen:\n${all.join("\n")}`);
    return { x: visibleWidth(all[y]!.slice(0, all[y]!.indexOf(text))), y };
  };
  const mouse = (type: TuiMouseEvent["type"], at: { x: number; y: number }, extra: Partial<TuiMouseEvent> = {}) =>
    view.handleMouse({ type, button: "left", ...at, screenX: at.x, screenY: at.y, ...size, shift: false, alt: false, ctrl: false, ...extra });
  const click = (text: string) => {
    const at = find(text);
    mouse("press", at);
    mouse("release", at);
    mouse("click", at);
  };
  const press = (...keys: string[]) => keys.forEach((k) => view.handleInput(k));
  const spec = parsed.diagram;
  return { view, surface, spec, closed, lines, screen, find, mouse, click, press };
}

export const SPEC = {
  nodes: [{ id: "web", label: "Web", kind: "client" }, { id: "api", label: "API" }, { id: "db", label: "DB", kind: "database" }],
  edges: [{ from: "web", to: "api" }, { from: "api", to: "db", label: "reads" }],
};
