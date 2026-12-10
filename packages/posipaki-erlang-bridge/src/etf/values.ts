// ── values: what a handler works with ───────────────────────────────────────
// A term is the wire's shape and a value is the handler's. The two convert one to one and back: a binary is a
// `Uint8Array`, an Erlang string is a JS `string`, an atom is a symbol, a tuple is an array, a list is an `ErlangList`
// (an array is a tuple, so a list has to say so), a pid is a process handle, and a map is a `Map`.
//
// Nothing is guessed: a shape with no value form is refused with a sentence rather than flattened into one.

import { isProcess, type AnyProcess } from "posipaki";

import type { ErlangProcess, VisibleTerm } from "../process/processes.ts";
import { atom, binary, integer, isRawEtf, list, map as mapTerm, rawEtf, tuple, type Term } from "./terms.ts";

/** An Erlang list, which an array cannot stand for because an array is a tuple. */
export class ErlangList {
  constructor(
    readonly items: readonly Value[],
    /** What the list ends in when that is not `[]`: an Erlang cons, `[alias | Ref]`. */
    readonly tail?: Value,
  ) {}
}

/** What a handler works with, both ways. */
export type Value =
  | number
  | string
  | symbol
  | Uint8Array
  | readonly Value[]
  | ErlangList
  | ReadonlyMap<Value, Value>
  | AnyProcess
  | ErlangProcess
  /** A term built as one: what a helper returns, written as it stands rather than converted. */
  | Term;

/** The value a term is read as. */
export function toValue(term: VisibleTerm): Value {
  switch (term.kind) {
    case "atom":
      return Symbol.for(term.name);
    case "int":
    case "float":
      return term.value;
    case "binary":
      return term.bytes;
    case "string":
      return term.value;
    case "tuple":
      return term.items.map(toValue);
    case "list":
      return new ErlangList(
        term.items.map(toValue),
        term.tail === undefined ? undefined : toValue(term.tail),
      );
    case "map":
      return new Map(term.pairs.map(([key, value]): [Value, Value] => [toValue(key), toValue(value)]));
    case "process":
      return term.handle;
    case "remote":
      return term.process;
    default:
      throw new Error(`a ${term.kind} term has no value form: send it with sendRaw, or read it from the raw term`);
  }
}

/** The term a value is written as; a process of this side is minted an address by `pidOf`. */
export function toTerm(value: Value, pidOf: (process: AnyProcess) => Term): Term {
  // A term built as one — by a helper, or marked with `rawEtf` — is written as it stands; everything below it goes with it.
  if (isRawEtf(value)) return value;
  if (typeof value === "symbol") {
    const name = value.description;
    if (name === undefined) throw new Error("a symbol without a description cannot be an atom");
    return atom(name);
  }
  if (typeof value === "string") return { kind: "string", value };
  if (typeof value === "number") return integer(value);
  if (value instanceof Uint8Array) return binary(value);
  if (value instanceof ErlangList) {
    const items = value.items.map((item) => toTerm(item, pidOf));
    if (value.tail === undefined) return list(...items);
    return rawEtf({ kind: "list", items, tail: toTerm(value.tail, pidOf) });
  }
  if (value instanceof Map) {
    return mapTerm(...[...value.entries()].map(([key, item]): [Term, Term] => [toTerm(key, pidOf), toTerm(item, pidOf)]));
  }
  if (Array.isArray(value)) return tuple(...(value as readonly Value[]).map((item) => toTerm(item, pidOf)));
  if (typeof value === "object" && value !== null) {
    if (isProcess(value)) return pidOf(value);
    if ("pid" in value) return (value as ErlangProcess).pid;
  }
  throw new Error(`${typeof value} has no term form: send it with sendRaw`);
}
