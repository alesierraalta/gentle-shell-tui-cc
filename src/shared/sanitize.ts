// Terminal-safe text from foreign sources. Everything read from another process's files passes through here
// before a renderer sees it: a hostile string must not move the cursor, retitle the window, or reorder glyphs.

// ESC-introduced strings (OSC, DCS, SOS, PM, APC) and their 8-bit forms. An unterminated string runs to the end
// of the input on purpose: a terminal would swallow what follows, so we drop it instead.
const ESC_STRING = /\u001b[\]PX^_][\s\S]*?(?:\u0007|\u001b\\|$)/g;
const C1_STRING = /[\u0090\u0098\u009d\u009e\u009f][\s\S]*?(?:\u0007|\u009c|\u001b\\|$)/g;
const CSI = /(?:\u001b\[|\u009b)[\u0030-\u003f]*[\u0020-\u002f]*[\u0040-\u007e]?/g;
const ESC_OTHER = /\u001b[\u0020-\u002f]*[\u0030-\u007e]?/g;
// C0 (except tab and newline), DEL and C1.
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
// LRM/RLM, ALM, embeddings and overrides (202A-202E), isolates (2066-2069).
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Strips terminal control sequences, control characters and bidi controls; clips to `max` UTF-16 units. Non-strings become "". */
export function sanitizeText(value: unknown, max = 500): string {
  if (typeof value !== "string") return "";
  const clean = value.replace(ESC_STRING, "").replace(C1_STRING, "").replace(CSI, "").replace(ESC_OTHER, "").replace(CONTROLS, "").replace(BIDI, "");
  if (clean.length <= max) return clean;
  let cut = clean.slice(0, Math.max(0, max - 1));
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}
