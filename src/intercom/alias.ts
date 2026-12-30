// What a session is called in the intercom, as GPUI main names them (crates/core/src/intercom.rs).
const MOST = 32;

const cut = (name: string, most: number) => name.slice(0, most).replace(/[ -]+$/, "");

/** 1 to 32 letters, digits, spaces, `.`, `_` and `-`, starting with a letter or digit; `attempt` 2 and on adds that number. */
export function aliasFor(title: string, attempt = 1): string {
  const plain = title.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9._-]+/g, " ").replace(/^[^A-Za-z0-9]+/, "").replace(/ +/g, " ");
  const name = cut(plain, MOST) || "Session";
  if (attempt === 1) return name;
  const end = ` ${attempt}`;
  return `${cut(name, MOST - end.length)}${end}`;
}
