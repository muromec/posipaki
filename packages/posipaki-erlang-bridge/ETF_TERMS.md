# Values, terms, and the helpers that build them

A handler works with **values**; the protocol carries **terms**. The two convert one to one, in both directions, and
nothing is guessed: a shape with no counterpart is refused with a sentence.

## The conversion

| term | value |
| --- | --- |
| `<<"back">>` (binary) | `Uint8Array` |
| `"back"` (Erlang string, a char list) | `string` |
| `hello` (atom) | `Symbol.for("hello")` |
| `42`, `1.5` | `number` |
| `{hello, Pid}` (tuple) | `[Symbol.for("hello"), Pid]` |
| `[a, b]` (list) | `ErlangList` — an array is a tuple, so a list says so |
| `#{k => 1}` (map) | `Map` |
| a pid | a process handle: `send`, `monitor`, `kill`, `link`, `wait` |

The same table backwards on the way out, with one rule on top: a term that was **built as a term** is written as it
stands and not converted. That is what the helpers below are for.

## The helpers

Every helper marks what it returns, so a term can be dropped into a value wherever a raw shape is wanted.

```ts
import { atom, binary, integer, list, map, pid, rawEtf, reference, tuple } from "posipaki-erlang-bridge";

atom("hello")                     // hello
integer(42)                       // 42
binary(Buffer.from("back"))       // <<"back">>
tuple(atom("hello"), integer(1))  // {hello, 1}
list(integer(1), integer(2))      // [1, 2]
map([atom("k"), integer(1)])      // #{k => 1}
pid("robot@10.0.0.3", 157, 0, 9)  // <157.0.0> on that node
reference("robot@10.0.0.3", 9)    // a reference
```

An Erlang *string* has no helper: a JS string already is one — `"back"` goes out as `"back"`, a char list.

`rawEtf` marks a term you built yourself, which is what a literal needs:

```ts
rawEtf({ kind: "atom", name: "hand" })
```

The mark is a symbol property, `Symbol.for("etf.raw")`, and it is not enumerable — equality checks and `JSON.stringify`
never see it. `isRawEtf(value)` answers whether one is marked.

## A term inside a value

```ts
await remote.send([Symbol.for("hello"), this.self, tuple(atom("tags"), integer(1))]);
```

The array is a tuple, `Symbol.for("hello")` an atom, `this.self` a pid, and the third element goes out as the tuple it
was built as — everything around it still converts. A handle inside a marked term is still written as its pid: the mark
stops conversion, not resolution.

## Which shape arrives

A served process is handed `{ type: "ETF", value, raw }`: the value, and the term it came from for what a value cannot
say (a reference, an improper list). `registerProcess(name, process, { raw: true })` and
`exportSpawn(name, definition, { raw: true })` hand the term itself as `{ type: "ETF_RAW", body }` instead — that is what
a protocol-level actor, like the RPC server, wants.

Outward: `send(value)` converts, `sendRaw(term)` does not.

## What is refused

- A term with no value: a reference, in the incoming direction — `toValue` says so rather than inventing a value.
- A value with no term: a function, a promise, a class instance — `toTerm` says so rather than flattening it.
- A term that is not marked, inside a value: `toTerm` refuses it, because a bare `{ kind: … }` could as well be data.
