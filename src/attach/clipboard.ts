// An image from this machine's clipboard. Fixed commands and arguments, no shell, bounded in time and size.
import { execFile } from "node:child_process";
import { type Image, IMAGE_LIMITS, imageFromBytes, type ToPng } from "./images.ts";

export interface RunOptions { timeoutMs: number; maxBytes: number }
export type RunResult = { status: "ok"; stdout: Buffer } | { status: "missing" | "failed" | "timeout" | "too-large" };
export type Run = (command: string, args: readonly string[], options: RunOptions) => Promise<RunResult>;

export const runCommand: Run = (command, args, { timeoutMs, maxBytes }) => new Promise((resolve) => {
  execFile(command, args, { encoding: "buffer", timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: maxBytes }, (error, stdout) => {
    if (!error) return resolve({ status: "ok", stdout });
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return resolve({ status: "missing" });
    if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return resolve({ status: "too-large" });
    resolve({ status: error.killed ? "timeout" : "failed" });
  });
});

export type ClipboardResult =
  | { ok: true; image: Image }
  | { ok: false; reason: "ssh" | "no-tool" | "no-image" | "too-large" | "unsupported" | "failed"; words: string };

export interface ClipboardOptions { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; run?: Run; toPng?: ToPng }

const NAME = "The pasted image";
const TOOL_MS = 3000;
/** PowerShell takes seconds to start from WSL. */
const POWERSHELL_MS = 8000;
const TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/tiff"];
const POWERSHELL = "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $i = [System.Windows.Forms.Clipboard]::GetImage(); "
  + "if ($i) { $m = New-Object System.IO.MemoryStream; $i.Save($m, [System.Drawing.Imaging.ImageFormat]::Png); [Console]::Out.Write([Convert]::ToBase64String($m.ToArray())) }";

/** The bytes of the image, or why this tool gave none. */
type Found = Buffer | "missing" | "none" | "timeout" | "too-large";

const gave = (result: RunResult): Found =>
  result.status === "ok" ? (result.stdout.length ? result.stdout : "none") : result.status === "failed" ? "none" : result.status;

async function typed(run: Run, command: string, list: string[], get: (type: string) => string[]): Promise<Found> {
  const listed = gave(await run(command, list, { timeoutMs: TOOL_MS, maxBytes: 64 * 1024 }));
  if (typeof listed === "string") return listed === "too-large" ? "none" : listed;
  const offered = listed.toString("utf8").split(/\r?\n/);
  const type = TYPES.find((t) => offered.includes(t));
  return type ? gave(await run(command, get(type), { timeoutMs: TOOL_MS, maxBytes: IMAGE_LIMITS.bytes })) : "none";
}

async function powershell(run: Run): Promise<Found> {
  const maxBytes = Math.ceil(IMAGE_LIMITS.bytes / 3) * 4 + 4;
  const found = gave(await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", POWERSHELL], { timeoutMs: POWERSHELL_MS, maxBytes }));
  return typeof found === "string" ? found : Buffer.from(found.toString("latin1").trim(), "base64");
}

export async function readClipboardImage({ env = process.env, platform = process.platform, run = runCommand, toPng }: ClipboardOptions = {}): Promise<ClipboardResult> {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return { ok: false, reason: "ssh", words: "A clipboard image can't be read over SSH: the clipboard is on another machine." };
  const tools: Array<() => Promise<Found>> = [];
  if (platform === "linux") {
    // Under WSL the clipboard is Windows', so it is asked first.
    if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) tools.push(() => powershell(run));
    if (env.WAYLAND_DISPLAY) tools.push(() => typed(run, "wl-paste", ["--list-types"], (type) => ["--no-newline", "--type", type]));
    if (env.DISPLAY) tools.push(() => typed(run, "xclip", ["-selection", "clipboard", "-t", "TARGETS", "-o"], (type) => ["-selection", "clipboard", "-t", type, "-o"]));
  }
  let asked = false;
  for (const tool of tools) {
    const found = await tool();
    if (found === "missing") continue;
    if (found === "timeout") return { ok: false, reason: "failed", words: "The clipboard didn't answer in time." };
    if (found === "too-large") return { ok: false, reason: "too-large", words: `${NAME} is too large: images must be 20 MB or smaller.` };
    asked = true;
    if (found === "none" || found.length === 0) continue;
    const result = await imageFromBytes(NAME, found, toPng);
    if (result.ok) return result;
    return { ok: false, reason: result.reason === "too-large" ? "too-large" : "unsupported", words: result.words };
  }
  return asked
    ? { ok: false, reason: "no-image", words: "There is no image on the clipboard." }
    : { ok: false, reason: "no-tool", words: "No clipboard tool here: install wl-clipboard (wl-paste) or xclip." };
}
