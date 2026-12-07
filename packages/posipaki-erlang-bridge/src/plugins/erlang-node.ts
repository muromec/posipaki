// ── an actor with a node ───────────────────────────────────────────────────
//
// A node is a thing a runtime runs, not a thing an actor owns: the first actor that needs one starts it, and everything
// under it — the actors, the processes they serve, the nodes they talk to — shares that one.
//
// The plugin is glue and knows it: it reads the config and the node from the instance, and it does not travel to
// children, because a child shares the node its parent started rather than starting a second.
//
// An actor whose start cannot have a node does not run: the sentence that says why — no cookie, a port taken, a name it
// could not resolve — is the reason it ends with.

import { markInheritable, mergeConfigs, type ActorPlugin } from "posipaki";

import { erlangNode } from "../config/index.ts";

/** Gives the actor a node, starting the runtime's own on the first actor that asks for one. */
export const erlangNodePlugin: ActorPlugin = markInheritable(
  async function erlangNodePlugin(config) {
    return mergeConfigs(config, {
      async beforeStart() {
        await erlangNode();
      },
    });
  },
  false,
);
