// What was written and no session is known to have taken, kept for the next cc: one file per process under
// `<agentDir>/desktop/pi-command-center-drafts`, unencrypted and private to the user. It only stores: nothing is sent.
import { randomUUID } from "node:crypto";
import { closeSync, constants, lstatSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join, isAbsolute } from "node:path";
import { isPrivate, privateFolders, readSpooledFile } from "../answers/spool.ts";
import type { AttachedFile } from "../attach/files.ts";
import { IMAGE_LIMITS, IMAGE_MIMES, type Image, removeImageToken, sniffImage } from "../attach/images.ts";
import { withPrivateFile, writeAtomically } from "../protocol/safe-file.ts";
import { processGone } from "../protocol/wire.ts";

export interface SavedRecipient { key: string; name: string; agent?: { id: string; name: string; real: string } }
/** What a text was written as; `as` holds the folder of a new session, or the question and part of an answer. */
export interface SavedBound { to: string | null; as: string; held?: boolean }
export interface SavedMessage {
  kind: "message" | "answer" | "new";
  machine: string;
  /** "" for a new session. */
  sessionId: string;
  name: string;
  agent?: SavedRecipient["agent"];
  text: string;
  bound: SavedBound | null;
  /** "sending" is never written: it is stored, and comes back, as "maybe" (it may have arrived). */
  state: "sending" | "maybe" | "starting" | "returned";
  reason?: string;
  /** Where a "starting" new session is, to tell whether it took the message. */
  pane?: string;
  tab?: string;
  images?: readonly Image[];
  files?: readonly AttachedFile[];
}
export interface SavedDrafts {
  box: { text: string; to: SavedRecipient | null; bound: SavedBound | null; images?: readonly Image[]; files?: readonly AttachedFile[] } | null;
  messages: SavedMessage[];
  /** An image of a restored text couldn't be read again: its token is gone from that text. */
  lost?: boolean;
}
/** `path` is the file or folder concerned; it is left as it was. */
export interface DraftsProblem { kind: "damaged" | "newer" | "too-large" | "unsafe" | "unreadable" | "write-failed"; path: string }
export interface DraftsStore {
  /** What ended processes left, now this one's. Merge it into the screen before the first `set`. */
  restored: SavedDrafts;
  /** Everything there is to keep, on every change; written `delayMs` after the last one. */
  set(drafts: SavedDrafts): void;
  /** Writes now. False when the latest drafts are not on disk. */
  flush(): boolean;
}

export const DRAFTS_SCHEMA = "pi-command-center.drafts/v1";
export const DRAFTS_LIMITS = { bytes: 4 * 1024 * 1024, delayMs: 500, imageBytes: 128 * 1024 * 1024 } as const;
const FOLDER = ["desktop", "pi-command-center-drafts"];
export const draftsDir = (agentDir: string) => join(agentDir, ...FOLDER);

/** `<pid>.<process token>.json`; with a third part, a file that process claimed. */
const NAME = /^([1-9]\d*)\.([0-9a-f-]{36})(\.[0-9a-f-]{36})?\.json$/;
const TOKEN = Symbol.for("pi-command-center.drafts-process");

