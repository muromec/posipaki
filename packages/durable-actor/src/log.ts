// ── a log as a channel ──────────────────────────────────────────────────────
//
// The journal's shape without a file: what is sent is appended, and a reader of the log is given what it already
// holds and then every append.  In the harness this is `journalChannel(path)`; a peer's stream is the other
// implementation of the same channel.
//
// One log can have many channels — that is what makes it the shared thing two followers read while one writer
// appends.  What it cannot do is hand its history to everybody: the history belongs to the reader that arrives
// first, because a channel that replayed it to each new subscriber could never say whether anything was standing.

import { ChannelClosed, type Channel } from 'posipaki/port';

/** One log: what it holds, who reads it, and the writers' door. */
export interface Log<R> {
  /** A channel over this log: what it holds arrives at the first reader, then every append. */
  channel(): Channel<R, string>;
}

/** A log holding what it was given.  Any number of channels over it see one sequence. */
export function openLog<R>(initial: R[] = []): Log<R> {
  const records: R[] = [...initial];
  const readers = new Set<(record: R) => void>();

  return {
    channel(): Channel<R, string> {
      let ended: string | null = null;
      /** Whether the history has gone to its reader: before that it is standing for whoever arrives. */
      let handed = false;
      /** Records of a rewrite being staged: sent here until a commit swaps them in for the log. */
      let staging: R[] | null = null;

      return {
        async send(record: R): Promise<void> {
          if (ended !== null) throw new ChannelClosed(ended);
          if (staging !== null) {
            staging.push(record);
            return;
          }
          records.push(record);
          for (const reader of [...readers]) reader(record);
        },
        onFrame(handler) {
          readers.add(handler);
          const stop = (): boolean => readers.delete(handler);
          // What the log already holds goes to the first reader of this channel, and to no one after it.
          if (handed) return () => stop();
          handed = true;
          for (const record of records) handler(record);
          return () => stop();
        },
        onClose: () => () => {},
        onError: () => () => {},
        close: async (reason = 'the log is closed') => {
          if (ended !== null) return;
          ended = reason;
          staging = null;
          readers.clear();
        },
        get info(): Record<string, unknown> {
          return { records: records.length };
        },
        /**
         * Commands of the log:
         *
         * `{ op: 'rewrite' }` stages a replacement in this channel; sends go there until `{ op: 'commit' }` swaps it
         * in and hands the new records to every reader.  A close before the commit leaves the log as it was.
         *
         * `{ op: 'rotate' }` empties the log.  What is already in a reader's hands stays there; records sent afterwards
         * arrive at every reader and become what the log holds.
         */
        control(command) {
          if (ended !== null) return;
          if (command.op === 'rewrite') {
            staging = [];
            return;
          }
          if (command.op === 'commit') {
            if (staging === null) return;
            const next = staging;
            staging = null;
            records.length = 0;
            records.push(...next);
            for (const record of next) for (const reader of [...readers]) reader(record);
            return;
          }
          if (command.op !== 'rotate') return;
          records.length = 0;
        },
        /** What the log holds and has not handed to this channel's reader: standing, until the history is taken. */
        hasFrames: async () => !handed && records.length > 0,
      };
    },
  };
}

/** A log of its own, with a channel over it: the one-reader case. */
export function logChannel<R>(initial: R[] = []): Channel<R, string> {
  return openLog(initial).channel();
}
