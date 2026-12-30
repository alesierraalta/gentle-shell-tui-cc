import { sessionKey } from "../protocol/sessions.ts";
import type { SessionView } from "../protocol/types.ts";
import { columns, putRow } from "./links.ts";
import { agentKey, spotKey, type MapLayout, type Spot } from "./map.ts";
import { ROLE, type Paint } from "./text.ts";

const UNFOLDS = 340;

/** Compare publications, not layouts: searching, scrolling and folding aren't arrivals. */
export class Arrivals {
  private known?: Set<string>;
  private readonly started = new Map<string, number>();

  observe(sessions: SessionView[], now: number): void {
    const next = new Set<string>();
    for (const session of sessions) {
      const own = sessionKey(session);
      next.add(spotKey(own));
      const repeats = new Map<string, number>();
      for (const { id } of session.subagents) {
        const repeat = repeats.get(id) ?? 0;
        next.add(agentKey(own, id, repeat));
        repeats.set(id, repeat + 1);
      }
    }
    if (this.known) for (const key of next) if (!this.known.has(key)) this.started.set(key, now);
    for (const key of this.started.keys()) if (!next.has(key)) this.started.delete(key);
    this.known = next;
  }

  until(spot: Spot): number | undefined {
    const start = this.started.get(spot.key);
    return start === undefined || spot.folded ? undefined : start + UNFOLDS;
  }

  paint({ lines, spots }: MapLayout, paint: Paint, now: number): void {
    for (const [key, start] of this.started) if (now >= start + UNFOLDS) this.started.delete(key);
    if (!this.started.size) return;
    for (const spot of spots) {
      const end = this.until(spot);
      if (end === undefined) continue;
      const { x, y, width, height } = spot;
      const progress = 1 - (end - now) / UNFOLDS;
      // Run down the side rails, or out along the elbow. Leave passing lights alone.
      const agent = spot.agent !== undefined;
      const count = agent ? 2 : height;
      const head = Math.min(count - 1, Math.floor(progress * (count + 2)));
      const tail = Math.max(0, Math.floor(progress * (count + 2)) - 2);
      for (let i = tail; i <= head; i++) {
        const row = y + (agent ? Number(height > 1) : i);
        const cells = columns(lines[row]!);
        const at = agent ? [x + 2 + i] : [x, x + width - 1];
        const writes: [number, string][] = [];
        for (const col of at) {
          const glyph = cells[col];
          if (glyph && /^[╭╮╰╯│┃┏┓┗┛├─]$/.test(glyph)) writes.push([col, paint.bold(paint.fg(ROLE.chosen, glyph))]);
        }
        if (writes.length) putRow(lines, row, writes);
      }
    }
  }
}
