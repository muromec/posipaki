// ── a node that accepts connections ─────────────────────────────────────────
//
// The other role of the same protocol: a socket arrives, the handshake runs with this side accepting, and what is
// left is a channel of messages the caller owns. Every connection has its own handshake and its own channel; the
// cookie is all they share.
//
// With `tls`, the socket is a TLS server socket and the frames are four-byte length fields from the first packet.
// The peer certificate is checked after the TLS handshake, before the distribution handshake starts.  `reloadTls`
// reads the same files again and swaps the server's secure context; existing connections keep theirs.

import { createServer, type Server as NetServer, type Socket } from "node:net";
import {
  createSecureContext,
  createServer as createTlsServer,
  type Server as TlsServer,
  type TLSSocket,
} from "node:tls";

import type { Channel } from "posipaki/port";
import { streamChannel } from "posipaki/port";

import { wrapEpmdFrame } from "./frame.ts";
import { accept, DEFAULT_TIMEOUT_MS, MANDATORY_FLAGS, type Peer } from "./handshake.ts";
import { withMeaning, type WireMessage } from "./messages.ts";
import { loadTls, peerRefusal, type LoadedTls, type ErlangTlsOptions } from "./tls.ts";

export interface ListenOptions {
  /** The name this node answers to. */
  readonly name: string;
  readonly cookie: string;
  /** This node's incarnation, which every pid it writes carries. */
  readonly creation: number;
  /** The flags this node offers. Default: the mandatory set. */
  readonly flags?: readonly [high: number, low: number];
  readonly timeoutMs?: number;
  /** The interface to bind. Default `0.0.0.0`, because a node that only listens on loopback cannot be connected to. */
  readonly host?: string;
  /** The port to listen on. Default 0, which lets the OS pick one. */
  readonly port?: number;
  /** TLS settings for the listener.  Omitted: the plaintext distribution protocol. */
  readonly tls?: ErlangTlsOptions;
}

/** What a connection is handed to. */
export interface ListenerHandlers {
  /** A connection whose handshake was proved, and the channel it carries. */
  onConnection(peer: Peer, messages: Channel<WireMessage>): void;
  /** A connection this side refused: the cookie was wrong, the certificate was refused, or the wire was not what it should be. */
  onRefused?(error: Error): void;
}

/** A node that is listening. */
export interface Listener {
  /** The port it is listening on. */
  readonly port: number;
  /** Re-read the TLS files and swap the listener's context for future connections. */
  reloadTls(): Promise<void>;
  close(): Promise<void>;
}

/** How long a connection that is ending has to take what was written to it, before it is destroyed. */
const CLOSE_GRACE_MS = 250;

/** A node that accepts connections, and proves the cookie on each of them before handing it over. */
export async function listen(options: ListenOptions, handlers: ListenerHandlers): Promise<Listener> {
  const sockets = new Set<Socket | TLSSocket>();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let tls: LoadedTls | null = null;
  let tlsServer: TlsServer | null = null;

  const accepted = (socket: Socket | TLSSocket): void => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const frames = wrapEpmdFrame(
      streamChannel({ read: socket, write: socket }),
      options.tls === undefined ? 2 : 4,
    );
    const messages = withMeaning(frames, "acceptor");
    void accept(
      { frames, messages },
      {
        name: options.name,
        cookie: options.cookie,
        creation: options.creation,
        flags: options.flags ?? MANDATORY_FLAGS,
        timeoutMs,
      },
    ).then(
      (peer) => handlers.onConnection(peer, messages),
      (error: unknown) => {
        handlers.onRefused?.(error instanceof Error ? error : new Error(String(error)));
        socket.destroy();
      },
    );
  };

  let server: NetServer | TlsServer;
  if (options.tls === undefined) {
    server = createServer(accepted);
  } else {
    const tlsOptions = options.tls;
    tls = loadTls(tlsOptions);
    const initial = tls;
    const secured: TlsServer = createTlsServer(
      {
        cert: initial.cert,
        key: initial.key,
        ca: initial.ca,
        requestCert: true,
        rejectUnauthorized: false,
        handshakeTimeout: timeoutMs,
      },
      (socket) => {
        const refusal = peerRefusal(socket, tls ?? initial);
        if (refusal !== null) {
          handlers.onRefused?.(new Error(`tls: ${refusal}`));
          socket.destroy();
          return;
        }
        accepted(socket);
      },
    );
    server = secured;
    tlsServer = secured;
    secured.on("tlsClientError", (error: Error) => {
      handlers.onRefused?.(new Error(`tls handshake failed: ${error.message}`));
    });
  }

  const port = await new Promise<number>((resolve, reject) => {
    server.on("error", reject);
    server.listen(options.port ?? 0, options.host ?? "0.0.0.0", () => {
      const address = server.address();
      resolve(address === null || typeof address === "string" ? (options.port ?? 0) : address.port);
    });
  });

  const reloadTls = async (): Promise<void> => {
    if (options.tls === undefined || tlsServer === null) {
      throw new Error(`erlang tls: ${options.name} is not listening with TLS`);
    }
    // Read and validate before touching the running server: a bad file leaves the old context in place.
    const next = loadTls(options.tls);
    try {
      createSecureContext({ cert: next.cert, key: next.key, ca: next.ca });
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new Error(`erlang tls: ${options.name} cannot use the new certificate: ${why}`);
    }
    try {
      tlsServer.setSecureContext({ cert: next.cert, key: next.key, ca: next.ca });
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new Error(`erlang tls: ${options.name} could not install the new certificate: ${why}`);
    }
    tls = next;
  };

  return {
    port,
    reloadTls,
    close: async () => {
      // `end` rather than `destroy`: a frame written a moment before the close still has to arrive, and a
      // destroyed socket drops what is in flight. A node that does not take the last bytes is let go after a grace.
      for (const socket of sockets) {
        socket.end();
        setTimeout(() => socket.destroy(), CLOSE_GRACE_MS).unref();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
