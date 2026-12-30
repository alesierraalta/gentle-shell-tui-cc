// Hands a web address or a file to the system's own opener.
import { spawn as nodeSpawn } from "node:child_process";

/** Never a shell, not even Windows' `start`: it would read the address again. */
function commandFor(platform: NodeJS.Platform, at: string): [string, ...string[]] {
  if (platform === "darwin") return ["open", at];
  if (platform === "win32") return ["rundll32", "url.dll,FileProtocolHandler", at];
  return ["xdg-open", at];
}

export function systemOpener(spawn: typeof nodeSpawn = nodeSpawn, platform: NodeJS.Platform = process.platform) {
  return (at: string): Promise<boolean> => new Promise((resolve) => {
    // It comes from what a session wrote: only a web address or an absolute path, which cannot read as an option.
    if (!/^(https?:\/\/|\/|[A-Za-z]:[\\/])/i.test(at)) {
      resolve(false);
      return;
    }
    const [command, ...args] = commandFor(platform, at);
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.once("error", () => resolve(false));
    child.once("spawn", () => { child.unref(); resolve(true); });
  });
}
