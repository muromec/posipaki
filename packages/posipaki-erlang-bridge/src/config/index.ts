// ── the configuration a runtime states ─────────────────────────────────────
//
// What a run states about its node (`ErlangConfig`), the same settled (`ErlangLaunch`), and the functions between the two.
// The node itself is on the instance, under `erlang.node`.

import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";

import { activePosipaki } from "posipaki";

import { startNode, type ErlangNode } from "../node/node.js";
import type { ErlangTlsOptions } from "../connection/tls.js";

/** What a runtime says about its node.  A value left as `"auto"` is worked out when a node is started. */
export interface ErlangConfig {
  /** The name the node claims: `robot@somemachine`, a bare `robot` on this host, or `"auto"`. */
  readonly name?: "auto" | string;
  /** The cookie a handshake proves: the value itself, or `"auto"` for the file `erl` keeps. */
  readonly cookie?: "auto" | string;
  /** What this runtime does about the mapper on this host.  The low level's own option, stated here. */
  readonly epmd?: { readonly port?: number; readonly start?: "auto" | "never" };
  /** The interface to bind, and the port to listen on.  Defaults: `0.0.0.0`, and a port the OS picks. */
  readonly host?: string;
  readonly port?: number;
  /** Whether this node's name is put in the mapper.  Default true; `false` for a node nobody looks up. */
  readonly register?: boolean;
  /** Whether the calls `rpc:call` makes about this node are served.  Default true. */
  readonly rpc?: boolean;
  /** How long a handshake may take on a connection this node opens.  Default 10 s. */
  readonly connectMs?: number;
  /** TLS settings for the distribution wire.  Omitted: the plaintext protocol, unless `POSIPAKI_TLS_*` states one. */
  readonly tls?: ErlangTlsOptions;
}

/** What starting a node takes: nothing left to work out. */
export interface ErlangLaunch {
  readonly name: string;
  readonly cookie: string;
  readonly tls?: ErlangTlsOptions;
}

/** The Erlang side of a runtime: the config it stated, and the node once something asked for one. */
export interface ErlangSettings {
  config?: ErlangConfig;
  /** The running node, in the promise that starts it, so two callers cannot start two. */
  node?: Promise<ErlangNode>;
  /** The calls `rpc:call` makes about this node, started once by whoever needs them. */
  rpc?: Promise<void>;
}

declare module "posipaki" {
  interface PosipakiInstance {
    /** The Erlang side of this runtime: what it states, and its node once one is running. */
    erlang?: ErlangSettings;
  }
}

/** The environment variable that states the node's name when a run does not want it in code. */
export const NAME_VAR = "POSIPAKI_NODE_NAME";

/** The name a node claims when nothing states one. */
const DEFAULT_NAME = "posipaki";

/** The file `erl` keeps its cookie in. */
const COOKIE_FILE = `${homedir()}/.erlang.cookie`;

/** Where the resolver keeps the domain it was configured with. */
const RESOLV_CONF = "/etc/resolv.conf";

/**
 * The domain a resolver configuration names, or nothing.
 *
 * This is what `erl -name` appends to the hostname.  A reverse lookup is a different fact: the PTR of a dynamic address
 * is usually the provider's name.
 */
export function domainOf(resolvConf: string): string | undefined {
  for (const line of resolvConf.split("\n")) {
    const said = line.trim().split(/\s+/);
    if (said[0] === "domain" && said[1]) return said[1];
    if (said[0] === "search" && said[1]) return said[1];
  }
  return undefined;
}

/** The host part a short name carries: the kernel hostname cut at the first dot, as `-sname` does. */
export function shortHost(kernel: string): string {
  return kernel.split(".")[0] ?? kernel;
}

/**
 * The name a node claims, from what a run stated and what the machine looks like.
 *
 * A stated name is used as it stands, or completed with this host when it carries none.  Nothing stated means `posipaki`
 * as a long name when this host has a domain, and the short one — with a warning — when it has none.
 */
export function nameFrom(stated: string | undefined, kernel: string, resolvConf: string): string {
  if (stated !== undefined && stated !== "" && stated !== "auto") {
    return stated.includes("@") ? stated : `${stated}@${shortHost(kernel)}`;
  }
  if (kernel.includes(".")) return `${DEFAULT_NAME}@${kernel}`;
  const domain = domainOf(resolvConf);
  if (domain !== undefined) return `${DEFAULT_NAME}@${kernel}.${domain}`;
  console.warn(
    `posipaki: no domain for ${kernel}, so this node claims the short name ${DEFAULT_NAME}@${kernel}. ` +
      `Set ${NAME_VAR} or instance.erlang.config.name to say which node this is.`,
  );
  return `${DEFAULT_NAME}@${shortHost(kernel)}`;
}

/**
 * The cookie a run uses: the value it stated, or the one in `~/.erlang.cookie`.
 *
 * A missing file is made here, the way `erl` makes it on its first run, with the owner's read and write alone.
 * The value is never printed.
 */
export function cookieFrom(stated: string | undefined, file: string = COOKIE_FILE): string {
  if (stated !== undefined && stated !== "" && stated !== "auto") return stated;
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    const made = randomBytes(20).toString("hex").slice(0, 20);
    writeFileSync(file, `${made}\n`, { mode: 0o600 });
    console.warn(`posipaki: no cookie at ${file}; wrote one, as \`erl\` does on its first run`);
    return made;
  }
}

function readResolvConf(): string {
  try {
    return readFileSync(RESOLV_CONF, "utf8");
  } catch {
    return "";
  }
}

