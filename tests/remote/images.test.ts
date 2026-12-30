import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, mock, test } from "node:test";
import { IMAGE_LIMITS } from "../../src/attach/images.ts";
import { createImageUploads, UPLOAD_IDLE_MS } from "../../src/attach/stage.ts";
import { createMachines, type Machines } from "../../src/remote/machines.ts";
import { IMAGE_PIECE_BYTES, type ImagePiece, imagePiece, imagePieces, REMOTE_LIMITS, remoteRequest } from "../../src/remote/wire.ts";
import { PNG } from "../attach/pictures.ts";
import { fakeInboxOwner, tempDir } from "../protocol/fixtures.ts";
import { type Dirs, fake, HELLO, helperCommand, machineDirs, publishSession, type Raw, rawHelper, until } from "./helpers.ts";

const running: Raw[] = [];
const open: Machines[] = [];
const before = process.env.TMPDIR;
process.env.TMPDIR = tempDir("pcc-uploads-");
after(() => { process.env.TMPDIR = before; for (const h of running) h.child.kill("SIGKILL"); for (const m of open) m.close(); });

/** A PNG header and then bytes that differ from piece to piece. */
function big(size: number, seed = 1): Buffer {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1000) bytes[i] = (i / 1000 + seed) % 251;
  PNG.copy(bytes);
  return bytes;
}
const png = (bytes: Buffer) => ({ bytes, mimeType: "image/png" as const });
const three = () => imagePieces(png(big(IMAGE_PIECE_BYTES * 2 + 100)));
const folder = (tmp: string) => join(tmp, `pi-command-center-messages-${process.getuid!()}`);
const made = (tmp = process.env.TMPDIR!) => (existsSync(folder(tmp)) ? readdirSync(folder(tmp)) : []);
const codes = (pieces: ImagePiece[]) => { const u = createImageUploads(); return pieces.map((p) => { const r = u.piece(p); return r.status === "refused" ? r.code : r.status; }); };

test("pieces are bounded and fit the line limit", () => {
  const pieces = three();
  assert.equal(pieces.length, 3);
  for (const [index, p] of pieces.entries()) {
    assert.deepEqual([p.index, p.total, p.upload], [index, 3, pieces[0]!.upload]);
    assert.ok(Buffer.byteLength(JSON.stringify({ id: 1e9, request: p })) <= REMOTE_LIMITS.stageLine);
    assert.deepEqual(imagePiece(p), p);
  }
});

test("a whole upload gives a private file with the same bytes", () => {
  const u = createImageUploads();
  const bytes = big(IMAGE_PIECE_BYTES * 2 + 100);
  const results = imagePieces(png(bytes)).map((p) => u.piece(p));
  const last = results.at(-1)!;
  assert.ok(last.status === "done");
  assert.equal(dirname(last.path), folder(process.env.TMPDIR!));
  assert.deepEqual(readFileSync(last.path), bytes);
  assert.equal(statSync(last.path).mode & 0o777, 0o600);
});

test("a missing piece ends the upload", () => {
  const [a, b, c] = three();
  assert.deepEqual(codes([a!, c!, b!]), ["more", "image_pieces", "image_pieces"]);
});

test("a repeated piece ends the upload", () => {
  const [a, b, c] = three();
  assert.deepEqual(codes([a!, a!, b!]), ["more", "image_pieces", "image_pieces"]);
  assert.deepEqual(codes([a!, b!, b!, c!]), ["more", "more", "image_pieces", "image_pieces"]);
});

test("pieces out of order are refused", () => {
  const [a, b] = three();
  assert.deepEqual(codes([b!, a!]), ["image_pieces", "more"]);
});

test("a wrong checksum writes nothing", () => {
  const count = made().length;
  const pieces = three().map((p) => ({ ...p, sha256: createHash("sha256").update("other").digest("hex") }));
  assert.deepEqual(codes(pieces), ["more", "more", "image_checksum"]);
  assert.equal(made().length, count);
});

test("content that is not the declared type writes nothing", () => {
  assert.deepEqual(codes(imagePieces(png(Buffer.from("just text")))), ["image_type"]);
});

test("two images at once do not mix", () => {
  const u = createImageUploads();
  const [one, two] = [big(IMAGE_PIECE_BYTES + 5, 1), big(IMAGE_PIECE_BYTES + 5, 2)];
  const [a, b] = [imagePieces(png(one)), imagePieces(png(two))];
  u.piece(a[0]!);
  u.piece(b[0]!);
  const [first, second] = [u.piece(a[1]!), u.piece(b[1]!)];
  assert.ok(first.status === "done" && second.status === "done");
  assert.deepEqual(readFileSync(first.path), one);
  assert.deepEqual(readFileSync(second.path), two);
});

test("the helper's limits are the same: 20 MiB each, 32 MiB waiting together", () => {
  const first = (size: number) => imagePieces(png(big(size)))[0]!;
  assert.ok(imagePiece(first(IMAGE_LIMITS.bytes)));
  assert.equal(imagePiece({ ...first(IMAGE_LIMITS.bytes), size: IMAGE_LIMITS.bytes + 1 }), undefined);
  const half = IMAGE_LIMITS.totalBytes / 2;
  assert.deepEqual(codes([first(half), first(half), first(1000)]), ["more", "more", "images_too_large"]);
});

