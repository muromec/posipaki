// ── a node with TLS ────────────────────────────────────────────────────────
//
// `startNode({ tls })` puts the same settings on the listener and on connections the node opens.  Two nodes on
// loopback prove both directions without a mapper: one listens, the other locates it by the port the test sets.

import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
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
const tempDirs: string[] = [];

afterEach(async () => {
  for (const node of running.splice(0).reverse()) await node.close().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function peerFingerprint(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = tlsConnect({
      host: "127.0.0.1",
      port,
      ca: readFileSync(file("ca.crt")),
      cert: readFileSync(file("client.crt")),
      key: readFileSync(file("client.key")),
      rejectUnauthorized: false,
    });
    socket.once("error", reject);
    socket.once("secureConnect", () => {
      const fingerprint = socket.getPeerCertificate().fingerprint256;
      socket.destroy();
      resolve(fingerprint);
    });
  });
}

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

  it("reloads its listener's certificate from disk", async () => {
    const dir = mkdtempSync(join(tmpdir(), "node-tls-reload-"));
    tempDirs.push(dir);
    copyFileSync(file("server.crt"), join(dir, "server.crt"));
    copyFileSync(file("server.key"), join(dir, "server.key"));
    const server = await startNode({
      name: "tls-reload@127.0.0.1",
      cookie: COOKIE,
      register: false,
      host: "127.0.0.1",
      port: 0,
      tls: {
        certfile: join(dir, "server.crt"),
        keyfile: join(dir, "server.key"),
        cacertfile: file("ca.crt"),
        verify: "verify_peer",
      },
    });
    running.push(server);
    const before = await peerFingerprint(server.port);

    copyFileSync(file("stranger.crt"), join(dir, "server.crt"));
    copyFileSync(file("stranger.key"), join(dir, "server.key"));
    await server.reloadTls();

    expect(await peerFingerprint(server.port)).not.toBe(before);
  });

  it("refuses reloadTls when the node is listening in plaintext", async () => {
    const server = await startNode({
      name: "plain-reload@127.0.0.1",
      cookie: COOKIE,
      register: false,
      host: "127.0.0.1",
      port: 0,
    });
    running.push(server);
    await expect(server.reloadTls()).rejects.toThrow(/not listening with TLS/);
  });
});
