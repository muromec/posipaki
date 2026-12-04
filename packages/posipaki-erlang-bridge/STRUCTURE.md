# Where each piece lives

`src/` is five folders, read bottom up, each file with its own tests beside it. `index.ts` is the surface and
`timeout.ts` is the one helper a connection and a node both wait with.

## `etf/` — the term format

- `terms.ts` — the external term format, read and written: integers, atoms, binaries, strings, tuples, lists, maps, pids
  and references.

## `connection/` — what one connection is made of, and the two roles that own one

- `frame.ts` — bytes as packets: the length a packet announces, two bytes until the handshake ends and four after. An
  empty packet is a tick, answered and not handed up.
- `control.ts` — what a distribution message's control tuple says: `{2, '', To}`, `{6, From, '', ToName}`,
  `{3, From, To, Reason}`, the monitors (`{19}`, `{20}`, `{21}`), links, and a start.
- `messages.ts` — what a frame says: a status, a node's name, a challenge, a reply, an ack, or a message.
- `handshake.ts` — both roles, `initiate` and `accept`, and the point where the length field widens from two bytes to
  four.
- `connection.ts` — the role that opens: `connect` finds the port with epmd, `open` takes one already known.
- `listen.ts` — the role that accepts, and hands each accepted connection on once its cookie is proved.

## `epmd/` — the port mapper

- `epmd.ts` — the mapper at both ends: where a node listens, and the mapper on this host that nodes register with.
- `mapper-cli.ts` — that mapper as a program (`posipaki-epmd`, or `node src/epmd/mapper-cli.ts`). A node with
  `epmd: { start: "auto" }` runs the same `serveEpmd` inside itself; this is the copy that outlives it.

## `node/` — this side as a node, and the names it goes by

- `cluster.ts` — where nodes are found, and the grammar of a node's name: `makeCluster` installs one under its name,
  `clusterNamed` answers the one a node is bound to, and a `NodeRef` is a node in a cluster, its name and host.
- `node.ts` — this node, both directions: the listener, the registration, the tables that route what another node
  sends, and the connections, pids, watches, starts and RPCs a node of this package makes to another node.

## `process/` — a process on another node, as a value and as an actor

- `processes.ts` — processes in a term: what a caller writes, and what it is handed back.
- `actor.ts` — a process on another node, stood for by an actor of this package: one body, three makers for where the
  address comes from.

## `demo/`

`client.ts` sends one term and prints the answer, `node.ts` serves a process that answers, `answerer.ts` is that process,
and `args.ts`/`settings.ts` are the small parts they share. `robot.erl` at the package root is the Erlang side; the
walkthrough is `docs/demo.md`.

## `docs/`

`demo.md` is the walkthrough, `api.md` the surfaces and the two levels, and `remote-seam.md` how this package fits
posipaki's remote layer.