test("a piece that is not what it says is not a piece", () => {
  const p = three()[0]!;
  for (const bad of [{ data: p.data.slice(4) }, { total: 2 }, { index: 3 }, { upload: "../x" }, { sha256: "x" }, { mimeType: "image/bmp" }, { data: "!!!!" }]) {
    assert.equal(imagePiece({ ...p, ...bad }), undefined, JSON.stringify(Object.keys(bad)));
  }
});

test("an unfinished upload is dropped after a time", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const u = createImageUploads();
    const [a, b, c] = three();
    u.piece(a!);
    mock.timers.tick(UPLOAD_IDLE_MS - 1);
    assert.equal(u.piece(b!).status, "more");
    mock.timers.tick(UPLOAD_IDLE_MS);
    assert.equal(u.piece(c!).status, "refused");
  } finally { mock.timers.reset(); }
});

const ask = async (h: Raw, id: number) => (await until(() => h.lines.find((l) => l.type === "outcome" && l.id === id), 8000, `outcome ${id}`)).outcome;

test("a connection lost half way leaves no file", async () => {
  const dirs = machineDirs();
  const h = rawHelper(dirs);
  running.push(h);
  h.say({ id: 1, request: three()[0] });
  assert.equal((await ask(h, 1)).status, "accepted");
  h.child.stdin!.end();
  await until(() => h.exited(), 8000, "exit");
  assert.deepEqual(made(dirs.env.TMPDIR), []);
});

async function connected(command: string[]) {
  const machines = createMachines([{ name: "far", command }], { hostname: "here" });
  open.push(machines);
  await until(() => machines.read()[0]?.status === "online", 8000, "online");
  return machines;
}

async function farSession(dirs: Dirs) {
  publishSession(dirs, "s", { capabilities: { sendImages: true } });
  const seen: any[] = [];
  const owner = fakeInboxOwner(dirs.agentDir, "s", (action) => { seen.push(action); return { ok: true, data: {} }; });
  return { seen, owner, machines: await connected(helperCommand(dirs)) };
}

test("two images are carried to the other machine and its session is sent their paths", async () => {
  const dirs = machineDirs();
  const { seen, owner, machines } = await farSession(dirs);
  const sources = [big(IMAGE_PIECE_BYTES + 9, 3), PNG];
  const staged = await Promise.all(sources.map((bytes) => machines.stageImage("far", png(bytes))));
  const images = staged.map((s, i) => {
    assert.ok(s.ok, JSON.stringify(s));
    assert.deepEqual(readFileSync(s.path), sources[i]);
    assert.equal(dirname(s.path), folder(dirs.env.TMPDIR));
    return { path: s.path, mimeType: "image/png" as const };
  });
  assert.equal(machines.read()[0]!.sessions[0]!.capabilities.sendImages, true);
  const outcome = await machines.send({ machine: "far", id: "s" }, { kind: "send_prompt", text: "look", images });
  assert.equal(outcome.status, "accepted");
  assert.deepEqual(seen[0].args, { text: "look", images });
  owner.close();
});

test("only the helper's own staged images may be named", async () => {
  const dirs = machineDirs();
  const { seen, owner, machines } = await farSession(dirs);
  const elsewhere = `/other/pi-command-center-messages/image-${"0".repeat(32)}.png`;
  for (const path of ["/home/me/shot.png", elsewhere]) {
    const outcome = await machines.send({ machine: "far", id: "s" }, { kind: "send_prompt", text: "look", images: [{ path, mimeType: "image/png" }] });
    assert.equal(outcome.status, "rejected", path);
  }
  assert.equal(remoteRequest({ kind: "send_prompt", text: "t", images: [] }), undefined);
  assert.equal(seen.length, 0);
  owner.close();
});

test("an older helper is sent nothing", async () => {
  const record = join(tempDir("pcc-old-"), "received");
  const code = `${HELLO} say({ type: "sessions", now: Date.now(), sessions: [], skipped: [] }); process.stdin.on("data", (d) => require("node:fs").appendFileSync(process.argv[1], d)); setInterval(() => say({ type: "heartbeat" }), 1000);`;
  const machines = await connected(fake(code, record));
  const staged = await machines.stageImage("far", png(PNG));
  assert.ok(!staged.ok);
  assert.equal(staged.reason, "old-helper");
  const path = `/t/pi-command-center-messages/image-${"0".repeat(32)}.png`;
  const outcome = await machines.send({ machine: "far", id: "s" }, { kind: "send_prompt", text: "look", images: [{ path, mimeType: "image/png" }] });
  assert.equal(outcome.status === "rejected" && outcome.code, "unsupported");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(existsSync(record), false);
});

test("a machine that drops half way fails the image and it is not sent again", async () => {
  const record = join(tempDir("pcc-drop-"), "received");
  const code = `const say = (m) => process.stdout.write(JSON.stringify(m) + "\\n"); say({ type: "hello", version: 1, hostname: "elsewhere", images: true, now: Date.now() }); say({ type: "sessions", now: Date.now(), sessions: [], skipped: [] }); process.stdin.on("data", (d) => { require("node:fs").appendFileSync(process.argv[1], d); if (String(d).includes("\\n")) process.exit(1); });`;
  const machines = await connected(fake(code, record));
  const staged = await machines.stageImage("far", png(big(IMAGE_PIECE_BYTES * 3)), { timeoutMs: 3000 });
  assert.ok(!staged.ok);
  assert.equal(staged.reason, "unavailable");
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(readFileSync(record, "utf8").split("\n").filter(Boolean).length, 1);
});
