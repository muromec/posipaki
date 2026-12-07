// ── an actor with a name on the node ──────────────────────────────────────
//
// A name is how another node addresses a process: `registerProcess` puts one in the node's table, and the node forgets
// it when the process holding it ends — so the name lives exactly as long as the actor, by construction rather than by
// a teardown hook.
//
// The plugin is glue: it reads the node from the instance, registers the actor in it, and does not travel to children —
// a child is not the process its parent named.

import { markInheritable, mergeConfigs, type ActorPlugin } from "posipaki";

import { erlangNode } from "../config/index.ts";

/**
 * An Erlang name is an atom: lower case first, then letters, digits, `_` and `@`.
 *
 * Nothing in this package quotes a name, so one that cannot be written unquoted is one the wire cannot carry; refusing
 * it when the plugin is built is the earliest place a run can hear about it.
 */
const ATOM = /^[a-z][A-Za-z0-9_@]*$/;

function check(name: string): void {
  if (!ATOM.test(name)) {
    throw new Error(`'${name}' is not a name the wire can spell: an Erlang name is an atom, ${ATOM.source}`);
  }
}

/**
 * Serves the actor under `name` on the runtime's node, or under the name it is started with when no name is given.
 *
 * A name another process holds is refused by the node, and that refusal is the reason the actor ends with.
 */
export function erlangNamed(name?: string, options: { raw?: boolean } = {}): ActorPlugin {
  if (name !== undefined) check(name);
  return markInheritable(
    async function erlangNamedPlugin(config) {
      return mergeConfigs(config, {
        async beforeStart() {
          const served = name ?? this.name;
          check(served);
          const node = await erlangNode();
          node.registerProcess(served, this.self, options);
        },
      });
    },
    false,
  );
}
