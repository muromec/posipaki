# The surfaces, and the two levels

Status: built. A cluster is where nodes are found, a node is the surface, both directions of the protocol
live in the node, and the actor level above it is three makers over one body. Every rule below is the protocol's own,
measured against a live node.

## The division

- **cluster** — where its nodes are found, under the name a node is bound to it by: `name`, `locate`, `epmd`. It holds no
  connection and no table.
- **node** — the surface: what it is (`self`, `cookie`, `creation`, `flags`, `register`, `connectMs`), then the listener,
  the connections to other nodes, the registration with the mapper at its host, pid translation, the monitors in both
  directions, the links, the names it serves, and the starts it asks for.

A cluster without a node is configuration nobody runs: no node, no pids, no addresses. A client that does not want to be
found starts a node with `register: false` and a port the OS picks.

A node is bound to a cluster by name: `startNode({ clusterName: "default", self, cookie, … })`. `makeCluster` is for the
runtime that needs one — it installs the cluster under its name, and every node started with that name uses its `locate`
and its mapper policy. A name nothing was installed under is the defaults: the mapper at each node's own host.

## Two levels, one vocabulary

The node speaks the protocol's words: pids, names, terms. The application speaks posipaki's: process handles.

| the node | what it writes |
| --- | --- |
| `send(pid, body)` | `{2, '', To}`, which carries no sender |
| `sendReg(name, ref, body, from: TermSender)` | `{6, senderPidOf(from), '', name}`: a process of this side is minted, a pid is relayed as it stands |
| `watch(pid)`, `watchName(ref, name)` | `{19, From, ToProc, Ref}`, answered by `{21, FromProc, ToPid, Ref, Reason}` |
| `link(from: PidTerm, to: PidTerm)`, `unlink(from, to)` | `{1, From, To}`, `{4, From, To}` |
| `spawn(ref, {module, function, args})` | `{29, Ref, From, GL, {M, F, Arity}, []}` and the arguments after it |
| `pidOf(process: AnyProcess)` | the pid, and the table a `{2}` resolves against: an address this node answers at |
| `registerProcess(name, process)` | the table a `{6}` resolves against |

## What each verb needs locally

The protocol decides this, not taste:

| verb | needs | why |
| --- | --- | --- |
| `send(pid, …)` | nothing | `{2, '', To}` has no sender field |
| `sendReg(…)` | a process | `{6, From, '', Name}` does, and the receiver is told who sent it |
| `monitor` | a pid of ours | the answer is found by `Ref`, so the pid is only an address |
| `kill` | a pid of ours | `{3, From, To, kill}` carries `From` as a header |
| `link` | **the process that dies** | `{3, To, From, Reason}` ends `From` on this side |

So a shallow ref carries **no** local process. `send`, `monitor` and `kill` need at most an address the node mints for
itself; `link` takes the process as an argument, because the same ref may be held by two actors and each would want its
own end joined.

## The actor level

`process/actor.ts` is one actor over one process on another node: what it is given goes to that process. Three makers are the
same body, and the difference is only where the address comes from.

| maker | where the address comes from |
| --- | --- |
| `makeErlangRef({node, process})` | written where the definition is |
| `makeErlangConnect()` | the fork's args, `{node, process}` |
| `makeErlangFactory({node, module, fname})` | `node.spawn` starts `module:fname`, and the fork's args are that function's parameters |

`fname` states the arity, `sleep/1`, and a parameter count that disagrees with it is refused before the node is
asked. A local process may be one of the parameters: it crosses as its pid, which is how a started process is given
somewhere to answer.

An `ETF {value}` is written to the far process as that value, and an `ETF_RAW {body}` as the term it carries: the same
two messages a served process is handed, in the other direction. `node.pidOf(this.self)` in setup mints the address this
side serves at, and the actor ends when the far process ends, with the same reason. Nothing comes out of it: a term says
where its answer goes, so the value puts `this.self` inside it and the answer arrives at that process.

```
const remote = await this.fork(makeErlangRef({ node: where, process: "watcher" }));
await remote.send({ type: "ETF", value: [this.self, "hi"] });
```

Two handles, split where the protocol does:

| | has | verbs |
| --- | --- | --- |
| `ErlangProcess` | a pid | `send(body)` (`{2}`, no sender), `monitor`, `kill`, `link(process)`, `wait` |
| `ErlangNamedProcess` | a name its node registered | `send(body, from)` (`{6}` names its sender), `monitor` (`{19}` takes a name) |

A name has no pid, so it is not exited and not linked: `{3}` and `{1}` carry pids.

`rpc(ref, {module, function, args}, {timeoutMs})` runs one function on a node and answers what it answered: `{6, From,
'', rex}` carrying `{From, {call, M, F, A}}`, answered `{rex, From, Reply}`. Everything an application wants *asked* of a
node goes through it — `whereis` included — because the distribution protocol has no lookup of its own and the node
knows no question but the ones it is asked:

```ts
const pid = await node.rpc(ref, { module: "erlang", function: "whereis", args: [atom("robot")] });
```

## What this deletes

`ServedProcess` (a hand-written mirror of posipaki's `AnyProcess`), `ErlangProxy`, `RemoteProcess`, `proxyOf` and its
`SEND`, and the cluster's copy of a node's identity: `self`, `cookie`, `creation`, `flags` and `announce`. `announce` is
`register` on the node, and `creation` is drawn by `startNode` and answered on the handle.

## Open

- A name-addressed send says who sends it, and the caller passes the process at that call. A ref minted once and used by
  two actors therefore sends as whoever is asking at the time; whether a ref should instead carry its owner is open.
- A term another node sends that this package cannot read — a bignum, so far — is complained about and dropped rather than
  flattened or refused at the connection.
- An actor stands for a far process and writes to it; what the far side answers is addressed by the term, not by the actor.
  Whether the actor should also own arrivals is open: with one message type both ways, a term to write and a term that
  arrived land in the same mailbox, and telling them apart would need the sender or a `from` in the message.
