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

import { activePosipaki, markInheritable, mergeConfigs, type ActorPlugin } from "posipaki";

import { erlangConfig, erlangNode } from "../config/index.ts";
import { erlangFunctions, startRpc } from "../rpc/rex.ts";

export interface ErlangNodePluginOptions {
  /** Serve the calls `rpc:call` makes about this node.  Default: the config's `rpc`, then true. */
  readonly rpc?: boolean;
}

/**
 * Gives the actor a node, starting the runtime's own on the first actor that asks for one.
 *
 * `rpc:call` is answered by default — `whereis`, `processes`, `registered` and `node` — because a node that cannot be
 * asked about itself is a node a run has to explain.  It is started once per node: a second start would take a name the
 * first holds.
 */
export function erlangNodePlugin(options: ErlangNodePluginOptions = {}): ActorPlugin {
  return markInheritable(
    async function erlangNodePlugin(config) {
      return mergeConfigs(config, {
        async beforeStart() {
          const node = await erlangNode();
          if (!(options.rpc ?? erlangConfig().rpc ?? true)) return;
          const erlang = activePosipaki().erlang ?? (activePosipaki().erlang = {});
          erlang.rpc ??= startRpc(node, erlangFunctions(node)).then(() => undefined);
          await erlang.rpc;
        },
      });
    },
    false,
  );
}
