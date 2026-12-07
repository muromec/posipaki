# Both directions, against a real Erlang node

The demos in this package talk to `robot.erl`, a small Erlang node that answers by name. It runs on the machine this side
addresses, which is this one unless `--to-node` says otherwise:

```
erlc robot.erl
erl -sname robot -noshell -eval 'robot:start().'
```

`-sname` claims the node as `robot@<this host>`, and this side claims `posipaki@<this host>` the same way: two short names
on one machine, neither of them an address. `robot.erl` registers `hello_echo`, which answers `<<"hello ", Text>>` to a
binary and `"hello " ++ Text` to an Erlang string, so a caller may send text in either shape. `robot:watch()` is the other
direction, run from a node of its own.

Every node here reads its own `~/.erlang.cookie`, which `erl` writes on its first run: the file is what two machines
agree on, and no command line carries the value.

## A term out, the answer back

```
$ node demo/client.ts
asking hello_echo on robot@<this host>: "hi"
hello hi
```

`--to-node` names the node, a short name on this machine (`robot`) or a whole one for another machine
(`robot@somemachine`), and `--to` names the registered process on it (`hello_echo`). The term says `hi`: a demo is about
the way there, not the words.

The client is a program built on `demo/cli.ts`, an actor that holds the proxy and ends when the answer arrives.

## A process this node serves

`node demo/node.ts` starts a node on this machine and serves one actor under the name `robot.erl` watches by default.
Nothing is configured: the name is the kernel hostname with the resolver's domain, the cookie is `~/.erlang.cookie`, and
a mapper is started here when none answers. The actor takes its name from the plugin, and the node forgets it when the
actor ends:

```
$ node demo/node.ts
posipaki@delulu.mashamazanova.com serves posipaki on port 46217; ^C stops it
  asked: {whois, #remote<watcher@delulu.mashamazanova.com.10>}
  asked: exit
  exit: this process ends, and a node watching it is told why
```

That is a long name, so a peer addresses it as `posipaki@delulu.mashamazanova.com` with `robot:watch()` from a `-name`
node. `demo/node.ts` is the same program that used to take `--name`, `--host` and `--port`: the config entry answers all
three now, and a run that wants another name says so in `instance.erlang.config` rather than on a command line.

## A process another node starts

`node demo/factory.ts` is the other half: it exports `answerer:start/0` and serves `rpc:call`, so a peer that asks for a
process is handed a pid instead of `noproc`. It is a demo of the two surfaces a *served* node offers a peer — a spawn
request and the node's own answers — and it stays up until stopped.

## Starting a process on another node

```
const started = await node.spawn(nodeRef("robot", "10.0.0.3"), {
  module: "timer",
  function: "sleep",
  args: [integer(200)],
});
console.log(started.address.kind);          // pid: what the protocol carries
console.log(show(await started.wait()));    // normal
```

Erlang's vocabulary, not this package's: a module and a function name what runs. A module that is not there is not
refused — the process starts and dies with `undef`, and a watch set after that answers `noproc`.

## Tests

`bun test` in the package runs every layer's tests: memory channels for the framing and the meaning, real sockets for the
connections, and a real node on a port of its own for what a node serves.
