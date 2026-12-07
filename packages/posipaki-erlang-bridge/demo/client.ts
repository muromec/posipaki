#!/usr/bin/env bun
/**
 * Sends one term to a name on an Erlang node and prints the answer.
 *
 * The Erlang side is `robot.erl`, at the package root: compile it and start it on this machine
 * (`erlc robot.erl && erl -sname robot -noshell -eval 'robot:start().'`), then run this with no arguments.
 * `--to-node robot@somemachine` addresses a node on another machine, and `--to` picks the name to send to.
 *
 * The cookie comes from `~/.erlang.cookie`, which `erl` writes when it first runs, and the node this side starts is one
 * any node may look up. It is closed when the answer has been printed.
 */

import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { nodeName } from "../src/node/refs.ts";
import { activePosipaki } from "posipaki";
import { setNodeName } from "../src/config/index.ts";
import { withTimeout } from "../src/timeout.ts";
import { parseArgs } from "./args.ts";
import { Cli } from "./cli.ts";

/** How long the answer may take before the client gives up on it. */
const TIMEOUT_MS = 10_000;

/** The Erlang side of the demo, beside this package. */
const ERLANG_SIDE = fileURLToPath(new URL("../robot.erl", import.meta.url));

/** What a run that finds nobody at the other end is told: the one thing that makes the demo work. */
const START_ERLANG =
  `start the Erlang side first — in ${dirname(ERLANG_SIDE)}: erlc robot.erl && ` +
  `erl -sname robot -noshell -eval 'robot:start().'`;

async function main(argv: string[]): Promise<void> {
  const options = parseArgs(argv);
  if (!existsSync(ERLANG_SIDE)) {
    throw new Error(`there is no ${ERLANG_SIDE}: this checkout is missing the Erlang side of the demo`);
  }

  // The one thing this run states is its own name: a short one, so it pairs with the `erl -sname robot` above. Everything
  // else is the default — the cookie from `~/.erlang.cookie`, and this node registered like any other.
  setNodeName(options.name);

  // A spawn that fails is most often a node with nobody on it, so the sentence carries what to start.
  const cli = await Cli.spawn({ node: options.node, processName: options.to }).catch((error: unknown) => {
    const said = error instanceof Error ? error.message : String(error);
    throw new Error(`${said}\n${START_ERLANG}`);
  });
  try {
    await withTimeout(cli.wait(), TIMEOUT_MS, `no answer from ${nodeName(options.node)}: ${START_ERLANG}`);
  } finally {
    // The connection the node holds is what keeps this process alive: closing it is the last thing main does.
    await cli.stop().catch(() => undefined);
    await activePosipaki()
      .erlang?.node?.then((node) => node.close())
      .catch(() => undefined);
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
