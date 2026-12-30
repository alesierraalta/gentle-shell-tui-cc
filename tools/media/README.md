# Release Media Recorder

Records the Command Center and diagram views from real Pi inside an isolated private `tmux` session (`env -i`, private `HOME`, private `tmux` socket, no real models or credentials).

## Requirements

- `node` (>= 24), `tmux`, `ffmpeg`, `python3`
- Chromium headless shell (set `CHROME_BIN`, pass `--chrome <path>`, or have `chrome-headless-shell` / `chromium` on `PATH`)

## Usage

```bash
node tools/media/record.mjs --checkout . --out ./cc-media/final
```

Optional flags:

- `--checkout <path>` — path of the checkout to record (default: repo root; strictly read-only)
- `--out <dir>` — output directory (default: `<tmpdir>/cc-media-draft`)
- `--chrome <path>` — path to Chromium headless shell binary (default: `CHROME_BIN` or auto-detected)
- `--cols <n>` — terminal columns (default: `152`)
- `--rows <n>` — terminal rows (default: `46`)

## Built-in Assertions

The recorder fails loudly if any of these checks fail:

- Privacy scan on every captured frame (no `/home/<user>`, `/Users/<user>`, username, private IPv4s, or API key prefixes)
- No `"not reachable"` anywhere on `cc-map`, `cc-session`, `cc-minimal`, or `cc-traffic`
- `cc-traffic`: at least 2 frames containing traveling message traffic
- `cc-question`: both choice options visible before answering, and `"Sent to"` confirmation visible after clicking
- `cc-minimal`: `[✓Minimal view]` checked after clicking the button
- `diagram-edit`: connect target explicitly reads `Orders API → Cache` before confirming, and post-send frame shows both `Cache` and `v2`

## Outputs

- `cc-map.png` (2×)
- `cc-traffic.gif` (1280px wide) + `cc-traffic.mp4` (H.264 `yuv420p`)
- `cc-session.png` (2×)
- `cc-question.gif` (1280px wide) + `cc-question.mp4` (H.264 `yuv420p`)
- `cc-minimal.png` (2×)
- `diagram.png` (2×)
- `diagram-edit.gif` (1280px wide) + `diagram-edit.mp4` (H.264 `yuv420p`)