export function openDrafts(agentDir: string, report: (problem: DraftsProblem) => void): DraftsStore {
  // Kept on the process, so a reload knows its own files, and an ended process with the same pid is not taken for it.
  const holder = globalThis as { [TOKEN]?: string };
  const token = (holder[TOKEN] ??= randomUUID());
  const dir = draftsDir(agentDir);
  const own = `${process.pid}.${token}`;
  const ownPath = join(dir, `${own}.json`);
  /** Claimed files: the only copy of their text until our own file is written. */
  const claimed: string[] = [];
  /** The file each image is kept in, and those this process put on disk or took over: only these are ever removed. */
  const names = new WeakMap<Image, string>();
  const mine = new Set<string>();
  const imagesDir = join(dir, "images");
  let wanted = new Map<string, Image>();
  const restored = adopt();

  /** The body on disk, null for none, undefined when the next write must happen whatever it holds. */
  let written: string | null | undefined = claimed.length || exists(ownPath) ? undefined : null;
  let latest: string | null | undefined = written;
  let timer: NodeJS.Timeout | undefined;

  function adopt(): SavedDrafts {
    const all: SavedDrafts = { box: null, messages: [] };
    if (!exists(dir)) return all;
    if (!privateFolders(agentDir, FOLDER)) { report({ kind: "unsafe", path: dir }); return all; }
    const dead: { path: string; size: number; at: number }[] = [];
    let names: string[];
    try { names = readdirSync(dir); } catch { report({ kind: "unreadable", path: dir }); return all; }
    for (const name of names) {
      const match = NAME.exec(name);
      if (!match) continue;
      const path = join(dir, name);
      const pid = Number(match[1]);
      if (pid === process.pid && match[2] === token) {
        if (path !== ownPath) claimed.push(path);
        continue;
      }
      if (pid !== process.pid && !processGone(pid)) continue;
      try {
        const stat = lstatSync(path);
        dead.push({ path, size: stat.size, at: stat.mtimeMs });
      } catch { /* another process claimed it */ }
    }
    let bytes = 0;
    for (const { path, size } of dead.sort((a, b) => b.at - a.at)) {
      const read = load(path);
      if (typeof read === "string") { if (exists(path)) report({ kind: read, path }); continue; }
      // Together they must still fit in one file; the rest waits for a later start.
      if (bytes + size > DRAFTS_LIMITS.bytes) { report({ kind: "too-large", path }); continue; }
      const taken = join(dir, `${own}.${randomUUID()}.json`);
      try { renameSync(path, taken); } catch { if (exists(path)) report({ kind: "unreadable", path }); continue; }
      claimed.push(taken);
      bytes += size;
      resolve(read, all);
      if (read.box && all.box) all.messages.push(asMessage(read.box));
      else all.box ??= read.box;
      all.messages.push(...read.messages);
    }
    return all;
  }

  /** Puts the bytes back into the texts that name them. */
  function resolve(read: SavedDrafts, all: SavedDrafts): void {
    const safe = privateFolders(agentDir, [...FOLDER, "images"]);
    for (const item of [...(read.box ? [read.box] : []), ...read.messages]) {
      const { images: refs } = item as { images?: Ref[] };
      if (!refs) continue;
      const images = refs.map((ref) => (safe ? open(ref) : undefined));
      for (let i = images.length; i > 0; i--) {
        if (images[i - 1]) continue;
        item.text = removeImageToken(item.text, i);
        all.lost = true;
      }
      (item as { images?: Image[] }).images = images.filter((image) => image !== undefined);
    }
    if (read.box && read.box.text === "" && !read.box.files?.length) read.box = null;
    read.messages = read.messages.filter((m) => m.text !== "" || m.files?.length);
  }

  function open({ file, name, mimeType, size }: Ref): Image | undefined {
    mine.add(file);
    const got = withPrivateFile(join(imagesDir, file), (fd, stat) => ((stat.mode & 0o077) === 0 && stat.size === size && size <= IMAGE_LIMITS.bytes ? readFileSync(fd) : undefined));
    const bytes = got.ok ? got.value : undefined;
    if (!bytes || sniffImage(bytes) !== mimeType) return undefined;
    const image = { name, size, mimeType, bytes };
    names.set(image, file);
    return image;
  }

  /** The drafts as they are written: each image by the name of its file. */
  function refer(drafts: SavedDrafts): { stored: SavedDrafts; files: Map<string, Image> } {
    const files = new Map<string, Image>();
    const by = <T extends { images?: readonly Image[] }>({ images, ...rest }: T) => (images?.length ? {
      ...rest,
      images: images.map((image): Ref => {
        const file = names.get(image) ?? `${randomUUID()}.img`;
        names.set(image, file);
        files.set(file, image);
        return { file, name: image.name, mimeType: image.mimeType, size: image.size };
      }),
    } : rest);
    return { stored: { box: drafts.box && by(drafts.box), messages: drafts.messages.map(by) } as SavedDrafts, files };
  }

  /** Every image not yet on disk, before the text that names it. */
  function writeImages(): DraftsProblem | undefined {
    let total = 0;
    for (const [file, image] of wanted) {
      total += image.size;
      const path = join(imagesDir, file);
      if (exists(path)) continue;
      if (total > DRAFTS_LIMITS.imageBytes) return { kind: "too-large", path };
      if (!privateFolders(agentDir, [...FOLDER, "images"], true)) return { kind: "unsafe", path: imagesDir };
      const temporary = join(imagesDir, `.${randomUUID()}.tmp`);
      const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      mine.add(file);
      try {
        try { writeFileSync(fd, image.bytes); } finally { closeSync(fd); }
        renameSync(temporary, path);
      } catch (error) {
        remove(temporary);
        throw error;
      }
    }
  }

  function remove(path: string): void {
    try { unlinkSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }

  function write(body: string | null): DraftsProblem | undefined {
    if (body !== null && Buffer.byteLength(body) > DRAFTS_LIMITS.bytes) return { kind: "too-large", path: ownPath };
    try {
      if (!privateFolders(agentDir, FOLDER, body !== null) && (body !== null || exists(dir))) return { kind: "unsafe", path: dir };
      if (exists(ownPath) && !isPrivate(ownPath)) return { kind: "unsafe", path: ownPath };
      // What can't be kept is said, and the text is still written: it comes back saying its image is gone.
      let unkept: DraftsProblem | undefined;
      if (body === null) remove(ownPath);
      else {
        unkept = writeImages();
        writeAtomically(dir, own, body);
      }
      for (const path of claimed.splice(0)) remove(path);
      for (const file of mine) if (!wanted.has(file)) { remove(join(imagesDir, file)); mine.delete(file); }
      return unkept;
    } catch { return { kind: "write-failed", path: ownPath }; }
  }

  function flush(): boolean {
    clearTimeout(timer);
    if (latest === written) return true;
    const problem = write(latest!);
    if (problem) report(problem);
    else written = latest;
    return !problem;
  }

  return {
    restored,
    set(drafts) {
      const { stored, files } = refer(drafts);
      const body = serialise(stored);
      wanted = files;
      if (body === latest) return;
      latest = body;
      clearTimeout(timer);
      if (body !== written) timer = setTimeout(flush, DRAFTS_LIMITS.delayMs);
    },
    flush,
  };
}

/** False only when nothing is there. */
function exists(path: string): boolean {
  try { lstatSync(path); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
}

interface Ref { file: string; name: string; mimeType: Image["mimeType"]; size: number }
const FILE = /^[0-9a-f-]{36}\.img$/;
/** `images` as written, or undefined when any of it can't be read. */
const refsOf = (v: unknown): { images?: Ref[] } | undefined => {
  if (v === undefined) return {};
  if (!Array.isArray(v)) return undefined;
  const refs = v.map((entry) => {
    const ref = strings(entry, "file", "name", "mimeType");
    const size = object(entry)?.size;
    return ref && FILE.test(ref.file) && IMAGE_MIMES.includes(ref.mimeType as Ref["mimeType"]) && typeof size === "number" ? { ...ref, size } as Ref : undefined;
  });
  return refs.every((ref) => ref) ? { images: refs as Ref[] } : undefined;
};

/** `files` as written, or undefined when any of it can't be read. */
const filesOf = (v: unknown): { files?: AttachedFile[] } | undefined => {
  if (v === undefined) return {};
  if (!Array.isArray(v)) return undefined;
  const files = v.map((entry) => {
    const file = strings(entry, "path", "canonical", "name");
    const { bytes, modified } = object(entry) ?? {};
    return file && isAbsolute(file.path) && typeof bytes === "number" ? { ...file, bytes, modified: Number(modified) } as AttachedFile : undefined;
  });
  return files.every((file) => file) ? { files: files as AttachedFile[] } : undefined;
};

function load(path: string): SavedDrafts | DraftsProblem["kind"] {
  const read = readSpooledFile(path, DRAFTS_LIMITS.bytes);
  if (!read.ok) return read.reason === "unsafe-file" ? "unsafe" : read.reason;
  const version = /^pi-command-center\.drafts\/v(\d+)$/.exec(String(read.value.schema))?.[1];
  if (version !== undefined && Number(version) > 1) return "newer";
  return (read.value.schema === DRAFTS_SCHEMA && clean(read.value)) || "damaged";
}

/** Null when there is nothing to keep. */
function serialise(drafts: SavedDrafts): string | null {
  const kept = clean(drafts);
  // Unreachable for a typed caller; better to fail loudly than to remove the file.
  if (!kept) throw new TypeError("Not drafts");
  return kept.box || kept.messages.length ? JSON.stringify({ schema: DRAFTS_SCHEMA, ...kept }) : null;
}

type Fields = Record<string, unknown>;
const object = (v: unknown): Fields | undefined => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : undefined);
const strings = <K extends string>(v: unknown, ...keys: K[]): Record<K, string> | undefined => {
  const o = object(v);
  return o && keys.every((key) => typeof o[key] === "string") ? (Object.fromEntries(keys.map((key) => [key, o[key]])) as Record<K, string>) : undefined;
};
const bound = (v: unknown): SavedBound | null | undefined => {
  if (v === null) return null;
  const o = object(v);
  return o && (o.to === null || (typeof o.to === "string" && keyParts(o.to) !== undefined)) && typeof o.as === "string"
    ? { to: o.to, as: o.as, ...(o.held === true ? { held: true } : {}) }
    : undefined;
};
/** A recipient's key is its machine and session (`sessionKey`). */
const keyParts = (key: string): [string, string] | undefined => {
  try {
    const parts: unknown = JSON.parse(key);
    if (Array.isArray(parts) && typeof parts[0] === "string" && typeof parts[1] === "string") return [parts[0], parts[1]];
  } catch { /* not a key */ }
  return undefined;
};
const recipient = (v: unknown): SavedRecipient | null | undefined => {
  if (v === null) return null;
  const to = strings(v, "key", "name");
  if (!to || !keyParts(to.key)) return undefined;
  const { agent } = object(v)!;
  if (agent === undefined) return to;
  const named = strings(agent, "id", "name", "real");
  return named && { ...to, agent: named };
};

function message(v: unknown): SavedMessage | undefined {
  const o = object(v);
  const base = strings(v, "kind", "machine", "sessionId", "name", "text", "state");
  const as = o && bound(o.bound);
  if (!o || !base || as === undefined) return undefined;
  const { kind, state } = base;
  if (kind !== "message" && kind !== "answer" && kind !== "new") return undefined;
  if (state !== "sending" && state !== "maybe" && state !== "starting" && state !== "returned") return undefined;
  const agent = o.agent === undefined ? undefined : strings(o.agent, "id", "name", "real");
  if (o.agent !== undefined && !agent) return undefined;
  const nextState = state === "sending" ? "maybe" : state;
  const needsHeld = kind === "answer" || nextState === "maybe" || nextState === "returned";
  const safeBound: SavedBound | null = as === null && needsHeld
    ? { to: kind === "new" ? null : JSON.stringify([base.machine, base.sessionId]), as: kind === "answer" ? "answer ?" : kind === "new" ? "new" : "message", held: true }
    : as;
  const extra: Pick<SavedMessage, "reason" | "pane" | "tab"> = {};
  for (const key of ["reason", "pane", "tab"] as const) if (typeof o[key] === "string") extra[key] = o[key];
  const images = refsOf(o.images);
  const files = filesOf(o.files);
  if (!images || !files) return undefined;
  return { ...base, kind, state: nextState, ...(agent ? { agent } : {}), bound: safeBound, ...extra, ...(images as { images?: Image[] }), ...files };
}

/** The known fields of `v`, or undefined when any of it can't be read: a part is never dropped. */
function clean(v: unknown): SavedDrafts | undefined {
  const o = object(v);
  if (!o || !Array.isArray(o.messages)) return undefined;
  const messages = o.messages.map(message);
  if (messages.some((m) => !m)) return undefined;
  let box: SavedDrafts["box"] = null;
  if (o.box !== null) {
    const written = strings(o.box, "text");
    const to = written && recipient(object(o.box)!.to);
    const as = written && bound(object(o.box)!.bound);
    const images = refsOf(object(o.box)!.images);
    const files = filesOf(object(o.box)!.files);
    if (!written || to === undefined || as === undefined || !images || !files) return undefined;
    if (written.text !== "" || files.files?.length) box = { text: written.text, to, bound: as, ...(images as { images?: Image[] }), ...files };
  }
  return { box, messages: messages as SavedMessage[] };
}

/** Unambiguous bound meaning for a new session: local is `"new <path>"`; remote is `"new-on <machine>\0<path>"`. */
export const REMOTE_NEW_PREFIX = "new-on ";
export function parseNewBound(as: string | undefined): { machine: string | null; folder: string } | null {
  if (!as) return null;
  if (as.startsWith(REMOTE_NEW_PREFIX)) {
    const rest = as.slice(REMOTE_NEW_PREFIX.length);
    const sep = rest.indexOf("\0");
    if (sep <= 0) return null;
    return { machine: rest.slice(0, sep), folder: rest.slice(sep + 1) };
  }
  if (as.startsWith("new ")) return { machine: null, folder: as.slice(4) };
  return null;
}

/** A second box can't be shown, so it comes back the way a returned message does. */
function asMessage({ text, to, bound: as, images, files }: NonNullable<SavedDrafts["box"]>): SavedMessage {
  const target = !to ? parseNewBound(as?.as) : null;
  const [machine, sessionId] = (to && keyParts(to.key)) || [target?.machine ?? hostname(), ""];
  const name = to?.name ?? (target
    ? (target.machine ? `a new session on ${target.machine} in ${basename(target.folder)}` : `a new session in ${basename(target.folder)}`)
    : "a new session");
  return {
    kind: !to ? "new" : as?.as.startsWith("answer ") ? "answer" : "message",
    machine, sessionId,
    name,
    ...(to?.agent ? { agent: to.agent } : {}),
    text, bound: as, state: "returned", ...(images ? { images } : {}), ...(files ? { files } : {}),
  };
}
