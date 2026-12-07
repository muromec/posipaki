#!/usr/bin/env bun
/**
 * A node of this host that answers: it serves one actor under the node's own name and prints every term that process is
 * handed. The opcode a term starts with decides what it does: `hi` answers the process the term names, `exit` ends the
 * process, so a peer monitoring it reads a DOWN. An answer is a send of the actor's own: a served process is never given
 * a wire to write to.
 *
 *   node demo/node.ts
 *
 * There is nothing to configure: the node's name and the cookie come from the runtime's own ladders, and a mapper is
 * started on this host when none answers. It serves until stopped: ^C is how it ends.
 */

import { erlangNode } from "../src/config/index.ts";
import { Answerer } from "./answerer.ts";

/** What the node serves its process under: the name `robot.erl` watches by default. */
const SERVED = "posipaki";

async function main(): Promise<void> {
  // The actor takes the name, and starting it starts the node: `erlangNamed` in the definition, `erlangNodePlugin` under
  // it, and both come from the runtime's defaults.
  await Answerer.spawn([], { name: SERVED });
  const node = await erlangNode();
  console.log(`${node.name} serves ${SERVED} on port ${node.port}; ^C stops it`);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void (async () => {
        await node.close();
        process.exit(0);
      })();
    });
  }
}

main().catch((error: unknown) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
