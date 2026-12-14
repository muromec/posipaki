// ── a file, both ways ───────────────────────────────────────────────────────
//
// One channel over one path: what is sent is appended, and what the file gained since this channel last read
// arrives as a frame.  A channel opened on a file that already holds something reads it on the first
// subscription, so a file written while nobody read is still read.
//
// A write by anybody in this process wakes every channel on the path, this one included; that is how a sent
// frame comes back to the same reader, and how two channels on one journal see one sequence.

import { rename, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { ChannelClosed, type Channel } from '../../channel.js';

import { readBinaryFile, type FileMessage } from './read.js';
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
  /** Writes already asked for: a rotation waits for them before it renames the file away. */
  let writing: Promise<void> = Promise.resolve();
  /** The last rotation asked for: a send issued after it waits for it, so the write lands in the new file. */
  let rotating: Promise<void> = Promise.resolve();

  /**
   * Rotate: rename the file to `to` (default `<path>.old`), start an empty file at the path, and read the next write
   * from its start.  Reads in flight finish first and writes already asked for are already in the file; a write asked
   * for afterwards waits for this one.  Bytes not yet read go with the renamed file.
   */
  const rotate = (to: string): void => {
    // What is already being written, captured now: a send asked for after this rotation is queued behind it, and
    // awaiting the live variable would wait on a promise that waits on this task.
    const pending = writing;
    const task = reading.then(async () => {
      if (ended !== null) return;
      await pending;
      try {
        await rename(path, to);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await writeFile(path, '');
      cursor = 0;
    });
    const settled = task.then(
      () => undefined,
      (error: unknown) => {
        for (const failer of failers) failer(error);
      },
    );
    reading = settled;
    rotating = settled;
  };

  return {
    async send(bytes: Uint8Array): Promise<void> {
      if (ended !== null) throw new ChannelClosed(ended);
      // Queued behind a rotation: a write asked for while the file is being renamed must land in the new one.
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
     * Rotate the file: `{ op: 'rotate', to?: string }` — rename it to `to` (default `<path>.old`) and start an empty
     * one at the path.  `to` is taken relative to the file's directory.
     */
    control(command) {
      if (command.op !== 'rotate') return;
      const to = typeof command.to === 'string' && command.to !== '' ? resolve(dirname(path), command.to) : `${path}.old`;
      rotate(to);
    },
  };
}
