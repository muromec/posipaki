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

## A process this node serves, and another node watching it

Node 1 serves an actor under its own name — `erlangNamed` takes the name when the actor starts, and the node forgets it
when the actor ends:

```
$ node demo/node.ts --name posipaki@10.0.0.2
posipaki@10.0.0.2 listening on 0.0.0.0:46002
posipaki@10.0.0.2 serves posipaki and stays up; ^C stops it
  asked: {whois, #remote<watcher@10.0.0.3.10>}
  asked: exit
  exit: this process ends, and a node watching it is told why
```

Tomato, watching it:

```
$ POSIPAKI_NODE=posipaki@10.0.0.2 erl -name watcher@10.0.0.3 \
    -noshell -eval 'robot:watch(), halt().'
watching posipaki at 'posipaki@10.0.0.2' (#Ref<0.4252275418.591396869.210899>)
whois posipaki: <10603.1.0> (#Ref<0.4252275418.591396869.210955>)
asking <10603.1.0> to exit
down #Ref<0.4252275418.591396869.210899> {posipaki,'posipaki@10.0.0.2'} normal
down #Ref<0.4252275418.591396869.210955> <10603.1.0> normal
```

Nothing asks the other node to watch: the served process answers `whois` with the pid it answers at, and the watcher monitors
that pid itself. A term starts with its opcode, an ask and an answer alike, so `{whois, Pid}` asks and `{whois, Pid}`
answers.

The answer carries the address the watcher used: a watch on a pid is answered with the pid, a watch on a name with the
name. A name is resolved by the node it lives on, once, when the watch arrives, and `noproc` comes back at once when
nothing serves it.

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
