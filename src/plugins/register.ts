// ── named processes ──────────────────────────────────────────────────────
//
// Two plugins that put an actor into the registry of the instance it was started in.  A name lives
// exactly as long as the process that holds it: taken in `afterStart`, freed in `afterEnd`.

import { mergeConfigs } from "../hooks.js";
import { markInheritable } from "../actor-types.js";
import type { ActorPlugin } from "../hooks.js";

/**
 * The one behaviour both exports build: take the name `pick` answers, and end the actor when the
 * registry refuses it.  A process that cannot take its name does not run, and the refusal is its
 * reason rather than a line in a log.
 */
function registersUnder(pick: (name: string) => string, pluginName: string): ActorPlugin {
  const plugin: ActorPlugin = async function registerPlugin(config) {
    // Per assembly, so each actor remembers the name it took even though the plugin is shared.
    let taken = "";

    return mergeConfigs(config, {
      afterStart() {
        taken = pick(this.name);
        try {
          this.instance.registry.register(taken, this.self);
        } catch (e) {
          this.exit(e);
        }
      },
      afterEnd() {
        const { registry } = this.instance;
        if (registry.whereis(taken) === this.self) registry.unregister(taken);
      },
    });
  };
  // The framework tells plugins apart by name, so two of these on one actor must differ.
  Object.defineProperty(plugin, "name", { value: pluginName });
  return plugin;
}

/** Registers the actor under a name of the caller's. */
export function registerAs(name: string): ActorPlugin {
  return markInheritable(registersUnder(() => name, `registerAs:${name}`), false);
}

/** Registers the actor under the name it is started with. */
export const registerProcess: ActorPlugin = markInheritable(
  registersUnder((name) => name, "registerProcess"),
  false,
);
