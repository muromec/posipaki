#!/usr/bin/env bun
/**
 * A node of this host that answers: it serves one actor under the node's own name and prints every term that process is
 * handed, so a peer monitoring it reads a DOWN when it ends.
 *
 *   node node.ts
 *
 * Nothing is configured: the name and the cookie come from the runtime's ladders, and a mapper is started here when none
 * answers.  It serves until stopped: ^C is how it ends.
 */

import { erlangNode } from "../src/config/index.ts";
import { Answerer } from "./answerer.ts";

/** What the node serves its process under: the name `robot.erl` watches by default. */
const SERVED = "posipaki";

async function main(): Promise<void> {
  // Starting the actor starts the node: the definition carries `erlangNamed` and the node plugin.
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
