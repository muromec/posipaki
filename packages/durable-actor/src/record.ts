// ── the process that owns the log ───────────────────────────────────────────
//
// A durable actor: its state is the fold of the records it was given, and it writes what it filters.  The records
// come from a channel — a journal file, an in-memory log, a peer's stream — so the same actor is a local task, a
// follower and a projection, and the channel is the only thing that differs.
//
// Four rules, and nothing else: a record is reduced into the state; a request is filtered against that state
// before anything is written; a passed request is mapped to a record and written back through the same channel;
// and the accept is sent when that record comes back reduced.

import { defineActor, defineMessages, type SpawnedFrom } from 'posipaki';
import { readMessage, readMessageMaybe, type Channel } from 'posipaki/port';

import type {
  AddRecord,
  AuthoritativeInMessage,
  RecordOutMessage,
  RecordPublic,
  RecordSpec,
} from './interface';
import { rewriteLog, sameState, vacuum } from './vacuum';

/** What the process that owns the log is given: one channel, both ways. */
/** A record the log handed over, carried into the process's own loop: a fold belongs in a turn, not beside one. */
export interface ApplyRecord<R> {
  type: 'APPLY_RECORD';
  record: R;
}

export interface AuthoritativeArgs<R> {
  /** Records come from here, and a passed request's record goes back here. */
  log: Channel<R, string>;
}

/** A vacuum under way: the fold being rebuilt, what it must end as, and who waits for the answer. */
interface Vacuuming<S> {
  fold: S | null;
  /** The records the rewrite wrote, as the log will hand them back: `written` of each, in order. */
  expected: string[];
  at: number;
  before: S;
  requestId: string;
}

interface Private<S, R, Q> {
  log: Channel<R, string>;
  stopReading: () => void;
  watching: number;
  /** Whether anybody has watched: a process is not torn down before its first reason to exist arrives. */
  seen: boolean;
  /** Records this process wrote and has not seen come back, by what was written, and who to answer. */
  awaiting: Map<string, string>;
  /** Whether this process is on its way out: the reading loop stops asking for frames. */
  ended: boolean;
  /** A vacuum under way, if the log is being rewritten. */
  vacuuming: Vacuuming<S> | null;
  /** Vacuum requests waiting for writes to settle or for the one before them to finish. */
  vacuumQueued: string[];
  /** Requests that arrived while the log was being rewritten. */
  heldRequests: AddRecord<Q>[];
  /** Ids of held requests sent back to this process, so the queued vacuum waits for them. */
  heldIds: Set<string>;
}

/** A record as the log will hand it back: what an answer is matched against. */
export function written<R>(record: R): string {
  return JSON.stringify(record);
}

export function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The actor an authoritative process is made of: it owns the log, so it may write what it filters.
 *
 * A proxy is the same fold and the same messages over a channel it may not write — see `proxy.ts`.
 */
