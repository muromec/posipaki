// ── a node with TLS ────────────────────────────────────────────────────────
//
// `startNode({ tls })` puts the same settings on the listener and on connections the node opens.  Two nodes on
// loopback prove both directions without a mapper: one listens, the other locates it by the port the test sets.

import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { nodeRef } from "./refs.ts";
import { startNode, type ErlangNode } from "./node.ts";
import type { ErlangTlsOptions } from "../connection/tls.ts";

const COOKIE = "pocookie";
const FIXTURES = fileURLToPath(new URL("../connection/fixtures/tls/", import.meta.url));
const file = (name: string): string => `${FIXTURES}${name}`;

const tls: ErlangTlsOptions = {
  certfile: file("server.crt"),
  keyfile: file("server.key"),
  cacertfile: file("ca.crt"),
  verify: "verify_peer",
  allowedSubjects: ["localhost"],
  allowedIssuers: ["erlang-test-ca"],
};

const running: ErlangNode[] = [];

afterEach(async () => {
  for (const node of running.splice(0).reverse()) await node.close().catch(() => undefined);
});

describe("a node with TLS", () => {
  it("listens and connects over TLS", async () => {
    const server = await startNode({
      name: "tls-server@127.0.0.1",
      cookie: COOKIE,
      register: false,
      host: "127.0.0.1",
      port: 0,
      tls,
    });
    running.push(server);

    const client = await startNode({
      name: "tls-client@127.0.0.1",
      cookie: COOKIE,
      register: false,
      host: "127.0.0.1",
      port: 0,
      tls,
    });
    running.push(client);
    client.locate = async () => server.port;

    const channel = await client.channel(nodeRef("tls-server", "127.0.0.1"));
    expect(channel).toBeDefined();
  });
});
