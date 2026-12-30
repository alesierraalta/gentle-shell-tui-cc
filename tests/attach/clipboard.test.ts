import assert from "node:assert/strict";
import { test } from "node:test";
import { readClipboardImage, type Run, runCommand, type RunResult } from "../../src/attach/clipboard.ts";
import { IMAGE_LIMITS } from "../../src/attach/images.ts";
import { BMP, PNG } from "./pictures.ts";

const ok = (stdout: Buffer | string): RunResult => ({ status: "ok", stdout: Buffer.from(stdout) });

/** A clipboard that answers by command name and last argument, and remembers what was asked. */
function fake(answer: (command: string, args: readonly string[]) => RunResult) {
  const calls: Array<[string, readonly string[], { timeoutMs: number; maxBytes: number }]> = [];
  const run: Run = async (command, args, options) => { calls.push([command, args, options]); return answer(command, args); };
  return { run, calls };
}
const wayland = { WAYLAND_DISPLAY: "wayland-0" };
const x11 = { DISPLAY: ":0" };
const wsl = { WSL_DISTRO_NAME: "Ubuntu" };
const read = (env: NodeJS.ProcessEnv, run: Run) => readClipboardImage({ env, platform: "linux", run });
const words = async (env: NodeJS.ProcessEnv, run: Run) => { const r = await read(env, run); assert.ok(!r.ok); return [r.reason, r.words]; };

test("wl-paste lists the types and reads the image with fixed arguments", async () => {
  const c = fake((_, args) => (args[0] === "--list-types" ? ok("text/plain\nimage/png\n") : ok(PNG)));
  const result = await read(wayland, c.run);
  assert.ok(result.ok);
  assert.deepEqual(result.image, { name: "The pasted image", size: PNG.length, mimeType: "image/png", bytes: PNG });
  assert.deepEqual(c.calls.map(([cmd, args]) => [cmd, args]), [["wl-paste", ["--list-types"]], ["wl-paste", ["--no-newline", "--type", "image/png"]]]);
  assert.ok(c.calls.every(([, , o]) => o.timeoutMs <= 3000 && o.maxBytes <= IMAGE_LIMITS.bytes));
});

test("xclip does the same on X11", async () => {
  const c = fake((_, args) => (args.includes("TARGETS") ? ok("TARGETS\nimage/bmp\n") : ok(BMP)));
  const result = await read(x11, c.run);
  assert.ok(result.ok);
  assert.equal(result.image.mimeType, "image/png");
  assert.deepEqual(c.calls[1]!.slice(0, 2), ["xclip", ["-selection", "clipboard", "-t", "image/bmp", "-o"]]);
});

test("under WSL PowerShell answers in base64, with a fixed script", async () => {
  const c = fake(() => ok(PNG.toString("base64")));
  const result = await read({ ...wsl, ...wayland }, c.run);
  assert.ok(result.ok);
  assert.deepEqual(result.image.bytes, PNG);
  assert.equal(c.calls.length, 1);
  assert.equal(c.calls[0]![0], "powershell.exe");
  assert.deepEqual(c.calls[0]![1].slice(0, 4), ["-NoProfile", "-NonInteractive", "-STA", "-Command"]);
});

test("over SSH nothing is run", async () => {
  for (const env of [{ SSH_CONNECTION: "a b" }, { SSH_TTY: "/dev/pts/1" }, { SSH_CLIENT: "a" }]) {
    const c = fake(() => ok(PNG));
    assert.deepEqual(await words({ ...wayland, ...env }, c.run), ["ssh", "A clipboard image can't be read over SSH: the clipboard is on another machine."]);
    assert.equal(c.calls.length, 0);
  }
});

test("no image is said", async () => {
  const text = fake(() => ok("text/plain\n"));
  assert.deepEqual(await words(wayland, text.run), ["no-image", "There is no image on the clipboard."]);
  const empty = fake(() => ({ status: "failed" }));
  assert.equal((await words(x11, empty.run))[0], "no-image");
  assert.equal((await words(wsl, fake(() => ok("")).run))[0], "no-image");
});

test("no tool is said", async () => {
  const none = ["no-tool", "No clipboard tool here: install wl-clipboard (wl-paste) or xclip."];
  assert.deepEqual(await words(wayland, fake(() => ({ status: "missing" })).run), none);
  assert.deepEqual(await words({}, fake(() => ok(PNG)).run), none);
});

test("a missing tool gives way to the next one", async () => {
  const c = fake((command, args) => (command === "wl-paste" ? { status: "missing" } : args.includes("TARGETS") ? ok("image/png\n") : ok(PNG)));
  assert.ok((await read({ ...wayland, ...x11 }, c.run)).ok);
});

test("an image over the cap and a tool that hangs are refused", async () => {
  const big = fake((_, args) => (args[0] === "--list-types" ? ok("image/png\n") : { status: "too-large" }));
  assert.deepEqual(await words(wayland, big.run), ["too-large", "The pasted image is too large: images must be 20 MB or smaller."]);
  assert.deepEqual(await words(wayland, fake(() => ({ status: "timeout" })).run), ["failed", "The clipboard didn't answer in time."]);
});

test("the runner reports a missing command, a failure, the time limit and the size cap, without a shell", async () => {
  const limits = { timeoutMs: 5000, maxBytes: 16 };
  const node = (code: string, ...args: string[]) => runCommand(process.execPath, ["-e", code, ...args], limits);
  assert.deepEqual(await node("process.stdout.write(process.argv[1])", "$HOME;x"), ok("$HOME;x"));
  assert.equal((await runCommand("pcc-no-such-tool", [], limits)).status, "missing");
  assert.equal((await node("process.exit(1)")).status, "failed");
  assert.equal((await node("process.stdout.write('x'.repeat(17))")).status, "too-large");
  assert.equal((await runCommand(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 100, maxBytes: 16 })).status, "timeout");
});
