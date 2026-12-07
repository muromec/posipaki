#!/usr/bin/env bun
/**
 * A node of this host that answers: it starts a mapper when none answers, serves one process under its own name, and
 * prints every term that process is handed. The opcode a term starts with decides what it does: `hi` answers the process
 * the term names, `exit` ends the process, so a peer monitoring it reads a DOWN. An answer is a send of the actor's own: a
 * served process is never given a wire to write to.
 *
 * The opcodes it answers are its own: `whois` says which pid this process answers at, so a peer can monitor it without
 * being told, and `exit` ends it. Nobody here asks a peer to watch this process: a monitor on the name arrives at this
 * node, which resolves it.
 *
 *   node demo/node.ts                                           # posipaki@<this host>, cookie from ~/.erlang.cookie
 *   node demo/node.ts --name probe@10.0.0.2
 *
 * It serves until stopped: ^C is how it ends.
 */


import { activePosipaki, createPosipaki, setActivePosipaki } from "posipaki";
import { erlangNode } from "../src/config/index.ts";
import { erlangFunctions, startRpc } from "../src/rpc/rex.ts";
import { Answerer } from "./answerer.ts";
import { cookieOf, nameOf } from "./settings.ts";

/** A flag's value, or nothing when the run did not name it. */
function flag(argv: string[], name: string): string | undefined {
  const at = argv.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const value = argv[at + 1];
  if (value === undefined) throw new Error(`--${name} needs a value`);
  return value;
}

/** The local part of a node name: what the mapper registers, and what a peer addresses. */
function localPart(name: string): string {
  const at = name.indexOf("@");
  if (at <= 0) throw new Error(`${name} is not a node name: it has no host`);
  return name.slice(0, at);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const name = nameOf(flag(argv, "name"));
  const cookie = cookieOf();
  const host = flag(argv, "host") ?? "0.0.0.0";
  const port = Number(flag(argv, "port") ?? "0");
  const served = localPart(name);

  // The runtime states its node, and the actor asks for one: this is the side that serves, so it needs the node now.
  // Nobody has to set a mapper up first — `start: "auto"` answers on this host when none does.
  setActivePosipaki(createPosipaki());
  activePosipaki().erlang = { config: { name, cookie, host, port, epmd: { start: "auto" } } };

  // One process, served under its own name and addressable by its pid: `erlangNamed` takes the name when the actor
  // starts, and the node forgets it when the actor ends.
  const answerer = await Answerer.spawn([], { name: served });
  const node = await erlangNode();
  // A peer may start this process too: the name it asks for is what a spawn request carries.
  node.exportSpawn("answerer:start/0", Answerer);
  // Optional: the calls `rpc:call` makes about this node, and nothing else.
  await startRpc(node, erlangFunctions(node));
  console.log(`${name} listening on ${host}:${node.port}`);
  console.error(`${name} serves ${served} and stays up; ^C stops it`);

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
