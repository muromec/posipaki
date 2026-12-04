// ── the command line ──────────────────────────────────────────────────────
//
// What a run is asked to do, and what it says when it cannot tell. No process, no socket: the strings a shell would
// hand over, and the facts a run needs.

import { describe, expect, it } from "vitest";

import { parseArgs } from "./args.ts";
import { nameOf, shortHost } from "./settings.ts";

describe("parseArgs", () => {
  it("answers the defaults when it is given nothing", () => {
    expect(parseArgs([])).toEqual({
      node: { cluster: "default", node: "robot", host: shortHost() },
      to: "hello_echo",
      self: nameOf(),
    });
  });

  it("takes a short node name on this host, or a whole one", () => {
    expect(parseArgs(["--to-node", "probe"]).node).toEqual({ cluster: "default", node: "probe", host: shortHost() });
    expect(parseArgs(["--to-node", "probe@10.0.0.2"]).node).toEqual({
      cluster: "default",
      node: "probe",
      host: "10.0.0.2",
    });
  });

  it("sends to the name a run names, and to hello_echo when it names none", () => {
    expect(parseArgs(["--to", "probe"]).to).toBe("probe");
  });

  it("refuses a word that is not a flag", () => {
    expect(() => parseArgs(["10.0.0.2"])).toThrow("this program takes flags only, and '10.0.0.2' is not one");
  });

  it("refuses a flag it does not have, and says which it does", () => {
    expect(() => parseArgs(["--message", "hi"])).toThrow("there is no --message: this program has --to-node, --to");
  });

  it("refuses a flag with nothing after it", () => {
    expect(() => parseArgs(["--to"])).toThrow("--to needs a value");
  });
});
