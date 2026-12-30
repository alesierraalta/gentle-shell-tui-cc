// Whether an answer given from outside can be kept from counting as the user's.
//
// gentle-pi records an ask answer as the user's only if the session's leaf is still the entry it saw before it
// opened the list, and its auto permission mode takes authority from those records, never from the tool result.
// Writing an entry of ours before delivering therefore leaves no record. That rule is gentle-pi's code, not a
// promise of it, so it is relied on only for the files read and tried here.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

export type Audited = Record<string, readonly string[]>;

/** SHA-256 of the ask tool, its capture and the runtime that trusts it. A new one needs that reading again. */
const AUDITED: Audited = {
  "extensions/ask-user-question.ts": [
    "ec9187f11ab75617f6fa3d75bea28ba485ea097aded615b999a5ff65943ca0f2", // 5.4.0
    "81de2bd419d6ee9288b8fe3c3988fa346a5883a9facbbede25cf7e6bad90c636", // 5.6.1
  ],
  "lib/auto-permission-answers.ts": [
    "c150072b14c25c7148ce925876105b7221df26a3d9fd18492b8685eeba313a14", // 5.4.0, 5.6.1
  ],
  "lib/auto-permission-runtime.ts": [
    "019f62fbd53d0604c6f3b4f4ea0a59b46380bb07c2d7bec649bf486a2d8a44e6", // 5.4.0, 5.6.1
  ],
};

/** Whether the package of the ask tool at `toolPath` is one of those. */
export function auditedAskTool(toolPath: string | undefined, audited: Audited = AUDITED): boolean {
  if (!toolPath) return false;
  try {
    const root = dirname(dirname(realpathSync(toolPath)));
    return Object.entries(audited).every(([file, digests]) => digests.includes(createHash("sha256").update(readFileSync(join(root, file))).digest("hex")));
  } catch { return false; }
}
