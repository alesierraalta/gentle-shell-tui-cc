#!/usr/bin/env python3
"""Convert a tmux capture-pane -e -p ANSI snapshot to a self-contained HTML page.

Preserves exact monospace cell dimensions so box-drawing characters join without
gaps and wide (East Asian / emoji) characters keep their 2-cell width.
"""
import html
import re
import sys
import unicodedata

# Standard 16-color xterm-256 palette (dark theme, crisp contrast)
ANSI_16 = [
    "#111318", "#e06c75", "#98c379", "#e5c07b",
    "#61afef", "#c678dd", "#56b6c2", "#dcdfe4",
    "#5c6370", "#ff7b84", "#b0e088", "#ffd48a",
    "#7ec0ff", "#d892f0", "#6dd1de", "#f4f6fa",
]
DEFAULT_FG = "#dcdfe4"
DEFAULT_BG = "#111318"

CUBE = [0, 95, 135, 175, 215, 255]

def xterm_256(n: int) -> str:
    if n < 0:
        return DEFAULT_FG
    if n < 16:
        return ANSI_16[n]
    if n < 232:
        i = n - 16
        r, g, b = CUBE[(i // 36) % 6], CUBE[(i // 6) % 6], CUBE[i % 6]
        return f"#{r:02x}{g:02x}{b:02x}"
    v = 8 + (n - 232) * 10
    return f"#{v:02x}{v:02x}{v:02x}"

SGR_RE = re.compile(r"\x1b\[([0-9;]*)m")
CSI_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
OSC_RE = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")

def char_width(ch: str) -> int:
    if unicodedata.combining(ch):
        return 0
    if unicodedata.east_asian_width(ch) in ("W", "F"):
        return 2
    return 1

def parse_line(line: str, cols: int):
    fg = None
    bg = None
    bold = dim = italic = underline = strike = inverse = False
    pos = 0
    cells = []

    def cur_style():
        f = fg if fg is not None else DEFAULT_FG
        b = bg if bg is not None else DEFAULT_BG
        if inverse:
            f, b = b, f
        return (f, b, bold, dim, italic, underline, strike)

    for m in SGR_RE.finditer(line):
        chunk = line[pos:m.start()]
        chunk = OSC_RE.sub("", chunk)
        chunk = CSI_RE.sub("", chunk)
        for ch in chunk:
            if ch == "\r":
                continue
            w = char_width(ch)
            if w == 0:
                continue
            cells.append((ch, w, cur_style()))
        pos = m.end()

        params = m.group(1)
        codes = [int(x) if x else 0 for x in params.split(";")] if params else [0]
        i = 0
        while i < len(codes):
            c = codes[i]
            if c == 0:
                fg = bg = None
                bold = dim = italic = underline = strike = inverse = False
            elif c == 1:
                bold = True
            elif c == 2:
                dim = True
            elif c == 3:
                italic = True
            elif c == 4:
                underline = True
            elif c == 7:
                inverse = True
            elif c == 9:
                strike = True
            elif c == 22:
                bold = dim = False
            elif c == 23:
                italic = False
            elif c == 24:
                underline = False
            elif c == 27:
                inverse = False
            elif c == 29:
                strike = False
            elif 30 <= c <= 37:
                fg = ANSI_16[c - 30]
            elif c == 39:
                fg = None
            elif 40 <= c <= 47:
                bg = ANSI_16[c - 40]
            elif c == 49:
                bg = None
            elif 90 <= c <= 97:
                fg = ANSI_16[c - 90 + 8]
            elif 100 <= c <= 107:
                bg = ANSI_16[c - 100 + 8]
            elif c in (38, 48) and i + 1 < len(codes):
                is_fg = (c == 38)
                mode = codes[i + 1]
                if mode == 5 and i + 2 < len(codes):
                    color = xterm_256(codes[i + 2])
                    if is_fg:
                        fg = color
                    else:
                        bg = color
                    i += 2
                elif mode == 2 and i + 4 < len(codes):
                    r, g, b = codes[i + 2], codes[i + 3], codes[i + 4]
                    color = f"#{r:02x}{g:02x}{b:02x}"
                    if is_fg:
                        fg = color
                    else:
                        bg = color
                    i += 4
            i += 1

    tail = OSC_RE.sub("", line[pos:])
    tail = CSI_RE.sub("", tail)
    for ch in tail:
        if ch == "\r":
            continue
        w = char_width(ch)
        if w == 0:
            continue
        cells.append((ch, w, cur_style()))

    # Measure used width and pad to cols
    used = sum(w for _, w, _ in cells)
    if used < cols:
        st = (DEFAULT_FG, DEFAULT_BG, False, False, False, False, False)
        cells.extend((" ", 1, st) for _ in range(cols - used))
    return cells

# Box-drawing characters rendered as exact cell-filling SVGs so horizontal/vertical
# lines and corners join seamlessly with zero gaps at any scale.
BOX_CHARS = {
    "─": '<line x1="0" y1="8" x2="10" y2="8"/>',
    "━": '<line x1="0" y1="8" x2="10" y2="8" stroke-width="2.2"/>',
    "│": '<line x1="5" y1="0" x2="5" y2="16"/>',
    "┃": '<line x1="5" y1="0" x2="5" y2="16" stroke-width="2.2"/>',
    "┌": '<path d="M5,16 L5,8 L10,8"/>',
    "┐": '<path d="M0,8 L5,8 L5,16"/>',
    "└": '<path d="M5,0 L5,8 L10,8"/>',
    "┘": '<path d="M0,8 L5,8 L5,0"/>',
    "╭": '<path d="M5,16 Q5,8 10,8"/>',
    "╮": '<path d="M0,8 Q5,8 5,16"/>',
    "╰": '<path d="M5,0 Q5,8 10,8"/>',
    "╯": '<path d="M0,8 Q5,8 5,0"/>',
    "├": '<line x1="5" y1="0" x2="5" y2="16"/><line x1="5" y1="8" x2="10" y2="8"/>',
    "┤": '<line x1="5" y1="0" x2="5" y2="16"/><line x1="0" y1="8" x2="5" y2="8"/>',
    "┬": '<line x1="0" y1="8" x2="10" y2="8"/><line x1="5" y1="8" x2="5" y2="16"/>',
    "┴": '<line x1="0" y1="8" x2="10" y2="8"/><line x1="5" y1="0" x2="5" y2="8"/>',
    "┼": '<line x1="0" y1="8" x2="10" y2="8"/><line x1="5" y1="0" x2="5" y2="16"/>',
    "═": '<line x1="0" y1="6" x2="10" y2="6"/><line x1="0" y1="10" x2="10" y2="10"/>',
    "║": '<line x1="3.5" y1="0" x2="3.5" y2="16"/><line x1="6.5" y1="0" x2="6.5" y2="16"/>',
    "╔": '<path d="M3.5,16 L3.5,6 L10,6"/><path d="M6.5,16 L6.5,10 L10,10"/>',
    "╗": '<path d="M0,6 L6.5,6 L6.5,16"/><path d="M0,10 L3.5,10 L3.5,16"/>',
    "╚": '<path d="M3.5,0 L3.5,10 L10,10"/><path d="M6.5,0 L6.5,6 L10,6"/>',
    "╝": '<path d="M0,10 L3.5,10 L3.5,0"/><path d="M0,6 L6.5,6 L6.5,0"/>',
    "╌": '<line x1="0" y1="8" x2="10" y2="8" stroke-dasharray="3 2"/>',
    "┄": '<line x1="0" y1="8" x2="10" y2="8" stroke-dasharray="2 2"/>',
    "┆": '<line x1="5" y1="0" x2="5" y2="16" stroke-dasharray="2 2"/>',
    "╎": '<line x1="5" y1="0" x2="5" y2="16" stroke-dasharray="3 2"/>',
}

def render_box(ch: str, st) -> str:
    f, b, bold, dim, italic, underline, strike = st
    op = ' opacity="0.65"' if dim else ""
    bg_css = f"background:{b};" if b != DEFAULT_BG else ""
    inner = BOX_CHARS[ch]
    # Exact integer pixel cell (9px x 16px) eliminates fractional-ch wobble on vertical lines
    return (
        f'<span class="bx" style="{bg_css}">'
        f'<svg viewBox="0 0 10 16" preserveAspectRatio="none" width="9" height="16" '
        f'fill="none" stroke="{f}" stroke-width="1.2" stroke-linecap="square"{op}>'
        f'{inner}</svg></span>'
    )

def render_row(cells) -> str:
    parts = []
    i = 0
    n = len(cells)
    while i < n:
        ch, w, st = cells[i]
        if ch in BOX_CHARS and w == 1:
            parts.append(render_box(ch, st))
            i += 1
            continue
        if w == 2:
            # Wide character gets an explicit 2ch inline-block so it preserves exact grid alignment
            f, b, bold, dim, italic, underline, strike = st
            css = [f"color:{f}", f"background:{b}", "display:inline-block", "width:2ch", "text-align:center"]
            if bold: css.append("font-weight:700")
            if dim: css.append("opacity:0.65")
            if italic: css.append("font-style:italic")
            deco = []
            if underline: deco.append("underline")
            if strike: deco.append("line-through")
            if deco: css.append(f"text-decoration:{' '.join(deco)}")
            parts.append(f'<span style="{";".join(css)}">{html.escape(ch)}</span>')
            i += 1
            continue

        # Render each 1-cell non-box char inside an exact 9px cell so every column aligns at an integer pixel
        f, b, bold, dim, italic, underline, strike = st
        css = [f"color:{f}"]
        if b != DEFAULT_BG: css.append(f"background:{b}")
        if bold: css.append("font-weight:700")
        if dim: css.append("opacity:0.65")
        if italic: css.append("font-style:italic")
        deco = []
        if underline: deco.append("underline")
        if strike: deco.append("line-through")
        if deco: css.append(f"text-decoration:{' '.join(deco)}")
        style_attr = ";".join(css)
        parts.append(f'<span class="ch" style="{style_attr}">{html.escape(ch)}</span>')
        i += 1
    return "".join(parts)

def main():
    if len(sys.argv) < 5:
        print("Usage: ansi-to-html.py <input.ansi> <output.html> <cols> <rows>", file=sys.stderr)
        sys.exit(2)
    in_path, out_path = sys.argv[1], sys.argv[2]
    cols, rows = int(sys.argv[3]), int(sys.argv[4])
    with open(in_path, "r", encoding="utf-8", errors="replace") as fh:
        raw_lines = fh.read().split("\n")
    # Trim trailing empty lines beyond rows
    while len(raw_lines) > rows and raw_lines[-1] == "":
        raw_lines.pop()
    raw_lines = raw_lines[:rows]
    while len(raw_lines) < rows:
        raw_lines.append("")

    html_rows = [f'<div class="r">{render_row(parse_line(ln, cols))}</div>' for ln in raw_lines]
    # DejaVu Sans Mono at 14px has glyph advance ~8.43px and exact 16px line-height
    # Using exact ch width and tight line-height keeps box-drawing characters seamless.
    doc = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  html, body {{
    background: {DEFAULT_BG};
    color: {DEFAULT_FG};
    overflow: hidden;
  }}
  .screen {{
    display: inline-block;
    padding: 12px 14px;
    background: {DEFAULT_BG};
    font-family: "DejaVu Sans Mono", ui-monospace, monospace;
    font-size: 14px;
    line-height: 1;
    font-variant-ligatures: none;
    white-space: pre;
    -webkit-font-smoothing: antialiased;
  }}
  .r {{
    height: 16px;
    line-height: 16px;
    white-space: pre;
    font-size: 14px;
    display: flex;
    align-items: stretch;
  }}
  .ch {{
    display: inline-block;
    width: 9px;
    height: 16px;
    flex: 0 0 9px;
    text-align: center;
    line-height: 16px;
  }}
  .bx {{
    display: inline-block;
    width: 9px;
    height: 16px;
    flex: 0 0 9px;
    line-height: 16px;
  }}
  .bx svg {{
    display: block;
    width: 9px;
    height: 16px;
  }}
</style>
</head>
<body>
<div class="screen">{"".join(html_rows)}</div>
</body>
</html>
"""
    with open(out_path, "w", encoding="utf-8") as fh:
        fh.write(doc)

if __name__ == "__main__":
    main()
