// ── values, and the terms they come from ────────────────────────────────────
// The rule is one term per value and one value per term, so every case here is a round trip: a term is read as a value
// and written back as the term it was, and the two shapes that have no counterpart are refused rather than flattened.

import { describe, expect, it } from "vitest";
import { defineActor } from "posipaki";

import { atom, binary, integer, isRawEtf, list, map, pid, rawEtf, tuple, type Term } from "../etf/terms.ts";
import { ErlangList, toTerm, toValue, type Value } from "../etf/values.ts";
import type { ErlangProcess, VisibleTerm } from "../process/processes.ts";

const Spawned = defineActor({ name: "spawned", handlers: {} });
const pidOf = (): Term => pid("me", 1, 0, 7);
const written = (value: Value): Term => toTerm(value, pidOf);
const read = (term: VisibleTerm): Value => toValue(term);

describe("the value a term is read as", () => {
  it("reads each shape as the value that does not need a marker", () => {
    expect(read(atom("hello"))).toBe(Symbol.for("hello"));
    expect(read(binary(Buffer.from("back", "utf8")))).toBeInstanceOf(Uint8Array);
    expect(read({ kind: "string", value: "back" })).toBe("back");
    expect(read(integer(42))).toBe(42);
    expect(read(tuple(atom("ok"), integer(1)))).toEqual([Symbol.for("ok"), 1]);
    expect(read(map([atom("k"), integer(1)]))).toEqual(new Map([[Symbol.for("k"), 1]]));
  });

  it("reads a list as an ErlangList, because an array is a tuple", () => {
    const read1 = read(list(integer(98), integer(97)));
    expect(read1).toBeInstanceOf(ErlangList);
    expect((read1 as ErlangList).items).toEqual([98, 97]);
  });

  it("refuses a term it has no value for", () => {
    expect(() => read({ kind: "ref", node: "there", bytes: Buffer.from([1]) })).toThrow(/no value form/);
  });
});

describe("the term a value is written as", () => {
  it("writes each value back as the term it was read from", () => {
    expect(written(Symbol.for("hello"))).toEqual(atom("hello"));
    expect(written(new Uint8Array([98, 97]))).toEqual(binary(Buffer.from([98, 97])));
    expect(written("back")).toEqual({ kind: "string", value: "back" });
    expect(written(42)).toEqual(integer(42));
    expect(written([Symbol.for("ok"), 1])).toEqual(tuple(atom("ok"), integer(1)));
    expect(written(new ErlangList([98, 97]))).toEqual(list(integer(98), integer(97)));
    expect(written(new Map([[Symbol.for("k"), 1]]))).toEqual(map([atom("k"), integer(1)]));
  });

  it("mints an address for a process of this side, and writes a pid of the other side as it is", async () => {
    const process = await Spawned.spawn(undefined);
    expect(written(process)).toEqual(pid("me", 1, 0, 7));
    const there: ErlangProcess = {
      pid: pid("there", 9, 0, 3),
      state: null,
      subscribe: () => () => undefined,
      send: async () => undefined,
      sendRaw: async () => undefined,
      stop: async () => undefined,
      isConnected: () => true,
      hasEnded: () => false,
      monitor: () => new Promise(() => undefined),
      kill: async () => undefined,
      link: async () => undefined,
      wait: () => new Promise(() => undefined),
    };
    expect(written(there)).toEqual(pid("there", 9, 0, 3));
  });

  it("refuses a value it has no term for", () => {
    expect(() => written(Symbol())).toThrow(/without a description/);

  });
});
describe("a term carried inside a value", () => {
  it("is written as it stands, and everything around it still converts", () => {
    const inside = tuple(atom("tags"), integer(1));
    const value: Value = [Symbol.for("hello"), inside, 2];
    expect(written(value)).toEqual(tuple(atom("hello"), tuple(atom("tags"), integer(1)), integer(2)));
  });

  it("is marked by every helper, so a hand-built container is not needed", () => {
    expect(isRawEtf(atom("x"))).toBe(true);
    expect(isRawEtf(tuple())).toBe(true);
    expect(isRawEtf(binary(Buffer.from("x")))).toBe(true);
  });

  it("takes a literal marked with rawEtf, and refuses one that is not marked", () => {
    expect(written(rawEtf({ kind: "atom", name: "hand" }))).toEqual(atom("hand"));
    expect(() => written({ ...atom("loose") })).toThrow(/no term form/);
  });
});
