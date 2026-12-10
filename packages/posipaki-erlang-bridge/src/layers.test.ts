// ── the layers ────────────────────────────────────────────────────────────
//
// Three layers, kept apart by what each may import: the low level (node, mapper, connection, terms) knows nothing of a
// posipaki instance or of actors; the config knows the low level and the instance, and no actor.  A rule that lives in
// a habit lasts until the next hurry, so this reads the files.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL(".", import.meta.url));

/** Every source file under a directory, tests aside. */
function sources(dir: string): string[] {
  return readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return sources(join(dir, entry.name));
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [join(SRC, dir, entry.name)] : [];
  });
}

/** The imports of those files that name something `wanted`, each with the file that made it. */
function reaching(files: string[], wanted: (specifier: string) => boolean): string[] {
  return files.flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/from\s+"([^"]+)"/g)]
      .map((found) => found[1] ?? "")
      .filter(wanted)
      .map((specifier) => `${file.slice(SRC.length)}: ${specifier}`),
  );
}

describe("the low level", () => {
  it("imports neither the config nor the package root", () => {
    const low = [...sources("node"), ...sources("epmd"), ...sources("connection"), ...sources("etf")];

    expect(reaching(low, (said) => said.includes("/config/") || said.endsWith("/index.js"))).toEqual([]);
  });

  it("holds no actor: nothing there is built out of defineActor", () => {
    const low = [...sources("node"), ...sources("epmd"), ...sources("connection"), ...sources("etf")];
    expect(low.filter((file) => readFileSync(file, "utf8").includes("defineActor"))).toEqual([]);
  });
});

describe("the config", () => {
  it("imports no actor", () => {
    expect(reaching(sources("config"), (said) => said.includes("/process/") || said.endsWith("/index.js"))).toEqual(
      [],
    );
  });
});
