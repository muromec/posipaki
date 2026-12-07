# The demos

Four small programs against a real Erlang node, and the Erlang node they talk to. Everything here runs from this folder.

| file | what it is |
| --- | --- |
| `robot.erl` | the Erlang side: `hello_echo` answers by name, and `watch/0` watches a process of a posipaki node |
| `client.ts` | asks one name on a node and prints the answer |
| `node.ts` | a node of this host that serves a process another node can address |
| `factory.ts` | a node another node may ask to start a process, and that answers `rpc:call` |
| `answerer.ts` | the process the two serving demos serve: it answers `hi`, `whois` and `exit` |
| `args.ts`, `settings.ts` | the client's command line, and the one fact it shares with `robot.erl` |

## What you need

A runtime (`bun`, or `node`), Erlang with `erlc` and `erl` on the path, and a cookie: `erl` writes `~/.erlang.cookie` on its
first run, and this side reads the same file. Nothing has to be configured for any of the demos — no ports, no names, no
cookies on a command line.

## A term out, the answer back

In one terminal:

```
erlc robot.erl
erl -sname robot -noshell -eval 'robot:start().'
```

In another:

```
node client.ts
asking hello_echo on robot@<this host>: "hi"
hello hi
```

`client.ts --to-node robot@somemachine --to hello_echo` asks a node on another machine, and another name on it. If nothing
answers, the program says what to start — that is the whole failure mode.

## A process this node serves

```
node node.ts
posipaki@<this host>.<domain> serves posipaki on port 46002; ^C stops it
```

A peer addresses it as `posipaki@<the same name>`. With `robot.erl` on that machine:

```
POSIPAKI_NODE=posipaki@<this host>.<domain> erl -name watcher@<that host> -noshell -eval 'robot:watch(), halt().'
watching posipaki at 'posipaki@…' (#Ref<…>)
whois posipaki: <10603.1.0> (#Ref<…>)
asking <10603.1.0> to exit
down #Ref<…> {posipaki,'posipaki@…'} normal
```

The node's name here is a long one, derived from the hostname and the resolver's domain, so the peer is a `-name` node.

## A process another node starts

```
node factory.ts
posipaki@<this host>.<domain> answers answerer:start/0 and rpc:call; ^C stops it
```

From a peer, `rpc:call` now answers `erlang:whereis/1` and friends, and a spawn request for `answerer:start/0` is
answered with a pid instead of `noproc`.

## What is not here

No supervisor, no restart, no persistence: these are the two directions of the protocol and the actor layer over them.
`docs/demo.md` is the long version, with the wire frames behind each step.
