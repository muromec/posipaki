// ── two copies of posipaki in one process ─────────────────────────────────
//
// The marker lives under a registered symbol, so a second copy — a bundle with its own posipaki —
// finds the first copy's note and says so.

import { describe, expect, it } from "vitest";

import { noteCopy } from "./copies.js";
import { SKIP } from "./port/map.js";
import { LIB_VERSION } from "./version.js";

const LOADED = Symbol.for("posipaki:loaded");

describe("copying posipaki into one process", () => {
  it("notes the first copy silently and answers the second with a warning", () => {
    const registry: Record<symbol, unknown> = {};
    expect(noteCopy(registry, "0.1.0")).toBeNull();
    expect(registry[LOADED]).toEqual({ version: "0.1.0" });
    const warning = noteCopy(registry, "0.2.0");
    expect(warning).toContain("0.1.0");
    expect(warning).toContain("0.2.0");
    expect(warning).toContain("external");
  });

  it("keeps the port skip sentinel registered too", () => {
    expect(SKIP).toBe(Symbol.for("posipaki:skip"));
  });

  it("records this copy when the library is imported", () => {
    expect((globalThis as unknown as Record<symbol, unknown>)[LOADED]).toEqual({
      version: LIB_VERSION,
    });
  });
});
