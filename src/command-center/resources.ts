// What a session points to, as GPUI's resources.rs: the pages its kept messages name and the files its feed lists.
import type { SessionView } from "../protocol/index.ts";
import { isTurn } from "./fleet.ts";

/** `at` is the whole address: what is opened or copied. */
export interface Resource { kind: "Pull request" | "Issue" | "Local page" | "Page" | "File"; name: string; at: string }

// Controls and format characters (bidi overrides among them) end an address: what is read is what is opened.
const URL_END = /[\s\p{Cc}\p{Cf}"'`<>(){},;]/u;

/** The address at the start of `rest` (which begins with a scheme), or nothing that can be one. */
function address(rest: string): string | undefined {
  let url = rest.slice(0, URL_END.exec(rest)?.index ?? rest.length).replace(/[.,:;!?]+$/, "");
  const host = url.slice(url.indexOf("//") + 2);
  // A wrapping bracket goes; an IPv6 host keeps its own.
  if (url.endsWith("]") && (!host.startsWith("[") || host.split("]").length > 2)) url = url.slice(0, -1);
  const authority = url.slice(url.indexOf("//") + 2).split(/[/?#]/)[0]!;
  if (authority === "" || authority.includes("@")) return undefined;
  try { new URL(url); } catch { return undefined; }
  return url;
}

/** The resource a page is, and what tells two names of it apart. */
function page(url: string): [same: string, Resource] {
  const bare = url.slice(url.indexOf("//") + 2).replace(/\/+$/, "");
  const [host = "", owner, repo, what, number = ""] = bare.split(/[?#]/)[0]!.split("/");
  if (host.toLowerCase() === "github.com" && (what === "pull" || what === "issues") && /^\d+$/.test(number)) {
    const name = `${owner}/${repo} #${number}`;
    return [`${what} ${name}`, { kind: what === "pull" ? "Pull request" : "Issue", name, at: url }];
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(host.toLowerCase().replace(/:\d*$/, ""));
  const tail = url.replace(/\/+$/, "");
  const origin = /^[a-z]+:\/\/[^/?#]*/i.exec(tail)?.[0] ?? "";
  return [origin.toLowerCase() + tail.slice(origin.length), { kind: local ? "Local page" : "Page", name: bare, at: url }];
}

/** The web addresses a text names, in its order. */
export const linksOf = (text: string): string[] =>
  [...text.matchAll(/https?:\/\//gi)].flatMap((hit) => address(text.slice(hit.index)) ?? []);

/** The resource a web address is. */
export const pageOf = (url: string): Resource => page(url)[1];

/** Each once, the last named first, the files after the pages. */
export function resourcesOf(s: SessionView): Resource[] {
  const found = new Map<string, Resource>();
  for (const message of s.messages) {
    // A task the session sent its subagent is a tool's argument, not the conversation.
    if (!isTurn(message) && message.subagent?.direction === "to") continue;
    for (const url of linksOf(message.text)) {
      const [same, resource] = page(url);
      found.delete(same);
      found.set(same, resource);
    }
  }
  return [...[...found.values()].reverse(), ...(s.files ?? []).map((at): Resource => ({ kind: "File", name: at.replace(/[\p{Cc}\p{Cf}]/gu, ""), at }))];
}
