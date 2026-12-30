// A cc process to be killed: `node kept-child.ts <agentDir> typed|answer|sent|refused|starting|image|image-starting <shot>`.
import { attachStore } from "../../src/command-center/launches.ts";
import { newDrafts } from "../../src/command-center/view.ts";
import { asking, KEY, open, session } from "./harness.ts";

const [agentDir, action] = process.argv.slice(2) as [string, string];
const drafts = newDrafts();
attachStore(drafts, agentDir, "pc");
const ui = open([action === "answer" ? asking("alpha") : session("alpha")], { drafts });
ui.screen();
if (action !== "starting" && !action.startsWith("image")) ui.card("alpha-repo");
ui.type("do not lose me");
if (action.startsWith("image")) {
  ui.press(`\x1b[200~${process.argv[4]}\x1b[201~`);
  await ui.tick();
  ui.screen();
}
if (action !== "typed" && action !== "answer") ui.hit(KEY.enter);
if (action === "starting") await ui.finishStart({ ok: true, tabId: "w1:t2", paneId: "w1:p2" });
if (action === "refused") await ui.settle({ status: "rejected", code: "question_open", message: "It asks something" });
if (action === "image") await ui.finishStart({ ok: true, tabId: "w1:t2", paneId: "w1:p2" });
// Typed text reaches the disk a moment after the last change; sent text already has.
if (["typed", "answer", "refused"].includes(action)) await new Promise((r) => setTimeout(r, 900));
process.kill(process.pid, "SIGKILL");
