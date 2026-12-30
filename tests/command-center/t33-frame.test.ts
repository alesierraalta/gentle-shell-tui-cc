// T33: writing a row's cells at once must look exactly like writing them one at a time.
import assert from "node:assert/strict";
import { test } from "node:test";
import { put, putRow } from "../../src/command-center/links.ts";

/** Every cell with the style it is drawn in. */
function cells(line: string): string[] {
  const out: string[] = [];
  let fg = "", bg = "", bold = "";
  for (const [, code, char] of line.matchAll(/\x1b\[([0-9;]*)m|([^\x1b])/gu)) {
    if (char !== undefined) out.push(`${char} ${fg}/${bg}/${bold}`);
    else if (code === "0" || code === "") fg = bg = bold = "";
    else if (code === "39") fg = "";
    else if (code === "49") bg = "";
    else if (code === "1") bold = "b";
    else if (code === "22") bold = "";
    else if (code!.startsWith("38")) fg = code!;
    else if (code!.startsWith("48")) bg = code!;
  }
  return out;
}

const fg = (n: number, text: string) => `\x1b[38;5;${n}m${text}\x1b[39m`;
const bg = (n: number, text: string) => `\x1b[48;5;${n}m${text}\x1b[49m`;
const LINE = `${fg(1, "│")} ${bg(236, `\x1b[1mcard\x1b[22m ${fg(2, "working")}  界 `)} ${fg(3, "│")}`;

test("10 a row written at once has every cell and style of one written write by write", () => {
  const cases: Array<Array<[number, string]>> = [
    [[0, fg(9, "●")]],
    [[3, bg(24, fg(9, "─┼─"))], [8, fg(8, "│")]],
    [[3, fg(9, "────────")], [5, fg(7, " hi ")], [10, fg(6, "▸")]],
    [[12, fg(9, "x")], [18, fg(9, "y")]],
    [[14, fg(9, "·")], [3, fg(9, "·")]],
    [[1, fg(9, "a")], [13, fg(9, "b")]],
  ];
  for (const writes of cases) {
    const one = [LINE], all = [LINE];
    for (const [x, text] of writes) put(one, { x, y: 0 }, text);
    putRow(all, 0, writes);
    assert.deepEqual(cells(all[0]!), cells(one[0]!), JSON.stringify(writes));
  }
});

// Writing one by one, a background closed just before the next cell was open again on it.
test("10 the background of one write does not reach the next cell", () => {
  const all = [LINE];
  putRow(all, 0, [[3, bg(24, fg(9, "─┼─"))], [6, fg(8, "│")]]);
  assert.equal(cells(all[0]!)[6], "│ 38;5;8/48;5;236/b");
});
