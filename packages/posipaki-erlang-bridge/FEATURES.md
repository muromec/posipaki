# What it speaks

Status: built, and measured against a live Erlang node from another host (OTP 27). Everything below was run; what was
not is under [Not supported](#not-supported).

## The term format — `etf/terms.ts`

Reads and writes the external term format: integers (small and 32-bit), floats, atoms (UTF-8 and Latin-1), binaries,
strings, tuples, lists, maps, pids and references.

A reference crosses as the octets it arrived as and goes back the same way: its id is the other node's to mint. A pid of
a process there is handed to a caller as an `ErlangProcess`, and a pid of a process here goes out as the address this
node serves it at.

## The connection — `connection/`

**Packets** (`frame.ts`): a packet announces its length, two bytes wide until the handshake ends and four after. An empty
packet is a tick: it is answered and not handed up.

**The handshake** (`handshake.ts`): `initiate` for a connection this side opens, `accept` for one it takes. The cookie is
proven in both directions with a challenge, a digest and a reply, and the connection is not handed on until it is.

**Control messages** (`control.ts`), by opcode:

| opcode | what it says |
| --- | --- |
| `2` | a term for a pid; no sender |
| `3` | a pid ended, with a reason |
| `6` | a term for a registered name, with a sender |
| `19`, `20`, `21` | a monitor was set, cancelled, or fired |
| `1`, `4` | a link was made, or broken |
| `29`, `31` | a start was asked for, and answered |

Any other opcode is read as `other`, with its number, rather than skipped.

**Messages** (`messages.ts`): a frame is a status, a node's name, a challenge, a reply, an ack, or a message. `'N'` is the
one tag the octets do not tell apart, so the reading takes the side it is for.

## The mapper — `epmd/`

- `epmdPort` looks a name up at a host's mapper and answers the port that node listens on.
- `mapperAnswers` asks whether a mapper answers at all.
- `serveEpmd` is a mapper for one host: a node registers a name, a lookup gets the port back, and a name whose
  registration ends stops being found.
- `epmdRegister` registers this side. The registration is the connection: closing it is how a node says it is gone.
- `posipaki-epmd` is the same mapper as a program, for a host whose nodes come and go.

A node starts its own mapper when its cluster's policy says `"auto"`, and joins one that already answers.

## A node — `node/node.ts`

`startNode({clusterName, self, cookie, creation, flags, register, host, port, connectMs})`. One node runs per cluster; a
second start under a name already taken is refused. `creation` is drawn when a run does not name one, and a pid minted
under one incarnation is refused by another.

| verb | what it does |
| --- | --- |
| `registerProcess(name, process)` | a name resolves to this process, for a `{6}` and for a monitor by name |
| `pidOf(process)` / `processOf(pid)` | mints the address a process answers at, once; and the process a pid names here |
| `send(pid, body)` | one term to a pid; the message carries no sender |
| `sendReg(name, ref, body, from)` | one term to a name; a process of this side is minted as the sender, a pid is relayed as it stands |
| `watch(pid)` / `watchName(ref, name)` | settle with the reason: `normal`, an error, `noproc`, `noconnection` |
| `kill(pid)` | ends a process there with `kill` as the reason |
| `link(from, to)` / `unlink(from, to)` | ties two processes: an end at either goes to the other |
| `spawn(ref, {module, function, args})` | asks a node to run a function, and answers a handle to the process it started |
| `rpc(ref, call, {timeoutMs})` | the same, and answers the function's value instead of a handle |
| `close()` | lets the answers in flight go out, then ends the connections |

In the other direction the node answers what a peer asks of the processes it serves: sends, registered sends, monitors by
pid and by name (`noproc` for an address nobody serves), links, exits, and ticks.

## The actor level — `process/`

- `makeErlangRef({node, process})` — an actor that stands for a process there: an `ETF_RAW` in-message is a term sent to
  it, and the actor ends when that process does, with the same reason.
- `makeErlangConnect()` — the same, with the address in the fork's args.
- `makeErlangFactory({node, module, fname})` — starts `module:fname` there, with the fork's args as its parameters.
- `ErlangProcess` has `send`, `monitor`, `kill`, `link` and `wait`; `ErlangNamedProcess` has `send` and `monitor`.

## What a process is handed

A process this node delivers to is handed the term as a **value**, unless it asked for the term itself:

| term | value |
| --- | --- |
| `<<"back">>` | `Uint8Array` |
| `"back"` (an Erlang string) | `string` |
| `hello` (atom) | `Symbol.for("hello")` |
| `{hello, Pid}` | `[Symbol.for("hello"), Pid]`, the pid a handle to send to |
| `[a, b]` (a list) | `ErlangList`, because an array is a tuple |
| a map | `Map` |

`registerProcess(name, process, { raw: false })` and `exportSpawn(name, definition, { raw: false })` take the option;
`raw: true` hands the process `{ type: "ETF_RAW", body }` instead, which is what a protocol-level actor wants. The
converted message is `{ type: "ETF", value, raw }`, so the original term is always beside the value.

Outward is the same pair: `send(value)` converts, `sendRaw(term)` does not. A JS `string` goes out as an Erlang string, and
a binary is written from a `Uint8Array`.

## Not supported

- No atom cache and no fragments, so every message is a plain term and a pass-through byte, the way `ei` sends them.
- Bignums, funs, ports and bitstrings other than binaries are not read.
- Links exist between a peer and the processes this node serves, and nowhere else: two actors of this side cannot link to
  each other, because the runtime has parent and child rather than peers.
- A watch answers `normal` for an end the process was asked for and `{error, Message}` for one it died of; the stack is
  not carried.
- A name is only a name where this side registers one. A message for a name nothing holds is complained about once and
  dropped, as erts drops one.
- A start is answered only for what this node exports — `node.exportSpawn("module:function/arity", definition)` — with
  the terms the request carried as the definition's args; the request's `{reply, always | error_only | never}` and its
  monitor are read, and a name nothing was exported under answers `{error, {undef, {M, F, A}}}`. A spawn reply carrying
  a pid is not read by OTP 27's own `erlang:spawn_request/4`; the `{reply, error_only}` and monitor path `rpc:call` uses
  works. A peer that reports an error to the group leader of a process started here sends a term this side may not read,
  and that frame is complained about and dropped while the connection carries on.
- A node of this side does not answer a start: `spawn` asks a node that runs BEAM code, and starting a definition of this
  side at a peer waits on a registry. A peer that reports an error to the group leader of a process started here sends a
- Distribution is not encrypted. The cookie authenticates; it does not protect the traffic.
