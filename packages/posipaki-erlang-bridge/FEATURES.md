# What this can do

Every line below was run against a live Erlang node (OTP 27) from another host. The gaps are at the end, in their own
two kinds.

## Talking to an Erlang node

- Send a term to a pid, and one to a registered name.
- Watch a process, by pid or by the name its node holds it under; the watch answers with the reason it ended, or with
  `noproc` for an address nobody serves, or `noconnection` when the node goes first.
- End a process with `kill`, and link one to a process of this side so an end at either takes the other.
- Ask a node to run a function, and hold a handle to the process it started: send to it, watch it, end it, wait for it.
- Call a function there over `rex`, with a deadline, and read the value it answered.

## Being a node others reach

- Listen on a port, and register the node's own name with the mapper at its host.
- Serve actors by pid and by registered name.
- Answer watches on a pid or on a name, `noproc` included.
- Answer links and exits: an exit ends a served process unless its reason is `normal`.
- Start an exported definition for a peer, with the terms that request carried as the definition's args, and answer its
  pid — or the word it was refused with.
- Answer `rpc:call`: `rex` for an older node, `erpc:execute_call/4` for OTP 23 and later, from a table this node fills.

## Speaking the protocol

- Read and write the external term format: integers, floats, atoms in UTF-8 and Latin-1, binaries, strings, tuples,
  lists, maps, pids and references.
- Frame packets by the length they announce, and answer ticks.
- Prove the cookie from either side: open a connection, or accept one.
- Read and write the control messages a distribution message carries: send, registered send, exit, link, unlink, the
  three a monitor is made of, and a start with its answer.
- Be a mapper for one host: take a registration, answer a lookup, and stop finding a name whose registration ended.

## A process, as an actor here

- Stand for a process on another node: what the actor is given goes to it, and the actor ends when that process does,
  with the same reason.
- Hand a served process the term it was sent as a value — bytes, text, atoms, tuples — or the term itself when the
  process asks for the raw form.

## Not there: gaps in the protocol

- No atom cache and no fragments in the distribution header.
- No bignums, funs, ports, or bitstrings other than binaries.
- No encryption: the cookie authenticates the node, and the traffic is plain.
- A spawn reply carrying a pid is not read by OTP 27's own `erlang:spawn_request/4`. The `{reply, error_only}` and
  monitor path that `rpc:call` uses does work.
- A process started here has no group leader: the pid a request names is kept and never written to.
- Ticks are answered, not started.

## Not there: decisions

- Links run between a peer and the processes this node serves, and nowhere else: two actors of this side cannot link to
  each other, because the runtime has parent and child rather than peers.
- A watch answers `normal` for an end the process was asked for, and `{error, Message}` for one it died of. The stack is
  not carried.
- A name means what this node registered under it, and nothing else. erts drops a message for a name nobody holds; this
  side complains once, and carries on.
- A node of this side runs no Erlang code: what a peer may start is what this node exported, and `spawn` there starts a
  BEAM function.
