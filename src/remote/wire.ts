// What the helper (`serve.ts`) and the client (`machines.ts`) agree on: one JSON object per line.
import { createHash, randomBytes } from "node:crypto";
import { isAbsolute } from "node:path";
import { IMAGE_LIMITS, IMAGE_MIMES, type ImageMime } from "../attach/images.ts";
import { isStagedImagePath, STAGE_BYTES } from "../attach/stage.ts";
import { partAnswers } from "../answers/question.ts";
import type { ActionRequest, ImageRef } from "../protocol/actions.ts";
import { sanitizeText } from "../shared/sanitize.ts";

export const MAX_REMOTE_PATH = 4096;

/** True only when `value` is a non-empty string within length limits that `sanitizeText` (plus tab/CR/LF) leaves unchanged. */
export function isCleanFolderPath(value: unknown, requireAbsolute: boolean): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_REMOTE_PATH) return false;
  if (requireAbsolute && !isAbsolute(value)) return false;
  if (/[\t\r\n]/.test(value)) return false;
  return sanitizeText(value, MAX_REMOTE_PATH) === value;
}

export const PROTOCOL_VERSION = 1;
export const REMOTE_LIMITS = {
  /** A line from the helper. */
  line: 8 * 1024 * 1024,
  /** A request line to the helper; the longest prompt, fully escaped, fits. */
  requestLine: 64 * 1024,
  /** A `stage_text` line: 1 MiB of text in base64. */
  stageLine: Math.ceil(STAGE_BYTES / 3) * 4 + 1024,
  /** Actions one connection can have waiting. */
  pending: 16,
  heartbeatMs: 5000,
} as const;

/** The bytes of an image one `stage_image` line carries. */
export const IMAGE_PIECE_BYTES = 512 * 1024;

/** One line of an image on its way: `index` from 0 of `total`; `size` and `sha256` are of the whole image. */
export interface ImagePiece { kind: "stage_image"; upload: string; index: number; total: number; size: number; sha256: string; mimeType: ImageMime; data: string }

const isText = (v: unknown): v is string => typeof v === "string";
const isBase64 = (v: unknown): v is string => isText(v) && v.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(v);
const isMime = (v: unknown): v is ImageMime => IMAGE_MIMES.includes(v as ImageMime);

export function imagePieces({ bytes, mimeType }: { bytes: Buffer; mimeType: ImageMime }): ImagePiece[] {
  const upload = randomBytes(16).toString("hex");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const total = Math.ceil(bytes.length / IMAGE_PIECE_BYTES);
  return Array.from({ length: total }, (_, index) => ({
    kind: "stage_image", upload, index, total, size: bytes.length, sha256, mimeType,
    data: bytes.subarray(index * IMAGE_PIECE_BYTES, (index + 1) * IMAGE_PIECE_BYTES).toString("base64"),
  }));
}

/** A `stage_image` request whose numbers and data agree, or undefined. */
export function imagePiece(value: unknown): ImagePiece | undefined {
  const r = value as Record<string, unknown> | null | undefined;
  if (!r || r.kind !== "stage_image") return undefined;
  const { upload, index, total, size, sha256, mimeType, data } = r;
  if (!isText(upload) || !/^[0-9a-f]{32}$/.test(upload) || !isText(sha256) || !/^[0-9a-f]{64}$/.test(sha256) || !isMime(mimeType) || !isBase64(data)) return undefined;
  if (typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > IMAGE_LIMITS.bytes || total !== Math.ceil(size / IMAGE_PIECE_BYTES)) return undefined;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= total) return undefined;
  const length = index === total - 1 ? size - index * IMAGE_PIECE_BYTES : IMAGE_PIECE_BYTES;
  if (Buffer.byteLength(data, "base64") !== length) return undefined;
  return { kind: "stage_image", upload, index, total, size, sha256, mimeType, data };
}

/** Only images staged here may be named to another machine: never a path of the user's own. */
function remoteImages(value: unknown): ImageRef[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const images: ImageRef[] = [];
  for (const image of value as Array<Record<string, unknown> | null>) {
    const { path, mimeType } = image ?? {};
    if (!isText(path) || !isStagedImagePath(path) || !isMime(mimeType)) return undefined;
    images.push({ path, mimeType });
  }
  return images;
}

/** The request rebuilt with its known fields, or undefined when it may not travel between machines. Lengths are `sendAction`'s. */
export function remoteRequest(value: unknown): ActionRequest | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const r = value as Record<string, unknown>;
  switch (r.kind) {
    case "abort_turn":
      return { kind: "abort_turn" };
    case "send_prompt": {
      if (!isText(r.text)) return undefined;
      if (r.images === undefined) return { kind: "send_prompt", text: r.text };
      const images = remoteImages(r.images);
      return images ? { kind: "send_prompt", text: r.text, images } : undefined;
    }
    case "cancel_subagent":
      return isText(r.id) ? { kind: "cancel_subagent", id: r.id } : undefined;
    case "answer_question": {
      const { toolCallId, option, text, digest } = r;
      if (!isText(toolCallId) || (option !== undefined && typeof option !== "number") || (text !== undefined && !isText(text)) || (digest !== undefined && !isText(digest))) return undefined;
      return { kind: "answer_question", toolCallId, ...(option === undefined ? {} : { option }), ...(text === undefined ? {} : { text }), ...(digest === undefined ? {} : { digest }) };
    }
    case "answer_questions": {
      const answers = partAnswers(r.answers);
      return isText(r.toolCallId) && answers ? { kind: "answer_questions", toolCallId: r.toolCallId, answers } : undefined;
    }
    default:
      return undefined;
  }
}

/** The text of a `stage_text` request, or undefined when it is not base64. */
export function stagedText(data: unknown): string | undefined {
  if (!isBase64(data)) return undefined;
  return Buffer.from(data, "base64").toString("utf8");
}

/** Feeds chunks in, gets whole lines out, never holding more than `max` bytes. `tooLong` is told once per line, which is dropped. */
export function lineReader(max: number, line: (text: string) => void, tooLong: () => void): (chunk: Buffer) => void {
  let parts: Buffer[] = [];
  let size = 0;
  let dropping = false;
  return (chunk) => {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      if (!dropping) {
        size += end - start;
        if (size > max) { dropping = true; parts = []; tooLong(); }
        else parts.push(chunk.subarray(start, end));
      }
      if (newline === -1) return;
      const whole = dropping ? undefined : Buffer.concat(parts).toString("utf8");
      parts = [];
      size = 0;
      dropping = false;
      start = newline + 1;
      if (whole !== undefined) line(whole);
    }
  };
}
