// ── the command line, as an actor ───────────────────────────────────────────
//
// It forks an actor that stands for the name it was given, sends it one term, prints what comes back and exits. Nothing
// here waits on a wire: the answer is this actor's own in-message, because the term carries this actor's address.

import { defineActor, defineMessages } from "posipaki";

import { makeErlangRef } from "../src/process/actor.ts";
import { erlangNodePlugin } from "../src/plugins/erlang-node.ts";
import { nodeName, type NodeRef } from "../src/node/refs.ts";
import type { EtfValue } from "../src/node/node.ts";
import { show } from "../src/process/processes.ts";

/** What the demo sends. */
const TEXT = "hi";

export interface CliArgs {
  /** The node whose process is asked, by name. */
  readonly node: NodeRef;
  /** The name registered on that node. */
  readonly processName: string;
}

/** Asks one name on one node, and ends with the answer printed. */
export const Cli = defineActor({
  name: "cli",
  // The node is up before this actor runs: a start that cannot have one fails here, with the sentence that says why.
  plugins: [erlangNodePlugin()],
  inMessages: defineMessages<EtfValue>(),
  outMessages: defineMessages<never>(),

  async setup(args: CliArgs) {
    const peer = await this.fork(makeErlangRef({ node: args.node, process: args.processName }));
    // What this run is about to do, said where a reader of the output sees it.
    console.log(`asking ${args.processName} on ${nodeName(args.node)}: "${TEXT}"`);
    // The value names this process, and the layers turn it into an address on the way out and a handle on the way in:
    // `toTerm` asks the node for a pid when it meets one, which is what serves this actor at that address.
    await peer.send({ type: "ETF", value: [this.self, TEXT] });
    return { public: null, private: { args } };
  },

  handlers: {
    ETF(asked: EtfValue) {
      console.log(show(asked.raw));
      this.exit("the answer is printed");
    },
  },
});