export function makeDurableActor<S, R, Q, E = string>(spec: RecordSpec<S, R, Q, E>) {
  return defineActor({
    name: 'durable',
    inMessages: defineMessages<AuthoritativeInMessage<Q> | ApplyRecord<R>>(),
    outMessages: defineMessages<RecordOutMessage<E>>(),

    /**
     * The state the log already holds, folded before the process is up.
     *
     * `hasFrames` answering `true` is a frame that will be handed over; `false` is nothing standing and nothing
     * being fetched.  So this loop ends exactly when the log has nothing more to say, which is what makes `ready`
     * mean "folded": a request that arrives afterwards is judged against the whole log, not against a prefix of it.
     */
    async setup(args: AuthoritativeArgs<R>): Promise<{
      public: RecordPublic<S>;
      private: Private<S, R, Q>;
    }> {
      let state: S | null = null;
      for (;;) {
        const record = await readMessageMaybe(args.log);
        if (record === null) break;
        state = spec.reduce(state, record);
      }
      return {
        public: { state, watching: 0 },
        private: {
          log: args.log,
          stopReading: () => {},
          watching: 0,
          seen: false,
          ended: false,
          awaiting: new Map(),
          vacuuming: null,
          vacuumQueued: [],
          heldRequests: [],
          heldIds: new Set(),
        },
      };
    },

    afterStart() {
      const mine = this.state.private;
      // From here the log is read as it speaks, from the same queue the startup read left behind: one frame at a
      // time, in order, and nothing lost between the two.
      void this.follow();
      mine.log.onError((error: unknown) => this.crash(reasonOf(error)));
      mine.log.onClose((reason: string) => this.crash(reason));
    },
    async beforeEnd() {
      this.state.private.ended = true;
      await this.state.private.log.close('the durable actor is over');
    },

    handlers: {
      /**
       * A record that arrived from the log: folded in this process's own turn, so the state subscribers hear it.
       * While a vacuum is rebuilding the fold, the record is one of the records it wrote.
       */
      APPLY_RECORD(message) {
        if (this.state.private.vacuuming !== null) return this.foldVacuum(message.record);
        this.reduce(message.record);
      },
      /**
       * A request: filtered here, and written if the rules allow it.  The answer follows the write back.  A request
       * that arrives while the log is being rewritten is held until the rewrite is over.
       */
      async ADD_RECORD(message) {
        const mine = this.state.private;
        if (mine.vacuuming !== null) {
          mine.heldRequests.push(message);
          return;
        }
        mine.heldIds.delete(message.requestId);
        await this.take(message.requestId, message.request);
      },
      /** Rewrite the log as the records that rebuild the state: `vacuum` makes them, the channel rewrite writes them. */
      VACUUM(message) {
        this.state.private.vacuumQueued.push(message.requestId);
        this.startVacuum();
      },
      ATTACH() {
        this.watch(true);
      },
      DETACH() {
        this.watch(false);
      },
    },

    methods: {
      /** One record arrived: reduce it, publish the state, and answer it if it is one of ours. */
      reduce(record: R): void {
        const mine = this.state.private;
        // A record this spec cannot reduce is a journal it cannot read, and guessing past it is worse: the
        // process ends with the sentence rather than letting the throw escape through the channel that delivered
        // the record.
        try {
          this.state.public.state = spec.reduce(this.state.public.state, record);
        } catch (error) {
          this.crash(reasonOf(error));
          return;
        }
        const requestId = mine.awaiting.get(written(record));
        if (requestId === undefined) return;
        mine.awaiting.delete(written(record));
        this.emit({ type: 'RECORD_ACCEPTED', requestId } satisfies RecordOutMessage<E>);
        this.watch(false);
        // A queued vacuum waits for the writes to settle, and a process on its way out has nothing to rewrite for.
        if (!(mine.seen && mine.watching === 0)) this.startVacuum();
      },

      /** A request: filtered against the fold, then written.  The answer follows the record back. */
      async take(requestId: string, request: Q): Promise<void> {
        const mine = this.state.private;
        // `setup` folded what the log held, so this is the whole log: `null` when it held nothing, and that is the
        // state a first request is judged against.
        const state = this.state.public.state;
        const verdict = spec.filter(state, request);
        if ('refuse' in verdict) return this.reject(requestId, verdict.refuse);
        const record = spec.map(state, request);
        this.watch(true);
        mine.awaiting.set(written(record), requestId);
        // A write that cannot be made is the end of this process: the caller waiting on it hears that it ended.
        try {
          await mine.log.send(record);
        } catch (error) {
          this.crash(reasonOf(error));
        }
      },

      /** The spec's refusal: the record was not written, and this is why, in the spec's own vocabulary. */
      reject(requestId: string, reason: E): void {
        this.emit({ type: 'RECORD_REJECTED', requestId, reason } satisfies RecordOutMessage<E>);
        // A refusal writes nothing, so a vacuum queued behind it can go on.
        this.startVacuum();
      },

      /** Start the first queued vacuum once nothing else is writing or waiting on the log. */
      startVacuum(): void {
        const mine = this.state.private;
        if (mine.vacuuming !== null) return;
        if (mine.vacuumQueued.length === 0) return;
        if (mine.awaiting.size > 0 || mine.heldRequests.length > 0 || mine.heldIds.size > 0) return;
        const requestId = mine.vacuumQueued[0] as string;
        mine.vacuumQueued.shift();
        const before = this.state.public.state;
        // Nothing was written, so there is nothing to rewrite: the log already holds what rebuilds this state.
        if (before === null) {
          this.emit({ type: 'VACUUMED', requestId } satisfies RecordOutMessage<E>);
          this.startVacuum();
          return;
        }
        let records: R[];
        try {
          records = vacuum(spec, before);
        } catch (error) {
          this.crash(reasonOf(error));
          return;
        }
        mine.vacuuming = { fold: null, expected: records.map(written), at: 0, before, requestId };
        // The fold is rebuilt off to the side, from the records the log hands back; the published state stays the old
        // one until the rewrite is complete, so no observer sees the step through nothing.
        void rewriteLog(mine.log, records).catch((error: unknown) => this.crash(reasonOf(error)));
      },

      /** One record the rewrite wrote has come back: fold it aside, and finish when the last one has. */
      foldVacuum(record: R): void {
        const mine = this.state.private;
        const vac = mine.vacuuming;
        if (vac === null) return;
        if (vac.at >= vac.expected.length || vac.expected[vac.at] !== written(record)) {
          this.crash('the log handed a record the vacuum did not write');
          return;
        }
        try {
          vac.fold = spec.reduce(vac.fold, record);
        } catch (error) {
          this.crash(reasonOf(error));
          return;
        }
        vac.at += 1;
        if (vac.at < vac.expected.length) return;
        if (!sameState(vac.fold, vac.before)) {
          this.crash('the rewritten log did not fold back to the state it had');
          return;
        }
        mine.vacuuming = null;
        this.state.public.state = vac.fold;
        this.emit({ type: 'VACUUMED', requestId: vac.requestId } satisfies RecordOutMessage<E>);
        this.flushHeld();
      },

      /** Put the requests held through the rewrite back in the queue, and let a queued vacuum follow them. */
      flushHeld(): void {
        const mine = this.state.private;
        const held = mine.heldRequests;
        mine.heldRequests = [];
        for (const message of held) {
          mine.heldIds.add(message.requestId);
          this.ctx.sendSelf(message);
        }
        if (held.length === 0) this.startVacuum();
      },

      /** Somebody joined or left: the count is what the process lives on. */
      watch(joined: boolean): void {
        const mine = this.state.private;
        mine.watching = Math.max(0, mine.watching + (joined ? 1 : -1));
        if (joined) mine.seen = true;
        this.state.public.watching = mine.watching;
        this.self.notify();
        if (!joined && mine.seen && mine.watching === 0) this.exit('nobody is watching');
      },

      /** Read the log as it speaks: each record arrives as a message, so the fold happens in a turn of its own. */
      async follow(): Promise<void> {
        const mine = this.state.private;
        while (!mine.ended) {
          const record = await readMessage(mine.log);
          if (mine.ended) return;
          this.ctx.sendSelf({ type: 'APPLY_RECORD', record });
        }
      },

      /** The log went away: the process goes with it, and a caller waiting hears that it ended. */
      crash(reason: string): void {
        const mine = this.state.private;
        mine.ended = true;
        mine.stopReading();
        this.exit(reason);
      },
    },
  });
}

/** A running process that owns a log. */
export type AuthoritativeProc<S, R, Q, E = string> = SpawnedFrom<
  ReturnType<typeof makeDurableActor<S, R, Q, E>>
>;
