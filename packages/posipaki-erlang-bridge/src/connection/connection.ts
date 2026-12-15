// ── a connection to a node ──────────────────────────────────────────────────
//
// Three facts make a connection: the port the node listens on, which epmd knows; the bytes as frames; and the frames
// as messages with a handshake in between. This is that composition in one place, so a caller says a host, a node
// name and a cookie, and gets a channel of messages.
//
// `open` is the same connection to a port already known. It is separate because epmd's answer is the one part a test
// cannot stand in for: everything above it can be flown against a socket a test is listening on.
//
// With `tls`, the socket is TLS from the start and the frames are four-byte length fields from the first packet, the
// way Erlang's `inet_tls` wire frames them.

import type { Channel } from "posipaki/port";
import { socketChannel } from "posipaki/port/node";

import { epmdPort } from "../epmd/epmd.ts";
import { wrapEpmdFrame } from "./frame.ts";
import { DEFAULT_TIMEOUT_MS, initiate, MANDATORY_FLAGS, type Peer } from "./handshake.ts";
import { withMeaning, type WireMessage } from "./messages.ts";
import { loadTls, tlsChannel, type ErlangTlsOptions } from "./tls.ts";

const EPMD_PORT = 4369;

export interface ConnectionOptions {
  readonly host: string;
  /** The node's name in epmd, without a host: `robot` for `robot@tomato`. */
  readonly node: string;
  readonly cookie: string;
  /** The name this side claims. Default `posipaki@<host>`, which is short enough for a `-sname` node. */
  readonly name?: string;
  /** Bits 32-63 and 0-31 of the flags word this side offers, in the order the wire writes them. */
  readonly flags?: readonly [high: number, low: number];
  /** This node's incarnation. The caller keeps it: every pid it writes afterwards has to carry the same value. */
  readonly creation: number;
  readonly timeoutMs?: number;
  /** TLS settings for the node port.  Omitted: the plaintext distribution protocol. */
  readonly tls?: ErlangTlsOptions;
}

/** A connection, once the cookie is proved both ways. */
export interface Connection {
  /** The messages, from here on speaking the node's own vocabulary. */
  readonly messages: Channel<WireMessage>;
  /** What the node called itself in its challenge. */
  readonly peer: Peer;
}

/** A connection to the node epmd knows as `node` on `host`. */
export async function connect(options: ConnectionOptions): Promise<Connection> {
  const port = await epmdPort(await socketChannel({ host: options.host, port: EPMD_PORT }), {
    host: options.host,
    name: options.node,
  });
  return open(port, options);
}

/** A connection to a node listening on `port`, which is what a caller that already knows where it is wants. */
export async function open(port: number, options: ConnectionOptions): Promise<Connection> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const wire =
    options.tls === undefined
      ? await socketChannel({ host: options.host, port })
      : await tlsChannel(loadTls(options.tls), options.host, port, timeoutMs);
  const frames = wrapEpmdFrame(wire, options.tls === undefined ? 2 : 4);
  const messages = withMeaning(frames);
  const peer = await initiate(
    { frames, messages },
    {
      name: options.name ?? `posipaki@${options.host}`,
      cookie: options.cookie,
      flags: options.flags ?? MANDATORY_FLAGS,
      creation: options.creation,
      timeoutMs,
    },
  );
  return { messages, peer };
}
