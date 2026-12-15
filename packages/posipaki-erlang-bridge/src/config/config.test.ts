// ── the configuration a runtime states ─────────────────────────────────────
//
// The ladders, one rung at a time, without a node anywhere: a name stated, from the environment, or discovered
// from what the machine says about itself; a cookie stated, from the file, or made when the file is missing.

import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { activePosipaki, createPosipaki, setActivePosipaki } from "posipaki";

import {
  NAME_VAR,
  TLS_ENV,
  tlsFromEnv,
  cookie,
  cookieFrom,
  domainOf,
  nameFrom,
  nodeName,
  setCookie,
  setErlangConfig,
  setNodeName,
  settledName,
} from "./index.ts";

describe("domainOf", () => {
  it("takes a domain line, then a search list's first entry", () => {
    expect(domainOf("nameserver 1.1.1.1\ndomain mashamazanova.com\n")).toBe("mashamazanova.com");
    expect(domainOf("search xhost.muromec.nl mashamazanova.com\n")).toBe("xhost.muromec.nl");
    expect(domainOf("nameserver 1.1.1.1\n")).toBe(undefined);
  });
});

describe("nameFrom", () => {
  it("takes a stated name as it stands", () => {
    expect(nameFrom("robot@tomato", "delulu", "")).toBe("robot@tomato");
  });

  it("completes a bare name with this host", () => {
    expect(nameFrom("robot", "delulu", "")).toBe("robot@delulu");
  });

  it("derives a long name from the kernel hostname and the domain", () => {
    expect(nameFrom(undefined, "delulu", "domain mashamazanova.com\n")).toBe("posipaki@delulu.mashamazanova.com");
  });

  it("takes a hostname that already carries its domain", () => {
    expect(nameFrom(undefined, "delulu.mashamazanova.com", "")).toBe("posipaki@delulu.mashamazanova.com");
  });

  it("falls back to the short name, and complains about the default", () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(nameFrom(undefined, "delulu", "")).toBe("posipaki@delulu");
    expect(warned.mock.calls[0]?.[0]).toMatch(/no domain for delulu/);

    warned.mockRestore();
  });
});

describe("settledName", () => {
  const before = process.env[NAME_VAR];
  afterEach(() => {
    if (before === undefined) delete process.env[NAME_VAR];
    else process.env[NAME_VAR] = before;
  });

  it("takes the environment when the config says nothing, and the config over it", () => {
    process.env[NAME_VAR] = "envnode@there";

    expect(settledName({})).toBe("envnode@there");
    expect(settledName({ name: "cfg@here" })).toBe("cfg@here");
  });
});

describe("cookieFrom", () => {
  it("takes a stated value, and `auto` is the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "posipaki-cookie-"));
    const file = join(dir, "cookie");
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(cookieFrom("stated", file)).toBe("stated");

    const made = cookieFrom("auto", file);
    expect(made).toMatch(/^[0-9a-f]{20}$/);
    expect(readFileSync(file, "utf8").trim()).toBe(made);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(cookieFrom(undefined, file)).toBe(made);
    expect(warned.mock.calls[0]?.[0]).toMatch(/no cookie at/);

    warned.mockRestore();
  });
});

describe("the instance's erlang settings", () => {
  it("answers what a run stated, and keeps it on the instance", () => {
    setActivePosipaki(createPosipaki());

    setNodeName("router@here");
    setCookie("shared");

    expect(nodeName()).toBe("router@here");
    expect(cookie()).toBe("shared");
    expect(activePosipaki().erlang?.config).toEqual({ name: "router@here", cookie: "shared" });
  });

  it("starts with nothing, so a fresh instance inherits nothing", () => {
    setActivePosipaki(createPosipaki());

    expect(activePosipaki().erlang).toBe(undefined);
  });

  it("states several fields at once, and the single setters merge instead of replacing", () => {
    setActivePosipaki(createPosipaki());

    setErlangConfig({ register: false, rpc: false });
    setNodeName("router@here");
    setCookie("shared");

    expect(activePosipaki().erlang?.config).toEqual({
      register: false,
      rpc: false,
      name: "router@here",
      cookie: "shared",
    });
  });
});

describe("tlsFromEnv", () => {
  it("is undefined when none of the three files is named", () => {
    expect(tlsFromEnv({})).toBe(undefined);
  });

  it("reads the files, the verify mode and the comma-separated allowlists", () => {
    expect(
      tlsFromEnv({
        [TLS_ENV.certfile]: "/certs/node.crt",
        [TLS_ENV.keyfile]: "/certs/node.key",
        [TLS_ENV.cacertfile]: "/certs/ca.crt",
        [TLS_ENV.verify]: "verify_peer",
        [TLS_ENV.allowedSubjects]: "signer, worker",
        [TLS_ENV.allowedIssuers]: "prsquare-auth",
      }),
    ).toEqual({
      certfile: "/certs/node.crt",
      keyfile: "/certs/node.key",
      cacertfile: "/certs/ca.crt",
      verify: "verify_peer",
      allowedSubjects: ["signer", "worker"],
      allowedIssuers: ["prsquare-auth"],
    });
  });

  it("requires the three files together and refuses an unknown verify mode", () => {
    expect(() => tlsFromEnv({ [TLS_ENV.certfile]: "/certs/node.crt" })).toThrow(/TLS_KEYFILE/);
    expect(() =>
      tlsFromEnv({
        [TLS_ENV.certfile]: "/certs/node.crt",
        [TLS_ENV.keyfile]: "/certs/node.key",
        [TLS_ENV.cacertfile]: "/certs/ca.crt",
        [TLS_ENV.verify]: "maybe",
      }),
    ).toThrow(/verify_peer or verify_none/);
  });
});
