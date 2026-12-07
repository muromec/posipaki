// ── the process a node is served by ─────────────────────────────────────────
// What a served process looks like from inside: it is handed a value, it prints what it is, and it answers the process
// the term itself named — not the one that asked — which is what makes an answer from one node reach a second one. It
// never sees an address of its own.
//
// A term starts with its opcode, an ask and an answer alike, so `[Symbol.for("whois"), Pid]` asks and
// `[Symbol.for("whois"), Pid]` answers. The opcodes this process answers are its methods, and `exit` — a symbol on its
// own — ends it. Two of these facing each other would otherwise answer each other for ever: the same rule `robot.erl`
// keeps.

import { defineActor, defineMessages } from "posipaki";

import type { EtfValue } from "../src/node/node.ts";
import type { ErlangProcess } from "../src/process/processes.ts";
import type { Value } from "../src/etf/values.ts";
import { show } from "../src/process/processes.ts";
import { erlangNamed } from "../src/index.ts";

/** The three messages a served process answers: the opcode a value starts with, and what that opcode carries. */
type Ask =
  | { opcode: "hi"; from: ErlangProcess }
  | { opcode: "whois"; from: ErlangProcess }
  | { opcode: "exit" };

/** Whether a value is a process on another node, which is what an ask names to be answered. */
function isThere(value: Value): value is ErlangProcess {
  return typeof value === "object" && value !== null && "pid" in value;
}

/** The ask a value carries, or nothing when it carries none of the three. */
function askIn(body: Value): Ask | null {
  if (typeof body === "symbol") return body === Symbol.for("exit") ? { opcode: "exit" } : null;
  if (!Array.isArray(body)) return null;
  const [opcode, from] = body;
  if (opcode !== Symbol.for("hi") && opcode !== Symbol.for("whois")) return null;
  return from !== undefined && isThere(from) ? { opcode: opcode.description as "hi" | "whois", from } : null;
}

/** Says what it was asked, and does what the opcode asks: answers the process the term names, or ends. */
export const Answerer = defineActor({
  name: "answerer",
  // Served under this name on the runtime's node: another node addresses it as `answerer`, and the name goes when the
  // actor does.
  plugins: [erlangNamed()],
  inMessages: defineMessages<EtfValue>(),
  outMessages: defineMessages<never>(),
  methods: {
    /** Answers `hi`, with the pid this process answers at and what it says back. */
    async hi(to: ErlangProcess): Promise<void> {
      await to.send([Symbol.for("hi"), this.self, "answering"]);
    },
    /** Answers `whois` with the pid a peer monitors this process by. */
    async whois(to: ErlangProcess): Promise<void> {
      await to.send([Symbol.for("whois"), this.self]);
    },
  },
  handlers: {
    async ETF(asked: EtfValue) {
      console.log(`  asked: ${show(asked.raw)}`);
      const ask = askIn(asked.value);
      if (ask === null) {
        // Not one of the three: the raw term is what says what arrived.
        console.log(`  and nothing here answers ${JSON.stringify(asked.raw)}`);
        return;
      }
      if (ask.opcode === "exit") {
        console.log("  exit: this process ends, and a peer watching it is told why");
        this.exit();
        return;
      }
      await this[ask.opcode](ask.from);
    },
  },
});
