// ── the command line ────────────────────────────────────────────────────────
//
// Two flags and nothing else. A flag this program does not have is refused by name, and so is a word that is not a flag:
// a typo that is ignored is a run that did something other than what was asked.

import { nodeRef, type NodeRef } from "../src/node/cluster.ts";
import { nameOf, shortHost } from "./settings.ts";

export interface Options {
  /** The node the term goes to, and where that node is. */
  readonly node: NodeRef;
  /** The name to send to on that node. */
  readonly to: string;
  /** The node name this side claims. */
  readonly self: string;
}

/** The flags this program has. */
const FLAGS: readonly string[] = ["to-node", "to"];

/** `robot` on this host, or `robot@somemachine` when the run spells the host too. */
function refOf(peer: string): NodeRef {
  const at = peer.indexOf("@");
  return at === -1 ? nodeRef(peer, shortHost()) : nodeRef(peer.slice(0, at), peer.slice(at + 1));
}

/** A command line as the facts a run needs, or a sentence saying what is wrong with it. */
export function parseArgs(argv: string[]): Options {
  const flags: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith("--")) throw new Error(`this program takes flags only, and '${item}' is not one`);
    const flag = item.slice(2);
    if (!FLAGS.includes(flag)) {
      throw new Error(`there is no --${flag}: this program has --${FLAGS.join(", --")}`);
    }
    const value = argv[index + 1];
    if (value === undefined) throw new Error(`--${flag} needs a value`);
    flags[flag] = value;
    index += 1;
  }

  return {
    node: refOf(flags["to-node"] ?? "robot"),
    to: flags.to ?? "hello_echo",
    self: nameOf(),
  };
}
