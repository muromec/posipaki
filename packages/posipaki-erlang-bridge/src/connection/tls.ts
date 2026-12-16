// ── TLS for the distribution wire ──────────────────────────────────────────
//
// Erlang's `inet_tls` distribution protocol is TLS over the same port epmd names, with the distribution handshake
// inside it.  The length field is four bytes from the first packet (Erlang sets `{packet, 4}` on the TLS socket from
// the start), unlike the plaintext protocol's two bytes until the ack.
//
// The certificate files are the same three erl names: certfile, keyfile, cacertfile.  verify_peer is the default; the
// subject and issuer allowlists match either the full distinguished name or one of its values (the common name, for
// example).  The cookie handshake still runs inside TLS; certificates add identity, not a replacement for it.

import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { connect, type PeerCertificate, type TLSSocket } from "node:tls";

import type { Channel } from "posipaki/port";
import { streamChannel } from "posipaki/port";

export type TlsVerify = "verify_peer" | "verify_none";

export interface ErlangTlsOptions {
  /** PEM file with this node's certificate. */
  readonly certfile: string;
  /** PEM file with the key for `certfile`. */
  readonly keyfile: string;
  /** PEM file with the certificates to trust for the peer. */
  readonly cacertfile: string;
  /** Verify the peer's certificate chain.  Default `verify_peer`. */
  readonly verify?: TlsVerify;
  /** Accepted peer subject names.  Empty or omitted accepts any subject that passes chain verification. */
  readonly allowedSubjects?: readonly string[];
  /** Accepted peer issuer names.  Empty or omitted accepts any issuer that passes chain verification. */
  readonly allowedIssuers?: readonly string[];
}

/** The files read, the policy settled. */
export interface LoadedTls {
  readonly cert: Buffer;
  readonly key: Buffer;
  readonly ca: Buffer;
  readonly verify: TlsVerify;
  readonly allowedSubjects: readonly string[];
  readonly allowedIssuers: readonly string[];
}

function readPem(path: string, what: string): Buffer {
  try {
    return readFileSync(path);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(`erlang tls: cannot read the ${what} at ${path}: ${why}`);
  }
}

/** Read the certificate files and settle the defaults. */
export function loadTls(options: ErlangTlsOptions): LoadedTls {
  const verify = options.verify ?? "verify_peer";
  if (verify !== "verify_peer" && verify !== "verify_none") {
    throw new Error(`erlang tls: unknown verify mode ${String(verify)}`);
  }
  return {
    cert: readPem(options.certfile, "certificate"),
    key: readPem(options.keyfile, "key"),
    ca: readPem(options.cacertfile, "CA certificate"),
    verify,
    allowedSubjects: [...(options.allowedSubjects ?? [])],
    allowedIssuers: [...(options.allowedIssuers ?? [])],
  };
}

/** The certificate the peer presented, or null when it presented none. */
export function peerCertificate(socket: TLSSocket): PeerCertificate | null {
  const cert = socket.getPeerCertificate();
  return cert !== undefined && cert.raw !== undefined ? cert : null;
}

function dnParts(dn: string): string[] {
  return dn
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

/** Whether a certificate name matches one of the allowlist entries. */
export function matchesName(dn: string, allowed: readonly string[]): boolean {
  const parts = dnParts(dn);
  const full = parts.join(", ");
  const values = parts.map((part) => {
    const equals = part.indexOf("=");
    return equals === -1 ? part : part.slice(equals + 1).trim();
  });
  return allowed.some((entry) => {
    const wanted = entry.trim();
    return wanted !== "" && (wanted === full || wanted === dn || parts.includes(wanted) || values.includes(wanted));
  });
}

/** Why a TLS peer is not acceptable, or null when it passes the configured checks. */
export function peerRefusal(socket: TLSSocket, loaded: LoadedTls): string | null {
  const cert = peerCertificate(socket);

  if (loaded.verify === "verify_peer") {
    if (cert === null) return "the peer presented no certificate";
    if (!socket.authorized) {
      return `the peer certificate is not trusted: ${String(socket.authorizationError)}`;
    }
  }

  const needsName = loaded.allowedSubjects.length > 0 || loaded.allowedIssuers.length > 0;
  if (!needsName) return null;
  if (cert === null) return "the peer presented no certificate to check against the allowlist";

  const parsed = new X509Certificate(cert.raw);
  const subject = parsed.subject;
  const issuer = parsed.issuer;
  if (loaded.allowedSubjects.length > 0 && !matchesName(subject, loaded.allowedSubjects)) {
    return `the peer subject ${subject} is not allowed`;
  }
  if (loaded.allowedIssuers.length > 0 && !matchesName(issuer, loaded.allowedIssuers)) {
    return `the peer issuer ${issuer} is not allowed`;
  }
  return null;
}

/** A TLS connection as a channel of bytes.  The TLS handshake and the peer checks settle before this resolves. */
export function tlsChannel(options: LoadedTls, host: string, port: number, connectMs: number): Promise<Channel<Uint8Array>> {
  return new Promise<Channel<Uint8Array>>((resolve, reject) => {
    const where = `${host}:${port}`;
    const socket = connect({
      host,
      port,
      cert: options.cert,
      key: options.key,
      ca: options.ca,
      rejectUnauthorized: options.verify === "verify_peer",
    });
    let settled = false;

    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      const why = error instanceof Error ? error.message : String(error);
      reject(new Error(`erlang tls: ${where}: ${why}`));
    };

    const timer = setTimeout(() => fail(new Error(`no TLS connection within ${connectMs} ms`)), connectMs);
    timer.unref();

    socket.once("error", fail);
    socket.once("secureConnect", () => {
      if (settled) return;
      const refusal = peerRefusal(socket, options);
      if (refusal !== null) {
        fail(new Error(refusal));
        return;
      }
      const channel = streamChannel({ read: socket, write: socket });
      socket.removeListener("error", fail);
      settled = true;
      clearTimeout(timer);
      resolve(channel);
    });
  });
}