/** The node name this run claims, settled. */
export function settledName(config: ErlangConfig = {}): string {
  return nameFrom(config.name ?? process.env[NAME_VAR], hostname(), readResolvConf());
}

/** The cookie this run proves, settled. */
export function settledCookie(config: ErlangConfig = {}): string {
  return cookieFrom(config.cookie);
}
/** Environment variables that state TLS for a run without putting paths in code. */
export const TLS_ENV = {
  certfile: "POSIPAKI_TLS_CERTFILE",
  keyfile: "POSIPAKI_TLS_KEYFILE",
  cacertfile: "POSIPAKI_TLS_CACERTFILE",
  verify: "POSIPAKI_TLS_VERIFY",
  allowedSubjects: "POSIPAKI_TLS_ALLOWED_SUBJECTS",
  allowedIssuers: "POSIPAKI_TLS_ALLOWED_ISSUERS",
} as const;

function namesFromEnv(value: string | undefined): string[] | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const names = value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  return names.length === 0 ? undefined : names;
}

/**
 * TLS settings from the environment, or undefined when neither certificate file is named.
 *
 * The three files must be named together.  `POSIPAKI_TLS_VERIFY` is `verify_peer` by default; the allowlists are
 * comma-separated names, each matched against the peer certificate's distinguished name or one of its values.
 */
export function tlsFromEnv(env: Record<string, string | undefined> = process.env): ErlangTlsOptions | undefined {
  const certfile = env[TLS_ENV.certfile];
  const keyfile = env[TLS_ENV.keyfile];
  const cacertfile = env[TLS_ENV.cacertfile];
  const present = [certfile, keyfile, cacertfile].filter((value) => value !== undefined && value !== "").length;
  if (present === 0) return undefined;
  if (
    present !== 3 ||
    certfile === undefined ||
    certfile === "" ||
    keyfile === undefined ||
    keyfile === "" ||
    cacertfile === undefined ||
    cacertfile === ""
  ) {
    const missing = [
      [TLS_ENV.certfile, certfile],
      [TLS_ENV.keyfile, keyfile],
      [TLS_ENV.cacertfile, cacertfile],
    ]
      .filter(([, value]) => value === undefined || value === "")
      .map(([name]) => name);
    throw new Error(`tls: ${missing.join(", ")} must be set when TLS is configured through the environment`);
  }

  const verifyValue = env[TLS_ENV.verify] ?? "";
  let verify: "verify_peer" | "verify_none";
  if (verifyValue === "" || verifyValue === "verify_peer") verify = "verify_peer";
  else if (verifyValue === "verify_none") verify = "verify_none";
  else throw new Error(`tls: ${TLS_ENV.verify} must be verify_peer or verify_none, not ${verifyValue}`);

  const allowedSubjects = namesFromEnv(env[TLS_ENV.allowedSubjects]);
  const allowedIssuers = namesFromEnv(env[TLS_ENV.allowedIssuers]);
  return {
    certfile,
    keyfile,
    cacertfile,
    verify,
    ...(allowedSubjects === undefined ? {} : { allowedSubjects }),
    ...(allowedIssuers === undefined ? {} : { allowedIssuers }),
  };
}


/** Everything a node needs, from what a run stated. */
export function materialize(config: ErlangConfig = {}): ErlangLaunch {
  const tls = config.tls ?? tlsFromEnv();
  return { name: settledName(config), cookie: settledCookie(config), ...(tls === undefined ? {} : { tls }) };
}

/** The active instance's Erlang settings, made when first read. */
function settings(): ErlangSettings {
  const instance = activePosipaki();
  instance.erlang ??= {};
  return instance.erlang;
}

/** The name this runtime's node claims.  Reading it starts nothing. */
export function nodeName(): string {
  return settledName(settings().config);
}

/** Says the name the node claims: `robot@somemachine`, or a bare `robot` on this host. */
export function setNodeName(name: string): void {
  setErlangConfig({ name });
}

/** The cookie this runtime's node proves: the file `erl` keeps, made when it is missing. */
export function cookie(): string {
  return settledCookie(settings().config);
}

/** States the cookie.  The value is stored, and never printed. */
export function setCookie(value: string): void {
  setErlangConfig({ cookie: value });
}

/**
/**
 * The node this runtime runs, started the first time something asks.
 *
 * The start is kept as a promise on the instance, so two callers cannot start two.
 */
export function erlangNode(): Promise<ErlangNode> {
  const erlang = settings();
  erlang.node ??= start(erlang.config);
  return erlang.node;
}

/** Starts a node from what a run stated, or from the defaults it left. */
async function start(config: ErlangConfig = {}): Promise<ErlangNode> {
  const launch = materialize(config);
  return await startNode({
    name: launch.name,
    cookie: launch.cookie,
    epmd: config.epmd ?? { start: "auto" },
    ...(config.host === undefined ? {} : { host: config.host }),
    ...(config.port === undefined ? {} : { port: config.port }),
    ...(config.register === undefined ? {} : { register: config.register }),
    ...(config.connectMs === undefined ? {} : { connectMs: config.connectMs }),
    ...(launch.tls === undefined ? {} : { tls: launch.tls }),
  });
}

/** What this runtime stated about its node, as it stands. */
export function erlangConfig(): ErlangConfig {
  return settings().config ?? {};
}

/**
 * States what this runtime's node is, merged into what it already holds.
 *
 * The name and the cookie have their own setters below; everything else a run may want is stated here.
 */
export function setErlangConfig(config: ErlangConfig): void {
  settings().config = { ...settings().config, ...config };
}
