#!/usr/bin/env bun
/**
 * A node another node may ask to start a process: `answerer:start/0` is exported here, so a spawn request —
 * `erlang:spawn_request/4`, or `rpc:call/4` — is answered with a pid instead of `noproc`.
 *
 *   node demo/factory.ts
 *
 * This is the other half of serving: `demo/node.ts` is a process another node addresses, and this is one another node
 * starts. It serves until stopped: ^C is how it ends.
 */

import { erlangNode } from "../src/config/index.ts";
import { erlangFunctions, startRpc } from "../src/rpc/rex.ts";
import { Answerer } from "./answerer.ts";

/** What a peer names the start by: the module and function a BEAM node would have. */
const START = "answerer:start/0";

async function main(): Promise<void> {
  const node = await erlangNode();
  // A peer may start this definition: the name it asks for is what a spawn request carries.
  node.exportSpawn(START, Answerer);
  // And the calls `rpc:call` makes about this node, so a peer can ask before it starts anything.
  await startRpc(node, erlangFunctions(node));
  console.log(`${node.name} answers ${START} and rpc:call; ^C stops it`);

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
