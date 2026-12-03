// ── the RPC server OTP tools expect ─────────────────────────────────────────
// `rpc:call(Node, M, F, Args)` from an older node sends `{call, M, F, Args, GroupLeader}` to the name `rex` and waits
// for `{rex, Value}`. This is that name: an ordinary actor registered on the node, holding a table of functions, which
// answers each call from a promise of its own so that a slow call does not hold the next one.
//
// A node of OTP 23 or later does not come here: its `rpc:call` spawns `erpc:execute_call/4` and reads the answer off the
// process it started. That is exported beside `rex` — `erpc:execute_call/4`, see `erpcDefinition`.

import { defineActor, defineMessages } from "posipaki";

import type { EtfTerm, ErlangNode } from "../node/node.ts";
import { forWire, show, type ErlangProcess, type VisibleTerm } from "../process/processes.ts";
import { atom, binary, list, tuple } from "../etf/terms.ts";

/** What one function of the table is given: the terms the call carried, in order. */
export type RpcCall = (...args: readonly VisibleTerm[]) => VisibleTerm | Promise<VisibleTerm>;

/** The functions a node answers, by `module:function/arity`. */
export type RpcTable = Record<string, RpcCall>;

/** The name `rpc:call` addresses on a node. */
export const RPC_NAME = "rex";

/** What a call carries: the address to answer, the name it asks for, and its arguments. */
interface Call {
  readonly to: ErlangProcess;
  readonly module: string;
  readonly function: string;
  readonly args: readonly VisibleTerm[];
}

/** The call a term carries, or null when it carries none. */
function callIn(body: VisibleTerm): Call | null {
  if (body.kind !== "tuple" || body.items.length !== 2) return null;
  const [to, asked] = body.items;
  if (to?.kind !== "remote" || asked?.kind !== "tuple" || asked.items.length < 4) return null;
  const [word, module, fname, args] = asked.items;
  if (word?.kind !== "atom" || word.name !== "call") return null;
  if (module?.kind !== "atom" || fname?.kind !== "atom" || args?.kind !== "list") return null;
  return { to: to.process, module: module.name, function: fname.name, args: args.items };
}

/** Where the call was made: `{Module, Function, Args, Location}`, and this side has no location to give. */
function location(module: string, fname: string, args: readonly VisibleTerm[]): VisibleTerm {
  return list(tuple(atom(module), atom(fname), list(...args), list()));
}

/** `{rex, Value}`: what a caller of `rpc:call` reads as the answer. */
function answered(value: VisibleTerm): VisibleTerm {
  return tuple(atom("rex"), value);
}

/** `{rex, {'EXIT', Reason}}`: what it reads as a failure, and renders `{badrpc, Reason}`. */
function refused(reason: VisibleTerm): VisibleTerm {
  return answered(tuple(atom("EXIT"), reason));
}

/** The answer to one call: the value the function gave, or the reason it could not be made. */
async function answerOf(table: RpcTable, call: Call): Promise<VisibleTerm> {
  const at = location(call.module, call.function, call.args);
  const fn = table[`${call.module}:${call.function}/${call.args.length}`];
  if (fn === undefined) return refused(tuple(atom("undef"), list(at)));
  try {
    return answered(await fn(...call.args));
  } catch (failure) {
    const said = failure instanceof Error ? failure.message : String(failure);
    return refused(tuple(binary(Buffer.from(said, "utf8")), list(at)));
  }
}

/** The RPC server as an actor: one per node, registered under `rex`. */
export const Rex = defineActor({
  name: RPC_NAME,
  inMessages: defineMessages<EtfTerm>(),
  outMessages: defineMessages<never>(),
  setup: (args: { table: RpcTable; node: ErlangNode }) => args,
  handlers: {
    async ETF_RAW(asked: EtfTerm) {
      const call = callIn(asked.body);
      if (call === null) {
        console.log(`  rex: ${show(asked.body)} is not a call`);
        return;
      }
      // Started and not awaited: the next call is dispatched while this one runs, as rex does on a stock node.
      void answerOf(this.state.table, call)
        .then((answer) => call.to.sendRaw(forWire(answer, (process) => this.state.node.pidOf(process))))
        .catch((failure: unknown) => {
          console.error(`rex: could not answer: ${failure instanceof Error ? failure.message : String(failure)}`);
        });
    },
  },
});

