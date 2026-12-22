// ── symbols that travel between copies ───────────────────────────────────
//
// posipaki is bundled into plugins that ship their own copy (the harness's a2a plugin is one).  A marker
// or sentinel a plugin sets must be the same value when the host's copy reads it, so these are registered
// symbols rather than module-local ones.

import { describe, expect, it } from "vitest";

import { markInheritable, PROPAGATE_SENTINEL, STOP_SENTINEL } from "./actor-types.js";

describe("symbols shared across copies of posipaki", () => {
  it("marks a plugin with a registered symbol", () => {
    const plugin = markInheritable((config: unknown) => config, false);
    expect(Object.getOwnPropertySymbols(plugin).map((one) => Symbol.keyFor(one))).toContain(
      "posipaki:inheritable",
    );
  });

  it("keeps the hook sentinels registered", () => {
    expect(STOP_SENTINEL).toBe(Symbol.for("posipaki.stopPropagation"));
    expect(PROPAGATE_SENTINEL).toBe(Symbol.for("posipaki.propagateError"));
  });
});
