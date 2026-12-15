// ── TLS on the distribution wire ───────────────────────────────────────────
//
// Four-byte framing from the first packet, a certificate on each side, and the cookie handshake inside TLS.
// The test certificates are in fixtures/tls; the listener and the dialer here are the same pair the plaintext
// connection tests use, with `tls` set.

import { readFileSync } from "node:fs";
import { connect as tlsConnect } from "node:tls";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import type { Channel } from "posipaki/port";

import { open } from "./connection.ts";
import { listen, type Listener, type ListenOptions } from "./listen.ts";
import { matchesName, type ErlangTlsOptions } from "./tls.ts";
import type { Peer } from "./handshake.ts";
import type { WireMessage } from "./messages.ts";

const COOKIE = "pocookie";
const FIXTURES = fileURLToPath(new URL("./fixtures/tls/", import.meta.url));
const file = (name: string): string => `${FIXTURES}${name}`;

const listeners: Listener[] = [];

afterEach(async () => {
  for (const listener of listeners.splice(0)) await listener.close();
});

const nothing = (): void => undefined;

function serverTls(overrides: Partial<ErlangTlsOptions> = {}): ErlangTlsOptions {
  return {
    certfile: file("server.crt"),
    keyfile: file("server.key"),
    cacertfile: file("ca.crt"),
    verify: "verify_peer",
    ...overrides,
  };
}

function clientTls(overrides: Partial<ErlangTlsOptions> = {}): ErlangTlsOptions {
  return {
    certfile: file("client.crt"),
    keyfile: file("client.key"),
    cacertfile: file("ca.crt"),
    verify: "verify_peer",
    ...overrides,
  };
}

interface Node {
  readonly listener: Listener;
  readonly peers: Peer[];
  readonly refused: string[];
  readonly said: Promise<string>;
  readonly refusedOnce: Promise<string>;
}

async function node(tls: ErlangTlsOptions = serverTls()): Promise<Node> {
  const peers: Peer[] = [];
  const refused: string[] = [];
  let heard: (text: string) => void = nothing;
  let turnedAway: (text: string) => void = nothing;
  const said = new Promise<string>((resolve) => {
    heard = resolve;
  });
  const refusedOnce = new Promise<string>((resolve) => {
    turnedAway = resolve;
  });
  const options: ListenOptions = {
    name: "posipaki@localhost",
    cookie: COOKIE,
    creation: 99,
    timeoutMs: 2_000,
    host: "127.0.0.1",
    port: 0,
    tls,
  };
  const listener = await listen(options, {
    onConnection(peer: Peer, messages: Channel<WireMessage>) {
      peers.push(peer);
      messages.onFrame((message) => {
        if (message.kind !== "message" || message.payload?.kind !== "binary") return;
        heard(Buffer.from(message.payload.bytes).toString("utf8"));
      });
    },
    onRefused(error: Error) {
      refused.push(error.message);
      turnedAway(error.message);
    },
  });
  listeners.push(listener);
  return { listener, peers, refused, said, refusedOnce };
}

describe("TLS connection", () => {
  it("proves the cookie over TLS and hands the connection over", async () => {
    const { listener, peers, said } = await node(
      serverTls({ allowedSubjects: ["peer"], allowedIssuers: ["erlang-test-ca"] }),
    );
    const connection = await open(listener.port, {
      host: "127.0.0.1",
      node: "posipaki",
      cookie: COOKIE,
      name: "probe@localhost",
      creation: 7,
      timeoutMs: 2_000,
      tls: clientTls(),
    });
    expect(connection.peer).toMatchObject({ name: "posipaki@localhost" });
    expect(peers).toMatchObject([{ name: "probe@localhost" }]);

    const ourPid = { kind: "pid" as const, node: "probe@localhost", id: 1, serial: 0, creation: 7 };
    await connection.messages.send({
      kind: "message",
      control: { kind: "regSend", from: ourPid, to: "posipaki" },
      payload: { kind: "binary", bytes: Buffer.from("hi", "utf8") },
    });
    expect(await said).toBe("hi");
    await connection.messages.close("done");
  });

  it("refuses a client that presents no certificate", async () => {
    const { listener, refusedOnce } = await node();
    const socket = tlsConnect({ host: "127.0.0.1", port: listener.port, ca: readFileSync(file("ca.crt")) });
    socket.on("error", () => undefined);
    expect(await refusedOnce).toContain("no certificate");
    socket.destroy();
  });

  it("refuses a client certificate from a CA the listener does not trust", async () => {
    const { listener, refusedOnce } = await node();
    const opened = open(listener.port, {
      host: "127.0.0.1",
      node: "posipaki",
      cookie: COOKIE,
      name: "probe@localhost",
      creation: 7,
      timeoutMs: 1_000,
      tls: clientTls({ certfile: file("other-client.crt"), keyfile: file("other-client.key") }),
    });
    await expect(opened).rejects.toThrow();
    expect(await refusedOnce).toContain("not trusted");
  });

  it("refuses a client subject outside the allowlist", async () => {
    const { listener, refusedOnce } = await node(serverTls({ allowedSubjects: ["peer"] }));
    const opened = open(listener.port, {
      host: "127.0.0.1",
      node: "posipaki",
      cookie: COOKIE,
      name: "probe@localhost",
      creation: 7,
      timeoutMs: 1_000,
      tls: clientTls({ certfile: file("stranger.crt"), keyfile: file("stranger.key") }),
    });
    await expect(opened).rejects.toThrow();
    expect(await refusedOnce).toContain("subject");
  });

  it("refuses a client issuer outside the allowlist", async () => {
    const { listener, refusedOnce } = await node(
      serverTls({
        cacertfile: file("both-ca.crt"),
        allowedSubjects: ["other-peer"],
        allowedIssuers: ["erlang-test-ca"],
      }),
    );
    const opened = open(listener.port, {
      host: "127.0.0.1",
      node: "posipaki",
      cookie: COOKIE,
      name: "probe@localhost",
      creation: 7,
      timeoutMs: 1_000,
      tls: clientTls({ certfile: file("other-client.crt"), keyfile: file("other-client.key") }),
    });
    await expect(opened).rejects.toThrow();
    expect(await refusedOnce).toContain("issuer");
  });

  it("refuses a server whose subject is outside the allowlist", async () => {
    const { listener } = await node();
    await expect(
      open(listener.port, {
        host: "127.0.0.1",
        node: "posipaki",
        cookie: COOKIE,
        name: "probe@localhost",
        creation: 7,
        timeoutMs: 1_000,
        tls: clientTls({ allowedSubjects: ["not-the-server"] }),
      }),
    ).rejects.toThrow(/subject/);
  });

  it("refuses a server certificate from a CA the dialer does not trust", async () => {
    const { listener } = await node();
    await expect(
      open(listener.port, {
        host: "127.0.0.1",
        node: "posipaki",
        cookie: COOKIE,
        name: "probe@localhost",
        creation: 7,
        timeoutMs: 1_000,
        tls: clientTls({ cacertfile: file("other-ca.crt") }),
      }),
    ).rejects.toThrow(/erlang tls/);
  });

  it("matches an allowlist entry against a full name or one of its values", () => {
    expect(matchesName("CN=peer\nO=Example", ["peer"])).toBe(true);
    expect(matchesName("CN=peer\nO=Example", ["CN=peer, O=Example"])).toBe(true);
    expect(matchesName("CN=peer\nO=Example", ["O=Example"])).toBe(true);
    expect(matchesName("CN=peer\nO=Example", ["other"])).toBe(false);
  });
});
