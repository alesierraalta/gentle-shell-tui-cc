#!/usr/bin/env node
// Repeatable release media recorder for gentle-shell-tui-cc.
// Runs real Pi inside an isolated private tmux session (env -i, private HOME,
// private tmux socket, no real models/credentials/transcripts).
//
// Usage:
//   node tools/media/record.mjs --checkout . --out ./cc-media/draft --chrome /path/to/chrome-headless-shell

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ANSI_TO_HTML = join(__dirname, "ansi-to-html.py");
const FIXTURE_EXT = join(__dirname, "media-fixture-ext.ts");

function detectChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  for (const bin of ["chrome-headless-shell", "chromium", "chromium-browser", "google-chrome"]) {
    const res = spawnSync("which", [bin], { encoding: "utf8" });
    if (res.status === 0 && res.stdout.trim()) return res.stdout.trim();
  }
  return "";
}

function parseArgs(argv) {
  const opts = {
    checkout: resolve(__dirname, "..", ".."),
    out: process.env.CC_MEDIA_OUT ? resolve(process.env.CC_MEDIA_OUT) : join(tmpdir(), "cc-media-draft"),
    cols: 152,
    rows: 46,
    chrome: detectChrome(),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--checkout") opts.checkout = resolve(argv[++i]);
    else if (a === "--out") opts.out = resolve(argv[++i]);
    else if (a === "--cols") opts.cols = Number(argv[++i]);
    else if (a === "--rows") opts.rows = Number(argv[++i]);
    else if (a === "--chrome") opts.chrome = resolve(argv[++i]);
    else if (a === "--help" || a === "-h") {
      console.log("Usage: node tools/media/record.mjs [--checkout <path>] [--out <dir>] [--cols <n>] [--rows <n>]");
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return opts;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Reject any accidental private info in captured plain text.
const PRIVACY_PATTERNS = [
  { name: "home path", re: /\/home\/[a-z0-9._-]+/i },
  { name: "users path", re: /\/Users\/[a-z0-9._-]+/i },
  { name: "ipv4", re: /\b(?:10|172|192)\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/ },
  { name: "api key", re: /\b(?:sk-|ghp_|AIza|xoxb-)[A-Za-z0-9_-]{8,}/ },
];

function checkPrivacy(plainText, label) {
  for (const { name, re } of PRIVACY_PATTERNS) {
    const m = plainText.match(re);
    if (m) {
      const line = plainText.split("\n").find((l) => re.test(l)) || "";
      throw new Error(`Privacy check failed (${name}) in ${label}: matched "${m[0]}" in line: ${line.trim().slice(0, 140)}`);
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.chrome || !existsSync(opts.chrome)) {
    throw new Error(`Chromium headless shell not found (pass --chrome <path> or set CHROME_BIN): ${opts.chrome || "<none>"}`);
  }
  mkdirSync(opts.out, { recursive: true });

  const lab = mkdtempSync(join(tmpdir(), "cc-media-"));
  const home = join(lab, "home");
  const cfg = join(lab, "cfg");
  const state = join(lab, "state");
  const run = join(lab, "run");
  const tmp = join(lab, "tmp");
  const agent = join(lab, "agent");
  const work = join(lab, "work");
  const framesDir = join(lab, "frames");
  const ctrlFile = join(lab, "ctrl.txt");
  const sock = join(run, "tmux.sock");

  for (const d of [home, cfg, state, run, tmp, agent, work, framesDir, join(state, "tower"), join(home, ".local", "share"), join(home, ".cache")]) {
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(join(agent, "settings.json"), JSON.stringify({ lastChangelogVersion: "1.12.0" }, null, 2));
  writeFileSync(join(agent, "auth.json"), "{}");
  writeFileSync(join(agent, "models-store.json"), "{}");
  const labFixtureExt = join(lab, "media-fixture-ext.ts");
  writeFileSync(labFixtureExt, readFileSync(FIXTURE_EXT, "utf8"), "utf8");
  writeFileSync(ctrlFile, "");

  const pathEnv = process.env.PATH || "/usr/local/bin:/usr/bin:/bin";
  const envArgs = [
    "-i",
    `HOME=${home}`,
    `XDG_CONFIG_HOME=${cfg}`,
    `XDG_STATE_HOME=${state}`,
    `XDG_RUNTIME_DIR=${run}`,
    `XDG_DATA_HOME=${join(home, ".local", "share")}`,
    `XDG_CACHE_HOME=${join(home, ".cache")}`,
    `TMPDIR=${tmp}`,
    `PI_CODING_AGENT_DIR=${agent}`,
    `GENTLE_PI_AGENT_HOME=${agent}`,
    `GENTLE_TOWER_HOME=${join(state, "tower")}`,
    `PI_OFFLINE=1`,
    `PI_SKIP_VERSION_CHECK=1`,
    `MEDIA_CHECKOUT=${opts.checkout}`,
    `MEDIA_CTRL_FILE=${ctrlFile}`,
    `SHELL=/bin/bash`,
    `TERM=xterm-256color`,
    `LANG=C.UTF-8`,
    `PATH=${pathEnv}`,
  ];

  // Prove env -i isolation before starting
  const isoCheck = execFileSync("env", [...envArgs, "sh", "-c", "env | sort"], { encoding: "utf8" });
  if (!isoCheck.includes(`HOME=${home}`) || !isoCheck.includes(`PI_CODING_AGENT_DIR=${agent}`)) {
    throw new Error("Isolation proof failed");
  }
  console.log(`Isolation verified: private HOME=${home}`);

  const tm = (...args) =>
    execFileSync("env", [...envArgs, "tmux", "-S", sock, "-f", "/dev/null", ...args], { encoding: "utf8" });

  const renderCache = new Map();
  // Exact integer cell grid: 9px wide x 16px tall + padding 28x24
  const winW = opts.cols * 9 + 30;
  const winH = opts.rows * 16 + 28;

  const captureAnsi = (label, skipPrivacy = false) => {
    const ansi = tm("capture-pane", "-e", "-p", "-t", "media");
    const plain = tm("capture-pane", "-p", "-t", "media");
    if (!skipPrivacy) checkPrivacy(plain, label);
    return { ansi, plain };
  };

  const renderPng = (ansi, outPath) => {
    const hash = createHash("sha256").update(ansi).digest("hex").slice(0, 16);
    if (renderCache.has(hash)) {
      const cached = renderCache.get(hash);
      if (cached !== outPath) writeFileSync(outPath, readFileSync(cached));
      return outPath;
    }
    const ansiFile = join(framesDir, `${hash}.ansi`);
    const htmlFile = join(framesDir, `${hash}.html`);
    const pngFile = join(framesDir, `${hash}.png`);
    writeFileSync(ansiFile, ansi, "utf8");
    execFileSync("python3", [ANSI_TO_HTML, ansiFile, htmlFile, String(opts.cols), String(opts.rows)]);
    execFileSync(opts.chrome, [
      "--headless",
      "--disable-gpu",
      "--no-sandbox",
      "--hide-scrollbars",
      "--force-device-scale-factor=2",
      `--window-size=${winW},${winH}`,
      `--screenshot=${pngFile}`,
      `file://${htmlFile}`,
    ], { stdio: "ignore" });
    renderCache.set(hash, pngFile);
    if (pngFile !== outPath) writeFileSync(outPath, readFileSync(pngFile));
    return outPath;
  };

  const encodeVideo = (frameList, baseName, fps) => {
    const concatFile = join(framesDir, `${baseName}.txt`);
    const lines = [];
    for (const f of frameList) {
      lines.push(`file '${f.path}'`);
      lines.push(`duration ${f.dur.toFixed(3)}`);
    }
    if (frameList.length) lines.push(`file '${frameList[frameList.length - 1].path}'`);
    writeFileSync(concatFile, lines.join("\n") + "\n", "utf8");

    const mp4Path = join(opts.out, `${baseName}.mp4`);
    const gifPath = join(opts.out, `${baseName}.gif`);

    // Ensure even dimensions for H.264 yuv420p
    execFileSync("ffmpeg", [
      "-y", "-f", "concat", "-safe", "0", "-i", concatFile,
      "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-r", String(fps),
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
      "-an", mp4Path,
    ], { stdio: "ignore" });

    // Palette-optimized GIF directly from lossless PNG concat (exact 1/2 scale = 1398px wide, no dither, full palette)
    const palPath = join(framesDir, `${baseName}.pal.png`);
    const gifFps = Math.min(fps, 10);
    execFileSync("ffmpeg", [
      "-y", "-f", "concat", "-safe", "0", "-i", concatFile,
      "-vf", `fps=${gifFps},scale=1398:-1:flags=lanczos,palettegen=stats_mode=full:max_colors=256:reserve_transparent=0`,
      palPath,
    ], { stdio: "ignore" });
    execFileSync("ffmpeg", [
      "-y", "-f", "concat", "-safe", "0", "-i", concatFile, "-i", palPath,
      "-lavfi", `fps=${gifFps},scale=1398:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=none`,
      "-loop", "0",
      gifPath,
    ], { stdio: "ignore" });

    const gifBytes = statSync(gifPath).size;
    if (gifBytes > 8 * 1024 * 1024) {
      throw new Error(`GIF ${baseName}.gif exceeds 8 MB (${gifBytes} bytes)`);
    }

    console.log(`  wrote ${baseName}.gif (${(statSync(gifPath).size / 1024).toFixed(0)} KB) and ${baseName}.mp4 (${(statSync(mp4Path).size / 1024).toFixed(0)} KB)`);
  };

  const cleanup = () => {
    try {
      spawnSync("env", [...envArgs, "tmux", "-S", sock, "-f", "/dev/null", "kill-server"], { stdio: "ignore" });
    } catch { /* ignore */ }
    rmSync(lab, { recursive: true, force: true });
  };

  try {
    console.log(`Starting isolated Pi (${opts.cols}x${opts.rows}) in tmux for Command Center...`);
    tm("new-session", "-d", "-s", "media", "-x", String(opts.cols), "-y", String(opts.rows), "-c", work,
      `pi --offline --no-session -e ${labFixtureExt}`);

    // Wait for Pi prompt to be ready
    for (let i = 0; i < 40; i++) {
      await sleep(300);
      const { plain } = captureAnsi("boot", true);
      if (plain.includes("0.0%/0 (auto)")) break;
    }
    await sleep(1000);
    tm("send-keys", "-t", "media", "-l", "/media-cc");
    await sleep(500);
    tm("send-keys", "-t", "media", "Enter");

    // Helper: click text on screen using SGR mouse sequence
    const clickText = (needle) => {
      const { plain } = captureAnsi("pos-check", true);
      const lines = plain.split("\n");
      for (let r = 0; r < lines.length; r++) {
        const c = lines[r].indexOf(needle);
        if (c >= 0) {
          const x = c + 2;
          const y = r + 1;
          tm("send-keys", "-t", "media", "-l", `\x1b[<0;${x};${y}M`);
          tm("send-keys", "-t", "media", "-l", `\x1b[<0;${x};${y}m`);
          return true;
        }
      }
      return false;
    };

    // Wait for Command Center overlay to paint
    let ready = false;
    for (let i = 0; i < 40; i++) {
      await sleep(350);
      const { plain } = captureAnsi("cc-wait", true);
      if (plain.includes("retry-headers") || plain.includes("invoice-banner") || plain.includes("studio")) {
        ready = true;
        break;
      }
    }
    if (!ready) throw new Error("Command Center overlay did not appear in time");
    await sleep(900);

    // 1. cc-map.png
    console.log("Recording Command Center scenes...");

    const assert = (cond, msg) => {
      if (!cond) throw new Error(`Assertion failed: ${msg}`);
    };

    const mapSnap = captureAnsi("cc-map");
    assert(!/not reachable/i.test(mapSnap.plain), "cc-map must not contain 'not reachable'");
    renderPng(mapSnap.ansi, join(opts.out, "cc-map.png"));
    console.log("  wrote cc-map.png");

    // 2. cc-traffic.gif: lights traveling in both directions + new session appearing (~5 fps)
    const trafficFrames = [];
    let trafficLightFrames = 0;
    const pushTraffic = (label, dur) => {
      const snap = captureAnsi(label);
      assert(!/not reachable/i.test(snap.plain), `${label} must not contain 'not reachable'`);
      if (snap.plain.includes("Need export status") || snap.plain.includes("Batch 42 flushed")) {
        trafficLightFrames++;
      }
      const p = renderPng(snap.ansi, join(framesDir, `${label}.png`));
      trafficFrames.push({ path: p, dur });
    };
    pushTraffic("traffic-0", 0.6);
    writeFileSync(ctrlFile, "traffic-1");
    for (let i = 0; i < 6; i++) { await sleep(200); pushTraffic(`traffic-1-${i}`, 0.22); }
    writeFileSync(ctrlFile, "traffic-2");
    for (let i = 0; i < 6; i++) { await sleep(200); pushTraffic(`traffic-2-${i}`, 0.22); }
    writeFileSync(ctrlFile, "traffic-spawn");
    for (let i = 0; i < 6; i++) { await sleep(250); pushTraffic(`traffic-3-${i}`, i === 5 ? 1.5 : 0.30); }
    assert(trafficLightFrames >= 2, `cc-traffic expected >=2 frames with traveling light/message, got ${trafficLightFrames}`);
    encodeVideo(trafficFrames, "cc-traffic", 5);

    // 3. cc-session.png: click retry-headers (shows real summary + arrow to nightly-export)
    clickText("retry-headers");
    await sleep(900);
    const sessSnap = captureAnsi("cc-session");
    assert(!/not reachable/i.test(sessSnap.plain), "cc-session must not contain 'not reachable'");
    renderPng(sessSnap.ansi, join(opts.out, "cc-session.png"));
    console.log("  wrote cc-session.png");

    // 3b. cc-question.gif: 2.5s question + options still -> click option (sends immediately by design) -> 2.5s result
    clickText("invoice-banner");
    await sleep(900);
    const qFrames = [];
    const pushQ = (label, dur) => {
      const snap = captureAnsi(label);
      const p = renderPng(snap.ansi, join(framesDir, `${label}.png`));
      qFrames.push({ path: p, dur });
      return snap.plain;
    };
    const q0Plain = pushQ("q-0", 2.5);
    assert(q0Plain.includes("Yes, cap at 60s") && q0Plain.includes("Fixed 10s delay"), "cc-question q-0 must show both options");
    if (!clickText("Yes, cap at 60s")) {
      tm("send-keys", "-t", "media", "1");
    }
    await sleep(700);
    const q1Plain = pushQ("q-1", 2.5);
    assert(q1Plain.includes("Sent to"), "cc-question q-1 must show 'Sent to' confirmation");
    encodeVideo(qFrames, "cc-question", 5);

    // 4. cc-minimal.png: close detail pane and click the real Minimal button
    tm("send-keys", "-t", "media", "Escape");
    await sleep(600);
    if (!clickText("Minimal")) {
      clickText("minimal");
    }
    await sleep(700);
    const minSnap = captureAnsi("cc-minimal");
    assert(!/not reachable/i.test(minSnap.plain), "cc-minimal must not contain 'not reachable'");
    assert(minSnap.plain.includes("✓") && /Minimal view/i.test(minSnap.plain), "cc-minimal must show checked Minimal view button");
    renderPng(minSnap.ansi, join(opts.out, "cc-minimal.png"));
    console.log("  wrote cc-minimal.png");

    // Restart tmux session cleanly for diagram
    spawnSync("env", [...envArgs, "tmux", "-S", sock, "-f", "/dev/null", "kill-server"], { stdio: "ignore" });
    await sleep(400);

    // 5. diagram.png
    console.log("Recording diagram scenes...");
    tm("new-session", "-d", "-s", "media", "-x", String(opts.cols), "-y", String(opts.rows), "-c", work,
      `pi --offline --no-session -e ${labFixtureExt}`);
    for (let i = 0; i < 40; i++) {
      await sleep(300);
      const { plain } = captureAnsi("diag-boot", true);
      if (plain.includes("0.0%/0 (auto)")) break;
    }
    await sleep(1000);
    tm("send-keys", "-t", "media", "-l", "/media-diagram");
    await sleep(500);
    tm("send-keys", "-t", "media", "Enter");
    for (let i = 0; i < 40; i++) {
      await sleep(350);
      const { plain } = captureAnsi("diag-wait", true);
      if (plain.includes("Checkout") || plain.includes("Orders API") || plain.includes("Web app")) break;
    }
    await sleep(900);
    const diagSnap = captureAnsi("diagram");
    renderPng(diagSnap.ansi, join(opts.out, "diagram.png"));
    console.log("  wrote diagram.png");

    // 6. diagram-edit.gif: move, rename/add, connect, change list
    const dFrames = [];
    const pushD = (label, dur) => {
      const snap = captureAnsi(label);
      const p = renderPng(snap.ansi, join(framesDir, `${label}.png`));
      dFrames.push({ path: p, dur });
    };
    pushD("d-0", 1.0);
    tm("send-keys", "-t", "media", "a");
    await sleep(350);
    tm("send-keys", "-t", "media", "-l", "Cache");
    tm("send-keys", "-t", "media", "Enter");
    await sleep(450); pushD("d-1", 0.9);
    // Move Cache into free space near Orders API
    tm("send-keys", "-t", "media", "m");
    await sleep(250);
    for (let i = 0; i < 16; i++) {
      tm("send-keys", "-t", "media", "Right");
      await sleep(70);
    }
    tm("send-keys", "-t", "media", "Enter");
    await sleep(400); pushD("d-2", 0.9);
    // Connect Orders API -> Cache, cycling arrows until screen explicitly shows "Orders API → Cache"
    clickText("Orders API");
    await sleep(300);
    tm("send-keys", "-t", "media", "c");
    await sleep(300);
    let foundCacheTarget = false;
    let lastConnectLine = "";
    const candidates = ["Up", "Left", "Up", "Right", "Right", "Down", "Up", "Left", "Left", "Up"];
    for (const key of candidates) {
      const snap = captureAnsi("diag-connect-check", true);
      lastConnectLine = snap.plain.split("\n").find((l) => /Connect /i.test(l)) || "";
      if (/Orders API\s*[→>-]+\s*Cache/.test(snap.plain)) {
        foundCacheTarget = true;
        break;
      }
      tm("send-keys", "-t", "media", key);
      await sleep(220);
    }
    if (!foundCacheTarget) {
      const snap = captureAnsi("diag-connect-final", true);
      lastConnectLine = snap.plain.split("\n").find((l) => /Connect /i.test(l)) || "";
      foundCacheTarget = /Orders API\s*[→>-]+\s*Cache/.test(snap.plain);
    }
    assert(foundCacheTarget, `diagram-edit must target 'Orders API → Cache' before confirming (saw: ${lastConnectLine.trim()})`);
    tm("send-keys", "-t", "media", "Enter");
    await sleep(450); pushD("d-2b", 1.0);
    tm("send-keys", "-t", "media", "s");
    await sleep(600);
    const d3Snap = captureAnsi("d-3");
    assert(d3Snap.plain.includes("Cache") && d3Snap.plain.includes("v2"), "diagram-edit after send must show both 'Cache' and 'v2'");
    const d3Path = renderPng(d3Snap.ansi, join(framesDir, "d-3.png"));
    dFrames.push({ path: d3Path, dur: 2.0 });
    encodeVideo(dFrames, "diagram-edit", 5);

    console.log(`Done! Output written to ${opts.out}`);
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