/** The name OTP 23 and later asks a node for: `erpc:call` spawns this, and reads the answer as an exit reason. */
export const ERPC_CALL = "erpc:execute_call/4";

/** `{Ref, return, Value}`: what the caller of `erpc:call` reads as the value. */
function returned(ref: VisibleTerm, value: VisibleTerm): VisibleTerm {
  return tuple(ref, atom("return"), value);
}

/**
 * The reason a process of this side ends with, for a call it was started to make.
 *
 * `erpc` reads the four shapes below out of the exit reason of the process it spawned: a value, a throw, an exit, or an
 * error with the stack cut down to the call itself. A name nothing is exported under is the same `undef` an Erlang node
 * raises when `apply` meets nothing.
 */
async function reasonFor(
  node: ErlangNode,
  table: RpcTable,
  ref: VisibleTerm,
  module: string,
  fname: string,
  args: readonly VisibleTerm[],
): Promise<VisibleTerm> {
  const at = location(module, fname, args);
  const fn = table[`${module}:${fname}/${args.length}`];
  if (fn === undefined) return tuple(ref, atom("error"), atom("undef"), list(at));
  try {
    return returned(ref, await fn(...args));
  } catch (failure) {
    const said = failure instanceof Error ? failure.message : String(failure);
    return tuple(ref, atom("error"), binary(Buffer.from(said, "utf8")), list(at));
  }
}

/**
 * The export `erpc:execute_call/4`: it runs the call the row names, and ends with the reason the caller reads.
 *
 * The node and the table are this definition's own because they are the runtime it serves; what the node sends is what
 * `setup` is given, as for every export.
 */
function erpcDefinition(node: ErlangNode, table: RpcTable) {
  return defineActor({
    name: "erpc",
    inMessages: defineMessages<EtfTerm>(),
    outMessages: defineMessages<never>(),
    setup: (args: readonly VisibleTerm[]) => args,
    async afterStart() {
      const [ref, module, fname, args] = this.state;
      if (ref === undefined || module?.kind !== "atom" || fname?.kind !== "atom" || args?.kind !== "list") {
        this.exit(tuple(atom("error"), atom("erpc"), atom("badarg")));
        return;
      }
      this.exit(await reasonFor(node, table, ref, module.name, fname.name, args.items));
    },
    handlers: {
      async ETF_RAW(_asked: EtfTerm) {
        // Started for one call: what another node says to it afterwards is not this process's to answer.
      },
    },
  });
}

/**
 * Starts the RPC server on a node: `rex` for an older `rpc:call`, and `erpc:execute_call/4` for one from OTP 23 on.
 *
 * Optional: a node without one is a node no `rpc:call` reaches, and erts drops a message to a name nobody holds
 * without a word — which is why a caller must give its call a timeout.
 */
export async function startRpc(node: ErlangNode, table: RpcTable): Promise<Awaited<ReturnType<typeof Rex.spawn>>> {
  const rex = await Rex.spawn({ node, table });
  node.registerProcess(RPC_NAME, rex, { raw: true });
  node.exportSpawn(ERPC_CALL, erpcDefinition(node, table), { raw: true });
  return rex;
}

/** The calls a stock Erlang node answers about itself, for a caller that expects `rpc:call` to work. */
export function erlangFunctions(node: ErlangNode): RpcTable {
  return {
    "erlang:node/0": () => atom(node.name),
    "erlang:processes/0": () => list(...node.pids()),
    "erlang:registered/0": () => list(...node.names().map((name) => atom(name))),
    "erlang:whereis/1": (name) =>
      name?.kind === "atom" ? (node.pidOfName(name.name) ?? atom("undefined")) : atom("undefined"),
  };
}
