# The surfaces, and the two levels

Status: built. Three layers: the node and the terms (low), the config a runtime states about its node (fancy), and the
actors over both. Every rule below is the protocol's own, measured against a live node.

## The division

- **low level** — `startNode` and what it answers: the listener, the connections to other nodes, the registration with
  the mapper at its host, pid translation, the monitors in both directions, the links, the names it serves, the starts it
  asks for, and `locate` (where a node is, asked of the node itself). It knows no posipaki instance and no actor.
- **config** — `posipaki-erlang-bridge/config`: what a run states about its node (`ErlangConfig`, where `"auto"` is a
  value), the same settled (`ErlangLaunch`), and the accessors a run reaches them by. It knows the instance and the low
  level, and no actor.
- **actors** — `makeErlangRef`, `makeErlangConnect`, `makeErlangFactory` and the served-process side: they take a node
  and speak to it.

A node nobody can find is a legitimate node: `startNode({ register: false })` and a port the OS picks.

A node is started from what a run states: `startNode({ name, cookie, epmd?, … })`. The name is a joined one,
`posipaki@host`, and the mapper policy is the node's own: `epmd: { start: "auto" }` serves a mapper here when none
answers.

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

## TLS on the wire

`tls` on `NodeOptions`, `ConnectionOptions` and `ListenOptions` uses Erlang's `inet_tls` protocol: TLS on the node's
epmd port, then the distribution handshake inside it, with four-byte length fields from the first packet rather than
the plaintext wire's two until the ack. epmd itself is plaintext.

| option | what it is |
| --- | --- |
| `certfile`, `keyfile` | this node's certificate and key |
| `cacertfile` | the CA certificates the peer is verified against |
| `verify` | `verify_peer` (default) or `verify_none` |
| `allowedSubjects`, `allowedIssuers` | optional allowlists; each entry matches the certificate's full distinguished name or one of its values |

The check runs after the TLS handshake and before the cookie handshake: with `verify_peer`, a peer without a trusted
certificate is refused. The cookie is still proved inside TLS.

`node.reloadTls()` (and `listener.reloadTls()`) re-reads the same three files, validates the new certificate/key/CA
with `tls.createSecureContext`, and swaps the listener's secure context for future connections; existing
connections keep theirs.  The allowlists are re-read from the options, a file that cannot be read or accepted
rejects and leaves the old context in place, and calling it repeatedly is safe.

`startNode({ ..., tls })`, `open(..., { tls })` and `listen({ ..., tls })` take the options directly. In the config
layer, `ErlangConfig.tls` states them; when it is absent, `tlsFromEnv()` reads `POSIPAKI_TLS_CERTFILE`,
`POSIPAKI_TLS_KEYFILE`, `POSIPAKI_TLS_CACERTFILE`, `POSIPAKI_TLS_VERIFY`, `POSIPAKI_TLS_ALLOWED_SUBJECTS` and
`POSIPAKI_TLS_ALLOWED_ISSUERS` (`TLS_ENV` holds the names). On the Erlang side the same files go in
`-proto_dist inet_tls -ssl_dist_optfile <file>`, with `{server, [...]}` and `{client, [...]}` entries carrying
`certfile`, `keyfile`, `cacertfile` and `verify_peer`.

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
two messages a served process is handed, in the other direction. `ErlangProcess` and `ErlangNamedProcess` are handles in
the sense `posipaki/remote` means: `send` takes one of those messages, `sendRaw` writes a term, `stop` kills a pid, and the
actor over them is `remoteActor`. The finder mints the address this side serves at with `node.pidOf`, and ends the actor
when the far process ends, with the same reason. Nothing comes out of it: a term says where its answer goes, so the value
puts `this.self` inside it and the answer arrives at that process.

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

## A process this node serves

Two plugins, both in the root entry and both glue:

```ts
defineActor({ plugins: [erlangNodePlugin] });            // the node is up before the actor runs
defineActor({ plugins: [erlangNamed("answerer")] });     // served under that name, or under its own when given none
```

`erlangNodePlugin` awaits `erlangNode()` in `beforeStart`, so an actor whose runtime cannot start a node does not run and
its spawn carries the sentence that says why. `erlangNamed` registers the actor in the node's table under an Erlang name
— an atom, refused when the plugin is built if it is not one — and the node forgets the name when the actor ends, so the
name lives exactly as long as the process holding it.

Neither travels to children: a child shares the node its parent started, and a child is not the process its parent named.

## What this deletes

`ServedProcess` (a hand-written mirror of posipaki's `AnyProcess`), `ErlangProxy`, `RemoteProcess`, `proxyOf` and its
`SEND`, and the cluster: `Cluster`, `ClusterOptions`, `makeCluster`, `clusterNamed` and the `cluster` field of a
`NodeRef`. A cluster was configuration with a name and a `locate` function in it; the name is the node's, `locate` is a
method of the node, and what is left of the settings is the config entry's.

## Open

- A name-addressed send says who sends it, and the caller passes the process at that call. A ref minted once and used by
  two actors therefore sends as whoever is asking at the time; whether a ref should instead carry its owner is open.
- A term another node sends that this package cannot read — a bignum, so far — is complained about and dropped rather than
  flattened or refused at the connection.
- An actor stands for a far process and writes to it; what the far side answers is addressed by the term, not by the actor.
  Whether the actor should also own arrivals is open: with one message type both ways, a term to write and a term that
  arrived land in the same mailbox, and telling them apart would need the sender or a `from` in the message.
