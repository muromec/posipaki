// ── a process on another node, as an actor ─────────────────────────────────
//
// An actor of this module stands for one process on another node, and does one thing: a term it is given goes to that
// process. The three makers differ only in where the address comes from.
//
//   makeErlangRef({node, process})             the address is in the definition
//   makeErlangConnect()                        the address is in the fork's args
//   makeErlangFactory({node, module, fname})   the fork's args are the remote function's parameters
//
// An answer does not come back here. A term says where its answer goes, and the layer composing it puts a process of
// this side inside — `processTerm(this.self)` — which crosses as the pid the answer is routed to.

import { defineActor, defineMessages, type ActorDefinition } from "posipaki";

import type { NodeRef } from "../node/refs.ts";
import type { ErlangNode, EtfTerm } from "../node/node.ts";
import { erlangNode } from "../config/index.ts";
import {
  processNamed,
  type ErlangNamedProcess,
  type ErlangProcess,
  type Start,
  type VisibleTerm,
} from "./processes.ts";
import type { Value } from "../etf/values.ts";

/** Where a process on another node is: the node, and the name that node registered it under. */
export interface ErlangAddress {
  readonly node: NodeRef;
  readonly process: string;
}

/** What a factory starts: the node, the module, and the function with its arity as Erlang writes it, `there-spawner/1`. */
export interface ErlangFactory {
  readonly node: NodeRef;
  readonly module: string;
  readonly fname: string;
}

/** A process on another node, and the handle to that node. */
export interface ErlangFound {
  readonly node: ErlangNode;
  readonly far: ErlangProcess | ErlangNamedProcess;
}

/** What one of these actors is built from: a name for the tree, and how to find the process it stands for. */
export interface ErlangSpec<Args> {
  readonly name: string;
  /** Called once, when the actor starts. A throw fails the start with its sentence. */
  find(args: Args): ErlangFound | Promise<ErlangFound>;
}

/** What a parent reads of one: the process or the name it stands for. */
export interface ErlangPublic {
  readonly far: ErlangProcess | ErlangNamedProcess;
}

type ErlangState = { public: ErlangPublic; private: { far: ErlangProcess | ErlangNamedProcess } };
/**
 * `ETF` as this side composes it: a value to write.
 *
 * The inbound `EtfValue` carries the term beside the value, because the node has both when a wire message arrives. A
 * caller has only the value, so `raw` is not part of this direction.
 */
export interface ErlangValue {
  type: "ETF";
  value: Value;
}

/** What an actor standing for a process takes: the two messages a served process is handed, in the other direction. */
export type ErlangSend = ErlangValue | EtfTerm;

/**
 * An actor over one process on another node.
 *
 * It takes the two messages a served process is handed, in the other direction: an `ETF` writes the value it carries,
 * and an `ETF_RAW` writes the term. posipaki's `STOP` ends the actor, and the process over there is not told. When the
 * process over there ends, this actor ends with the same reason.
 */
export function erlangActor<Args>(
  spec: ErlangSpec<Args>,
): ActorDefinition<Args, ErlangState, ErlangSend, never, {}> {
  return defineActor({
    name: spec.name,
    inMessages: defineMessages<ErlangSend>(),
    outMessages: defineMessages<never>(),

    async setup(args: Args): Promise<ErlangState> {
      const { node, far } = await spec.find(args);
      // An address of this side: a send to a registered name says who sent it, and this is the pid that says it.
      node.pidOf(this.self);
      // It stands for a process: when that process ends, so does this one, with the same reason. A name ends with the
      // process holding it, and the watch on a name answers the same way. The watch is set here rather than in the
      // background: an actor that cannot watch what it stands for has nothing to be, and the sentence that says why is
      // the one its start fails with.
      const watch = await far.monitor();
      void watch.ended.then((reason: VisibleTerm) => this.exit(reason));
      return { public: { far }, private: { far } };
    },

    handlers: {
      async ETF(asked: ErlangValue) {
        const far = this.state.private.far;
        // A value becomes a term on the way out, with this side's pids for the processes it names.
        if ("pid" in far) await far.send(asked.value);
        else await far.send(asked.value, this.self);
      },
      async ETF_RAW(asked: EtfTerm) {
        const far = this.state.private.far;
        // `{6}` names its sender and `{2}` has no slot for one: which verb goes out depends on what this stands for.
        if ("pid" in far) await far.sendRaw(asked.body);
        else await far.sendRaw(asked.body, this.self);
      },
    },
  });
}

/** A process another node knows by name, with the address written where the definition is. */
export function makeErlangRef(address: ErlangAddress): ActorDefinition<undefined, ErlangState, ErlangSend, never, {}> {
  return erlangActor({ name: address.process, find: () => named(address) });
}

/** The same actor, with the address in the args it is forked with. */
export function makeErlangConnect(): ActorDefinition<ErlangAddress, ErlangState, ErlangSend, never, {}> {
  return erlangActor<ErlangAddress>({ name: "erlang", find: named });
}

/** A function started on another node, with the args it is forked with as that function's parameters. */
export function makeErlangFactory(
  facts: ErlangFactory,
): ActorDefinition<readonly VisibleTerm[], ErlangState, ErlangSend, never, {}> {
  return erlangActor({
    name: facts.fname,
    find: async (params: readonly VisibleTerm[]) => {
      const node = await erlangNode();
      return { node, far: await node.spawn(facts.node, callOf(facts.module, facts.fname, params)) };
    },
  });
}

/** A process another node knows by name: the address a ref and a connect actor are both built for. */
async function named(address: ErlangAddress): Promise<ErlangFound> {
  // Through the instance, not a module table: a test that builds its own instance gets its own node.
  const node = await erlangNode();
  return { node, far: processNamed(address.node, address.process, node) };
}

/** `there-spawner/1` as the call it names, refused when the parameters given are not the arity it states. */
function callOf(module: string, fname: string, args: readonly VisibleTerm[]): Start {
  const slash = fname.lastIndexOf("/");
  const arity = Number(fname.slice(slash + 1));
  if (slash <= 0 || !Number.isInteger(arity)) {
    throw new Error(`${fname} is not a function and its arity: \`there-spawner/1\` names one, \`there-spawner\` does not`);
  }
  if (arity !== args.length) {
    throw new Error(`${module}:${fname} takes ${arity} parameters, and ${args.length} were given`);
  }
  return { module, function: fname.slice(0, slash), args };
}
