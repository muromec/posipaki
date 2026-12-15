# Where each piece lives

`src/` is six folders, read bottom up, each file with its own tests beside it. `index.ts` is the surface and
`timeout.ts` is the one helper a connection and a node both wait with.

## `etf/` — the term format

- `terms.ts` — the external term format, read and written: integers, atoms, binaries, strings, tuples, lists, maps, pids
  and references.

## `connection/` — what one connection is made of, and the two roles that own one

- `frame.ts` — bytes as packets: the length a packet announces, two bytes until the handshake ends and four after (four
  from the first packet over TLS). An empty packet is a tick, answered and not handed up.
- `control.ts` — what a distribution message's control tuple says: `{2, '', To}`, `{6, From, '', ToName}`,
  `{3, From, To, Reason}`, the monitors (`{19}`, `{20}`, `{21}`), links, and a start.
- `messages.ts` — what a frame says: a status, a node's name, a challenge, a reply, an ack, or a message.
- `handshake.ts` — both roles, `initiate` and `accept`, and the point where the length field widens from two bytes to
  four.
- `connection.ts` — the role that opens: `connect` finds the port with epmd, `open` takes one already known.
- `listen.ts` — the role that accepts, and hands each accepted connection on once its cookie is proved.
- `tls.ts` — the certificate files, the peer check (chain, subject and issuer allowlists), and a TLS connection as a byte
  channel.

## `epmd/` — the port mapper

- `epmd.ts` — the mapper at both ends: where a node listens, and the mapper on this host that nodes register with.
- `mapper-cli.ts` — that mapper as a program (`posipaki-epmd`, or `node src/epmd/mapper-cli.ts`). A node with
  `epmd: { start: "auto" }` runs the same `serveEpmd` inside itself; this is the copy that outlives it.

## `node/` — this side as a node, and the names it goes by

- `refs.ts` — the grammar of a node's name: a `NodeRef` is a name and the host that answers for it, `nodeName` writes it
  as one atom, `refOf`/`refFromName` move between the two spellings, and `Watch`/`ProcessHandle` are what a handle over a
  process of another node is.
- `node.ts` — this node, both directions: the listener, the registration, the tables that route what another node
  sends, and the connections, pids, watches, starts and RPCs a node of this package makes to another node.

## `config/` — what a runtime states about its node

- `index.ts` — `ErlangConfig` (where `"auto"` is a value), `ErlangLaunch` (where nothing is left to work out) and the
  ladders between them: name, then `POSIPAKI_NODE_NAME`, then the kernel hostname plus the resolver's domain; cookie,
  then `~/.erlang.cookie`, made when it is missing. `instance.erlang` holds the config, and the node once one runs.
  TLS files, verify mode and allowlists come from `ErlangConfig.tls` or the `POSIPAKI_TLS_*` variables via `tlsFromEnv()`.

## `process/` — a process on another node, as a value and as an actor

- `processes.ts` — processes in a term: what a caller writes, and what it is handed back.
- `actor.ts` — a process on another node, stood for by an actor of this package: one body, three makers for where the
  address comes from.

## `demo/`

`client.ts` sends one term and prints the answer, `node.ts` serves a process that answers, `factory.ts` offers a process
for another node to start, `answerer.ts` is the process the two serving demos share, and `args.ts`/`settings.ts` are what
the client's command line needs. `robot.erl` beside them is the Erlang side, `README.md` there says what to run, and the walkthrough is `docs/demo.md`.

## `docs/`

`demo.md` is the walkthrough, `api.md` the surfaces and the two levels, and `remote-seam.md` how this package fits
posipaki's remote layer.
