// ── a node, as it is named ────────────────────────────────────────────────
//
// Nothing here has a runtime: what a reference is, and how a joined name is spelled, are the whole of the file.

import { describe, expect, it } from "vitest";

import { nodeName, nodeRef, refFromName, refOf } from "./refs.ts";

describe("a node's name", () => {
  it("is one atom on the wire, and two fields in a reference", () => {
    const ref = nodeRef("robot", "192.168.88.20");
    expect(nodeName(ref)).toBe("robot@192.168.88.20");
    expect(refFromName("robot@192.168.88.20")).toEqual(ref);
    expect(refOf({ kind: "pid", node: "robot@192.168.88.20", id: 1, serial: 0, creation: 7 })).toEqual(ref);
  });

  it("is refused when it names no host", () => {
    expect(() => refFromName("nobody")).toThrow("nobody is not a node name: it has no host");
  });
});
