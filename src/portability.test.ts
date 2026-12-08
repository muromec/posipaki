// ── the entries a browser may import ───────────────────────────────────────
//
// A bundle that imports one of these reaches every file below it, and a `node:` import anywhere
// in that graph is a builtin the browser cannot resolve — the bundle dies at load, not where the
// code is used.  It happened once: `fileChannel` was exported from `posipaki/port` while its
// module read through `node:fs/promises`, and the docs site's widget stopped building.
//
// A type-only import is fine: it is erased, and a types package legitimately names node's own.

import { readFileSync, existsSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL(".", import.meta.url));

/** What a browser may import: the core, the portable port entry, the portable remote one, and testing. */
const PORTABLE = ["index.ts", "port/index.ts", "remote/index.ts", "testing/index.ts", "hooks.ts", "xfetch.ts"];

/** Every file one entry reaches through the relative imports it makes. */
function reached(entry: string): Set<string> {
  const found = new Set<string>();
  const walk = (file: string): void => {
    if (found.has(file) || !existsSync(file)) return;
    found.add(file);
    const text = readFileSync(file, "utf8");
    for (const [, specifier] of text.matchAll(/(?:from\s+|import\s+)["'](\.[^"']+)["']/g)) {
      const here = resolve(dirname(file), specifier);
      const target = here.endsWith(".js") ? `${here.slice(0, -3)}.ts` : here;
      walk(target);
    }
  };
  walk(resolve(SRC, entry));
  return found;
}

/** The runtime `node:` imports of one file: an `import type` is erased, and a string in a call is not one. */
function nodeImports(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const found: string[] = [];
  for (const line of text.split("\n")) {
    // An import or a re-export is what reaches into node: a name in a call is not.
    if (!/^\s*(?:import|export)\b/.test(line)) continue;
    if (/^\s*import\s+type\b/.test(line)) continue;
    const said = /["'](node:[^"']+)["']/.exec(line);
    if (said !== null) found.push(said[1] ?? "");
  }
  return found;
}

describe("the portable entries", () => {
  it("reach nothing that is node's alone", () => {
    const offenders: string[] = [];
    for (const entry of PORTABLE) {
      for (const file of reached(entry)) {
        for (const specifier of nodeImports(file)) {
          offenders.push(`${relative(SRC, file)}: ${specifier} (from ${entry})`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
