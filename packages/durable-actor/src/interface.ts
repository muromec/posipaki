// ── what a durable actor is, and what it is told ────────────────────────────
//
// The spec is four words and they are laws; the messages are the whole of what a caller can say to a process and
// what a process says back.  Nothing here runs.

/** What a filter comes to: the request may go on, or the refusal that says why it does not. */
export type FilterResult<E = string> = { pass: true } | { refuse: E };

/**
 * What makes a durable actor: the four words a pipeline uses.
 *
 * `filter` says whether a request may become anything at all; `map` turns a request that may into the record it is.
 * Both are handed the state as it stands, `null` while the log holds nothing: an empty log is an ordinary case, and
 * its first request is judged against nothing rather than turned away for want of a state.  `reduce` is the fold of
 * records into state, `diff` its inverse for one step: the record that takes one state to the next.
 */
export interface RecordSpec<S, R, Q, E = string> {
  /** May this request go on?  A `refuse` writes nothing. */
  filter(state: S | null, request: Q): FilterResult<E>;
  /**
   * The record a request becomes.
   *
   * Nothing asks it to be the same record twice: a record's moment or ids may be the spec's own to stamp.  A
   * follower that guesses with `map` says which record came back for which request through `producedFrom`.
   */
  map(state: S | null, request: Q): R;
  /** One record onto the fold.  `null` is a fold with nothing in it yet. */
  reduce(state: S | null, record: R): S;
  /**
   * The records that take `before` to `after`.
   *
   * One step of `reduce`, inverted — usually one record, because a fold step is one record.  With `null` for
   * `before` it is every record needed to build the state from nothing, which is what a source starts a reader
   * with: a list, so a vocabulary needs no special "the whole thing" record.
   */
  diff(before: S | null, after: S): R[];
  /**
   * Whether `record` is the one the authority made of `request`.
   *
   * Defaults to the record `map` builds for it, compared whole: right when the whole record is the caller's to
   * compute.  A spec whose records the authority stamps with its own fields compares on what survives that —
   * usually an id the request carried — and can then tell apart two requests that map alike.
   */
  producedFrom?(request: Q, record: R): boolean;
}

/** What a process publishes: the fold, and how many are keeping it up. */
export interface RecordPublic<S> {
  /** The fold as it stands, or null before the first record arrived. */
  state: S | null;
  /** Followers plus requests in flight: what keeps the process up. */
  watching: number;
}

// ── what a caller says ──────────────────────────────────────────────────────

/** Ask the process to write a record: the request, and the id its answer carries. */
export interface AddRecord<Q> {
  type: 'ADD_RECORD';
  requestId: string;
  request: Q;
}

/** Somebody is watching: the process stays up while they are. */
export interface AttachProcess {
  type: 'ATTACH';
}

/** They left; it goes down when nobody is left. */
export interface DetachProcess {
  type: 'DETACH';
}

/** Everything a durable process is told: a request to filter, or a claim on its life. */
export type RecordInMessage<Q> = AddRecord<Q> | AttachProcess | DetachProcess;

/** Ask the authority to rewrite its log as the records that rebuild its state from nothing. */
export interface VacuumRecord {
  type: 'VACUUM';
  requestId: string;
}

/** Everything an authority is told: what any durable process is told, and the vacuum. */
export type AuthoritativeInMessage<Q> = RecordInMessage<Q> | VacuumRecord;

// ── what a follower is fed ──────────────────────────────────────────────────

/**
 * One frame of a follower's log: the fold where it arrives, or a record that changed it.
 *
 * A follower's log is a copy — the difference it is told needs something to be different from — so the
 * state it starts at travels with the records rather than beside them.
 */
// ── what a process says ─────────────────────────────────────────────────────

/** The record was written and has come back reduced: the state holds it. */
export interface RecordAccepted {
  type: 'RECORD_ACCEPTED';
  requestId: string;
}

/** The spec refused it, in its own vocabulary.  Nothing was written. */
export interface RecordRejected<E = string> {
  type: 'RECORD_REJECTED';
  requestId: string;
  reason: E;
}

/** The vacuum is done: the log holds the records that rebuild the state, and the fold holds it. */
export interface Vacuumed {
  type: 'VACUUMED';
  requestId: string;
}

/**
 * Everything a process says: whether it took the request, and nothing about the work — that is the state.
 *
 * A process that cannot go on (its log ended, a record would not fold) dies with the reason instead of answering,
 * because a caller waiting on a dead process hears that it ended.
 */
export type RecordOutMessage<E = string> = RecordAccepted | RecordRejected<E> | Vacuumed;

/**
 * What a caller needs of a durable actor, whoever it is.
 *
 * The process that owns the log and the one that follows it answer the same words, so a caller handed this
 * cannot tell which it has.
 */
export interface RecordHandle<S, Q, E = string> {
  /** The published state: the fold, and whatever else the process chose to say about itself. */
  readonly state: { state: S | null } | null;
  send(message: RecordInMessage<Q>): void;
  subscribe(event: 'message', handler: (message: RecordOutMessage<E>) => void): () => void;
  subscribe(event: 'state', handler: () => void): () => void;
  wait(): Promise<void>;
}

/**
 * How a follower treats a request it is given.
 *
 * `deferred` shows nothing until the authority has the record, and says what the authority said.  `optimistic`
 * shows the record at once, says it was only a guess, and takes it back if the authority refuses — which is what
 * the dirty buffer of guesses is for.
 */
export type ProxyMode = 'deferred' | 'optimistic';
