// ── the process a node runs as its own ──────────────────────────────────────
//
// `net_kernel` is a registered process on every Erlang node, and it is one here too: a node connecting to this one asks
// it `{is_auth, Node}` as a gen_server call before it counts the connection, and a node that gets no answer is a node it
// drops at once — `net_adm:ping` then says `pang` about a handshake that worked.
//
// It is a process rather than a rule in the wire layer so that a name resolves the same way for everything: a watch on
// it is kept, a call is delivered, a pid is minted for it, and the node's dispatcher knows none of it.

import { defineActor, defineMessages } from "posipaki";

import { atom, tuple } from "../etf/terms.ts";
import { show, type ErlangProcess, type VisibleTerm } from "../process/processes.ts";
import type { EtfTerm } from "../node/node.ts";

/** A gen_server call: `{'$gen_call', {From, Tag}, Request}`. */
function callIn(term: VisibleTerm): { to: ErlangProcess; tag: VisibleTerm; request: VisibleTerm } | null {
  if (term.kind !== "tuple") return null;
  const [label, from, request] = term.items;
  if (label?.kind !== "atom" || label.name !== "$gen_call" || from?.kind !== "tuple") return null;
  const [to, tag] = from.items;
  // A call over the wire names a pid of the node that asked, so the answer goes back as a term it can read.
  if (to?.kind !== "remote" || tag === undefined || request === undefined) return null;
  return { to: to.process, tag, request };
}

/** Whether a request is the one this process answers: `{is_auth, Node}`. */
function isAuth(request: VisibleTerm): boolean {
  return request.kind === "tuple" && request.items[0]?.kind === "atom" && request.items[0].name === "is_auth";
}

/**
 * The node's own process: `net_kernel`, which is what another node asks to be let in.
 *
 * The reply is `{Tag, yes}` at the pid the call named, with the tag exactly as it arrived — `[alias | Ref]` when the
 * caller minted an alias, which is how a reply is dropped once the caller has stopped waiting for it.
 */
export const NetKernel = defineActor({
  name: "net-kernel",
  inMessages: defineMessages<EtfTerm>(),
  outMessages: defineMessages<never>(),
  handlers: {
    async ETF_RAW(asked: EtfTerm) {
      const call = callIn(asked.body);
      if (call === null || !isAuth(call.request)) {
        console.error(`net-kernel: was asked ${show(asked.body)}, and answers only {is_auth, Node}`);
        return;
      }
      await call.to.sendRaw(tuple(call.tag, atom("yes")));
    },
  },
});
