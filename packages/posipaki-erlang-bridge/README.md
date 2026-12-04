# posipaki-erlang-bridge

Talk to an Erlang node over its own distribution protocol: find it with epmd, prove the cookie, and exchange BEAM terms
— as a client that sends one message, as an actor that stands for a process on another node, or as a node that answers.

The medium is a posipaki port channel (`socketChannel` from `posipaki/port/node`). Everything the protocol needs above it
is written in this package.

## What you can do

- Send a term to a pid or a registered name on another node, and read the answer.
- Serve an actor as a process that node can address, by name and by pid.
- Watch, link, kill and start processes on another node, and be watched and linked by it.
- Run a node of this side: a listener, a mapper when none answers, and a name other nodes can look up.
- Let another node start a process at this one: an exported definition, started by `{Module, Function, Args}`.
- Answer `rpc:call` from a stock node — `erlang:node/0`, `whereis/1`, `processes/0`, and whatever else the table holds.

## A term to another node, and the answer back

```ts
const node = await startNode({ self: "probe@10.0.0.2", cookie, register: false });
const remote = await makeErlangRef({ node: nodeRef("robot", "10.0.0.3"), process: "hello_echo" }).spawn(undefined);
await remote.send({ type: "ETF_RAW", body: toTerm([Symbol.for("hello"), aProcess, "hi"], (p) => node.pidOf(p)) });
```

`makeErlangRef` is the actor that stands for that process: an `ETF_RAW` is the term it writes, and the actor ends when that
process does. A caller holding a value converts it with `toTerm`, which turns a process handle into the pid the term must
carry. `makeErlangConnect` takes the address from the fork's args instead, and `makeErlangFactory` starts a function on
another node.

## Serving a process

```ts
const node = await startNode({ self: "posipaki@10.0.0.2", cookie });
node.registerProcess("posipaki", answerer);    // an ordinary posipaki actor
```

The process is handed each term as a value, and answers with an ordinary send: an answer names the address it goes to, so
a served process is never given a channel to write on.

## What a handler is handed

A process this node delivers to gets the term as a value: `<<"back">>` a `Uint8Array`, an Erlang string a JS `string`, an
atom a `Symbol.for(...)`, a tuple an array. `{ type: "ETF", value, raw }` carries the term beside it, and
`registerProcess(..., { raw: true })` skips the conversion for a process that wants terms. Outward:
`send(value)` converts, `sendRaw(term)` does not.

## A process another node may start, and the calls it serves

```ts
node.exportSpawn("greeter:start/1", Greeter);     // {greeter, start, [Term]} starts it, with the terms as its args
await startRpc(node, erlangFunctions(node));      // rpc:call, from OTP 23 and later as from an older node
```

An exported definition is given the terms the spawn request carried, and answers its pid. `startRpc` is optional and
separate: it registers `rex` and exports `erpc:execute_call/4`, which is what a stock node's `rpc:call` reaches for.

## Where to read next

| file | what it holds |
| --- | --- |
| `FEATURES.md` | what this can do, and what it cannot |
| `ETF_TERMS.md` | values, terms, and the helpers that build them |
| `docs/demo.md` | the walkthrough against a real Erlang node, both directions |
| `docs/api.md` | the surfaces: cluster, node, and the actor level |
| `STRUCTURE.md` | the five folders, file by file |
| `docs/remote-seam.md` | how this fits posipaki's remote layer |

`robot.erl` at the package root is the Erlang side of the demos.
