# What this can do

Every line below was run against a live Erlang node (OTP 27; the TLS path against OTP 29). The gaps are at the end, in
their own two kinds.

## Talking to an Erlang node

- Send a term to a pid, or to a registered name.
- Watch a process, by pid or by the name its node holds it under.
- Read the reason a watched process ended: `normal`, an error, `noproc` for an address nobody serves, `noconnection` when
  the node goes first.
- End a process with `kill`.
- Link a process on another node to an actor of this package. An end at either takes the other.
- Ask a node to run a function and hold a handle to the process it started: send to it, watch it, end it, wait for it.
- Call a function on that node over `rex`, with a deadline, and read its value.

## Being a node others reach

- Listen on a port and register the node's name with the mapper at its host.
- Serve actors by pid and by registered name.
- Answer watches on a pid or on a name, including `noproc`.
- Answer links and exits. An exit ends a served process unless its reason is `normal`.
- Start an exported definition for another node, with the request's terms as its args.
- Answer that start with the new pid, or with the word it was refused by.
- Answer `rpc:call`: `rex` for an older node, `erpc:execute_call/4` for OTP 23 and later, from a table this node fills.

## Speaking the protocol

- Read and write the external term format: integers, floats, atoms in UTF-8 and Latin-1, binaries, strings, tuples,
  lists, maps, pids and references.
- Frame packets by the length they announce, and answer ticks.
- Prove the cookie from either side: open a connection, or accept one.
- Run the wire over TLS (Erlang's `inet_tls`): both sides present a certificate, verify the peer's chain, and check
  subject and issuer allowlists; the cookie handshake still runs inside.
- Reload the listener's TLS certificate/key/CA and allowlists without restarting the node; existing connections stay.
- Read and write the control messages a distribution message carries: send, registered send, exit, link, unlink, the
  three a monitor is made of, and a start with its answer.
- Be a mapper for one host: take a registration, answer a lookup, and stop finding a name whose registration ended.

## A process of another node, as an actor

- Stand for a process on another node. What the actor is given goes to that process, and the actor ends when it does,
  with the same reason.
- Hand a served process the term as a value, or the term itself when the process asks for the raw form.

## Gaps in the protocol

- No atom cache and no fragments in the distribution header.
- No bignums, funs, ports, or bitstrings other than binaries.
- TLS is optional; without it the traffic is plain and the cookie is the only authentication. With TLS there is no
  certificate revocation check (CRL or OCSP).
- A spawn reply carrying a pid is not read by OTP 27's own `erlang:spawn_request/4`. The `{reply, error_only}` and
  monitor path that `rpc:call` uses does work.
- A process started at this node has no group leader. The pid a request names is kept and never written to.
- An empty packet is a tick, which keeps a connection alive. An incoming one is answered; this node sends none of its own.

## Decisions

- A link runs between another node and a process this node serves. Two actors of this package cannot link to each other:
  the runtime has parent and child, not two processes standing beside each other.
- A watch answers `normal` for an end the process was asked for, and `{error, Message}` for one it died of. The stack is
  not carried.
- A name means what this node registered under it. erts drops a message for a name nobody holds; this package complains
  once and carries on.
- A node of this package runs no Erlang code. What another node may start is what this node exported.
