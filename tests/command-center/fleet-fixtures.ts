// Four fixture machines: this one, two in reach and one off.
import type { SessionView } from "../../src/protocol/index.ts";
import type { MachineView } from "../../src/remote/machines.ts";
import { session } from "./harness.ts";

export const machine = (name: string, overrides: Partial<MachineView> = {}): MachineView => ({ name, local: name === "pc", status: "online", since: null, reason: null, ...overrides });
export const off = (name: string, minutes = 5): MachineView => machine(name, { status: "offline", since: Date.now() - minutes * 60_000, lastSeen: Date.now() - minutes * 60_000, reason: "ssh: connect to host: No route to host" });
export const FOUR = () => [machine("pc"), machine("laptop"), machine("server-b"), off("box-d")];

export const on = (name: string, id: string, overrides: Partial<SessionView> = {}) => session(id, { machine: name, ...overrides });
/** As the machines client hands over the sessions of a machine it lost. */
export const lost = (name: string, id: string, overrides: Partial<SessionView> = {}) =>
  on(name, id, { ...overrides, unreachable: true, capabilities: { sendMessage: false, answerQuestion: false, cancelSubagent: false, abortTurn: false } });

export const thirty = () => [
  ...Array.from({ length: 12 }, (_, i) => on("pc", `here${i}`)),
  ...Array.from({ length: 10 }, (_, i) => on("laptop", `lap${i}`)),
  ...Array.from({ length: 5 }, (_, i) => on("server-b", `srv${i}`)),
  ...Array.from({ length: 3 }, (_, i) => lost("box-d", `box${i}`)),
];
