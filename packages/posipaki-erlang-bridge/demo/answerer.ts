// ── the process a node is served by ─────────────────────────────────────────
//
// It prints every term it is handed, and answers the process the term names rather than the one that asked: that is what
// lets a node answer a question from another node.  A term starts with its opcode, so `[whois, Pid]` asks and
// `[whois, Pid]` answers.  `hi` and `whois` are answered and `exit` ends the process, the same rule `robot.erl` keeps, so
// two of these cannot answer each other for ever.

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

/** A process on another node: what an ask is answered by. */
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

/** Answers the process the term names, or ends. */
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
