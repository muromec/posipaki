// ── a file, both ways ───────────────────────────────────────────────────────
//
// One channel over one path: what is sent is appended, and what the file gained since this channel last read
// arrives as a frame.  A channel opened on a file that already holds something reads it on the first
// subscription, so a file written while nobody read is still read.
//
// A write by anybody in this process wakes every channel on the path, this one included; that is how a sent
// frame comes back to the same reader, and how two channels on one journal see one sequence.

import { appendFile, rename, stat, writeFile } from 'node:fs/promises';

import { ChannelClosed, type Channel } from '../../channel.js';

import { readBinaryFile, type FileMessage } from './read.js';
import { syncDir, syncFile } from './sync.js';
import { wakeOn } from './wake.js';
import { writeBinaryFile } from './write.js';

/** Where this channel has read up to: every frame it has handed over ends at this offset. */
export function fileChannel(path: string): Channel<Uint8Array, string> {
  const read = readBinaryFile(path);
  const write = writeBinaryFile(path);
  const readers = new Set<(bytes: Uint8Array) => void>();
  const failers = new Set<(error: unknown) => void>();
  let cursor = 0;
  let ended: string | null = null;
  /** One read at a time: two racing reads would hand the same octets over twice. */
  let reading: Promise<void> = Promise.resolve();

  read.onFrame((frame: FileMessage) => {
    if (!('bytes' in frame)) return;
    cursor = frame.next;
    for (const reader of readers) reader(frame.bytes);
  });
  read.onError((error) => {
    for (const failer of failers) failer(error);
  });

  /** How many reads are in flight: a read that is running is a frame that is coming. */
  let inFlight = 0;

  const again = async (): Promise<void> => {
    if (ended !== null) return;
    inFlight += 1;
    try {
      await read.send({ from: cursor });
    } finally {
      inFlight -= 1;
    }
  };
  const restart = (): Promise<void> => (reading = reading.then(again, again));
  const leave = wakeOn(path, restart);
  /** Writes already asked for: a commit waits for them before it replaces the file. */
  let writing: Promise<void> = Promise.resolve();
  /** The last replacement asked for: a send issued after it waits for it, so the write lands in the new file. */
  let rotating: Promise<void> = Promise.resolve();
  /** A rewrite being staged: bytes go to its temp path until a commit renames it over the file. */
  interface Staged {
    path: string;
    writes: Promise<void>;
    error: unknown;
  }
  let staging: Staged | null = null;

  /**
   * Begin a staged rewrite: bytes sent from now on go to a temp file, and the file at the path is untouched until
   * `commitRewrite` renames it over the path.  A crash before the commit leaves the old log intact; the leftover
   * temp file is truncated by the next rewrite.
   */
  const beginRewrite = (): void => {
    if (staging !== null) {
      for (const failer of failers) failer(new Error('a rewrite is already being staged'));
      return;
    }
    const temp = `${path}.rewrite`;
    const created = writeFile(temp, '');
    const stage: Staged = { path: temp, writes: Promise.resolve(), error: undefined };
    stage.writes = created.then(
      () => undefined,
      (error: unknown) => {
        stage.error = error;
      },
    );
    staging = stage;
  };

  /**
   * Commit a staged rewrite: flush the temp file, wait for reads and earlier writes, rename it over the path, and
   * read the replaced log from its start.  A failure is reported on `onError`; the old log is still at the path.
   */
  const commitRewrite = (): void => {
    const stage = staging;
    if (stage === null) return;
    staging = null;
    // Writes already asked for go to the file being replaced, and a read in flight may still be relaying it.
    const before = Promise.all([writing, rotating]).then(() => undefined);
    const task = Promise.all([before, stage.writes]).then(async () => {
      if (stage.error !== undefined) throw stage.error;
      if (ended !== null) return;
      await syncFile(stage.path);
      await reading;
      await rename(stage.path, path);
      await syncDir(path);
      cursor = 0;
      await restart();
    });
    const settled = task.then(
      () => undefined,
      (error: unknown) => {
        for (const failer of failers) failer(error);
      },
    );
    rotating = settled;
  };

  return {
    async send(bytes: Uint8Array): Promise<void> {
      if (ended !== null) throw new ChannelClosed(ended);
      const stage = staging;
      if (stage !== null) {
        // Staged: the bytes go to the temp file and the log at the path is left as it was.
        const sent = stage.writes.then(async () => {
          if (stage.error !== undefined) throw stage.error;
          if (ended !== null) throw new ChannelClosed(ended);
          await appendFile(stage.path, bytes);
        });
        stage.writes = sent.then(
          () => undefined,
          (error: unknown) => {
            stage.error = error;
          },
        );
        await sent;
        return;
      }
      // Queued behind a commit: a write asked for while the file is being swapped lands in the new one.
      const sent = rotating.then(() => {
        if (ended !== null) throw new ChannelClosed(ended);
        return write.send(bytes);
      });
      writing = sent.then(
        () => undefined,
        () => undefined,
      );
      // The append wakes this channel too, so what was written is read back the way any other frame is.
      await sent;
    },
    onFrame(handler) {
      readers.add(handler);
      void restart();
      return () => readers.delete(handler);
    },
    // A file has no far end to close it, so only this side can, and the side that closed it does not hear.
    onClose: () => () => {},
    onError(handler) {
      failers.add(handler);
      return () => failers.delete(handler);
    },
    close: async (reason = 'the file is closed') => {
      if (ended !== null) return;
      ended = reason;
      leave();
      readers.clear();
      await read.close(reason);
      await write.close(reason);
    },
    info: { path },
    /**
     * Whether a frame is standing: bytes past this cursor.
     *
     * A file can always answer, because its length is a fact — and a read in flight does not change the answer,
     * since the octets it is fetching are already in the file and past the cursor.  It grows a moment later and
     * the answer becomes `true` again.
     */
    async hasFrames(): Promise<boolean> {
      if (ended !== null) return false;
      const size = await stat(path).then((found) => found.size, () => 0);
      return size > cursor;
    },
    /**
     * Commands of the medium:
     *
     * `{ op: 'rewrite' }` begins staging a replacement log in a temp file; sends go there until `{ op: 'commit' }`
     * flushes it and renames it over the path in one step, then reads the new log from its start.  A crash before
     * the commit leaves the old log intact.
     */
    control(command) {
      if (command.op === 'rewrite') return beginRewrite();
      if (command.op === 'commit') return commitRewrite();
    },
  };
}
