// ── posipaki-durable-actor ──────────────────────────────────────────────────
//
// An actor whose state is the fold of a durable record log, and whose only words are whether it took a request.
//
//   const counter = makeDurableActor(counterSpec);       // owns the log, filters and writes
//   const follower = makeDurableProxyActor(counterSpec);  // follows it, forwards requests
//
// Both answer the same `RecordHandle`, so a caller cannot tell which it was given.  `conformance` is the suite a
// spec has to pass; `mirrorChannel` is how an authority tells its followers what changed; `logChannel` is a log
// for tests and demos.

export {
  type AddRecord,
  type AttachProcess,
  type AuthoritativeInMessage,
  type DetachProcess,
  type FilterResult,
  type RecordAccepted,
  type RecordHandle,
  type RecordInMessage,
  type RecordOutMessage,
  type RecordPublic,
  type RecordRejected,
  type RecordSpec,
  type VacuumRecord,
  type Vacuumed,
} from './interface';

export {
  Refused,
  processOf,
  requesting,
  upstreamOf,
  type Request,
  type Sendable,
  type Upstream,
  type UpstreamSource,
} from './upstream';

export { makeDurableActor, reasonOf, type AuthoritativeArgs, type AuthoritativeProc, written } from './record';

export { vacuum, vacuumProcess } from './vacuum';

export { openDurableLog, type DurableLog, type DurableLogOptions } from './durable-log';

export {
  makeDurableProxyActor,
  type ProxyArgs,
  type ProxyMode,
  type ProxyOptions,
  type ProxyProc,
} from './proxy';

export { mirrorChannel, type Stateful } from './mirror';

export { logChannel, openLog, type Log } from './log';

export {
  conformance,
  LAWS,
  runLaw,
  runLaws,
  type LawCase,
  type LawFailure,
  type LawName,
} from './conformance';
