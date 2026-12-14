// ── a file, both ways ───────────────────────────────────────────────────────
//
// One channel over one path: what is sent is appended, and what the file gained since this channel last read
// arrives as a frame.  A channel opened on a file that already holds something reads it on the first
// subscription, so a file written while nobody read is still read.
//
// A write by anybody in this process wakes every channel on the path, this one included; that is how a sent
// frame comes back to the same reader, and how two channels on one journal see one sequence.

import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, copyFile, link, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

import { ChannelClosed, type Channel } from '../../channel.js';

import { readBinaryFile, type FileMessage } from './read.js';
import { wakeOn } from './wake.js';
import { writeBinaryFile } from './write.js';

/** Flush a file's bytes to disk before it takes the place of another. */
async function syncFile(path: string): Promise<void> {
  const file = await open(path, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

/** Flush the directory entry a rename changed, where the filesystem allows it. */
async function syncDir(path: string): Promise<void> {
  try {
    const dir = await open(dirname(path), 'r');
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  } catch {
    // Some filesystems refuse a directory sync; the rename itself is still atomic.
  }
}

/** The control file next to a path: it names a rotation in flight until the rotation is finished or abandoned. */
function rotateControl(file: string): string {
  return join(dirname(file), `.${basename(file)}.rotate`);
}

/** A temporary name next to `file`, unique to one rotation. */
function tempNear(file: string): string {
  return join(dirname(file), `.${basename(file)}.${randomBytes(6).toString('hex')}`);
}

/** What a rotation in flight leaves behind, so a crash can be resumed or cleaned up. */
interface Rotation {
  version: 1;
  /** The active log being rotated: its old bytes are what gets archived. */
  oldPath: string;
  /** Where the archive is written: `to` or `<to>.gz`. */
  archivePath: string;
  /** Staged new empty log, renamed over `oldPath` at the end. */
  newTemp: string;
  /** Staged archive, renamed to `archivePath` before the new log is renamed. */
  archiveTemp: string;
  compress: boolean;
  /** The old log's identity and size, to tell after a crash whether the new log already took its place. */
  oldDev: number | null;
  oldIno: number | null;
  oldSize: number | null;
}

async function unlinkIfThere(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** Write a control file atomically: its content is either the whole record or the previous file. */
async function writeControl(control: string, record: Rotation): Promise<void> {
  const temp = `${control}.tmp`;
  await writeFile(temp, JSON.stringify(record));
  await syncFile(temp);
  await rename(temp, control);
  await syncDir(control);
}

async function readControl(control: string): Promise<Rotation | null> {
  try {
    const raw = await readFile(control, 'utf-8');
    return JSON.parse(raw) as Rotation;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Finish removing markers and temp files of a rotation whose outcomes are already in place. */
async function cleanRotation(record: Rotation): Promise<void> {
  await unlinkIfThere(record.archiveTemp);
  await unlinkIfThere(record.newTemp);
  const archiveControl = rotateControl(record.archivePath);
  const oldControl = rotateControl(record.oldPath);
  await unlinkIfThere(`${archiveControl}.tmp`);
  await unlinkIfThere(archiveControl);
  await unlinkIfThere(`${oldControl}.tmp`);
  await unlinkIfThere(oldControl);
}

/**
 * Run a rotation to completion from the state its record describes.
 *
 * The archive is written and renamed first, then the empty new log is renamed over the old path.  Called fresh and
 * from recovery alike: while `oldPath` still has the old inode, running it again redoes the archive and swaps the
 * new log; its steps are idempotent.
 */
async function runRotation(record: Rotation): Promise<void> {
  if (record.oldIno !== null) {
    if (record.compress) {
      await pipeline(createReadStream(record.oldPath), createGzip(), createWriteStream(record.archiveTemp));
      await syncFile(record.archiveTemp);
    } else {
      await unlinkIfThere(record.archiveTemp);
      try {
        // A hard link keeps the old inode: no bytes move, and the archive is the same file until the swap.
        await link(record.oldPath, record.archiveTemp);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP') throw error;
        await copyFile(record.oldPath, record.archiveTemp);
      }
      await syncFile(record.archiveTemp);
      const copied = await stat(record.archiveTemp);
      if (record.oldSize !== null && copied.size !== record.oldSize) {
        throw new Error(`rotation: the archive is ${copied.size} bytes, the old log was ${record.oldSize}`);
      }
    }
    await rename(record.archiveTemp, record.archivePath);
    await syncDir(record.archivePath);
  }
  await writeFile(record.newTemp, '');
  await syncFile(record.newTemp);
  await rename(record.newTemp, record.oldPath);
  await syncDir(record.oldPath);
  await cleanRotation(record);
}

/** Finish a rotation record: redo it while the old log is still at its path, otherwise clean up what it left. */
async function recoverRecord(record: Rotation): Promise<void> {
  const found = await stat(record.oldPath).catch(() => null);
  const stillOld =
    record.oldIno !== null && found !== null && found.ino === record.oldIno && found.dev === record.oldDev;
  if (record.oldIno !== null ? stillOld : found === null) {
    await runRotation(record);
    return;
  }
  await cleanRotation(record);
}

/** If a rotation was left in flight next to `path`, finish it or clean up what is already done. */
async function recoverRotation(path: string): Promise<void> {
  const control = rotateControl(path);
  const record = await readControl(control);
  if (record !== null) {
    await recoverRecord(record);
    return;
  }
  // A control file that never reached its name is a crash while writing it: nothing moved yet.
  await unlinkIfThere(`${control}.tmp`);
}

/** Where this channel has read up to: every frame it has handed over ends at this offset. */
export function fileChannel(path: string): Channel<Uint8Array, string> {
  const read = readBinaryFile(path);
  const write = writeBinaryFile(path);
  const readers = new Set<(bytes: Uint8Array) => void>();
  const failers = new Set<(error: unknown) => void>();
  let failure: unknown = undefined;
  const fail = (error: unknown): void => {
    failure = error;
    for (const failer of failers) failer(error);
  };
  let cursor = 0;
  let ended: string | null = null;
  /** One read at a time: two racing reads would hand the same octets over twice. */
  let reading: Promise<void> = Promise.resolve();
  /** A rotation an earlier run left in flight is finished or cleaned up before this channel reads or writes. */
  const ready = recoverRotation(path).catch((error: unknown) => fail(error));

  read.onFrame((frame: FileMessage) => {
    if (!('bytes' in frame)) return;
    cursor = frame.next;
    for (const reader of readers) reader(frame.bytes);
  });
  read.onError((error) => fail(error));

  /** How many reads are in flight: a read that is running is a frame that is coming. */
  let inFlight = 0;

  const again = async (): Promise<void> => {
    await ready;
    if (failure !== undefined || ended !== null) return;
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
  /** A rewrite being staged: bytes go to its temp path until a commit renames it over the file. */
  interface Staged {
    path: string;
    writes: Promise<void>;
    error: unknown;
  }
  let staging: Staged | null = null;
  /**
   * Rotate: archive what the log holds at `to` (default `<path>.old`) and start an empty one at the path.
   *
   * A rotation is two files and two renames, which cannot be one atomic step.  It is therefore written down first:
   * a control file next to the path (and one next to the archive) names both files, their temp names, the old
   * inode and its size.  The archive is written and renamed before the empty new log is renamed over the old path,
   * and the control files are removed last.  A crash leaves a control file behind, and the next open resumes or
   * cleans up what was already done.  `gzip: true` archives to `<to>.gz` instead of the plain file.
   */
  const rotate = (to: string, compress: boolean): void => {
    // What is already being written, captured now: a send asked for after this rotation is queued behind it.
    const before = Promise.all([writing, rotating]).then(() => undefined);
    const task = (async () => {
      await ready;
      if (failure !== undefined) throw failure;
      await before;
      if (ended !== null) return;
      const archivePath = compress ? `${to}.gz` : to;
      if (archivePath === path) throw new Error('a rotation cannot archive the log onto itself');
      // Finish a rotation an earlier crash left in flight before starting another: the log's control file, or the
      // archive's when the log's is gone.
      await recoverRotation(path);
      const other = await readControl(rotateControl(archivePath));
      if (other !== null) await recoverRecord(other);
      // Let a read in flight finish relaying the old file before it is replaced.
      await reading;
      let oldDev: number | null = null;
      let oldIno: number | null = null;
      let oldSize: number | null = null;
      try {
        const found = await stat(path);
        oldDev = found.dev;
        oldIno = found.ino;
        oldSize = found.size;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const record: Rotation = {
        version: 1,
        oldPath: path,
        archivePath,
        newTemp: tempNear(path),
        archiveTemp: tempNear(archivePath),
        compress,
        oldDev,
        oldIno,
        oldSize,
      };
      // The control files are the record that a rotation is in flight; they are written before anything moves.
      await writeControl(rotateControl(path), record);
      await writeControl(rotateControl(archivePath), record);
      await runRotation(record);
      cursor = 0;
    })();
    const settled = task.then(
      () => undefined,
      (error: unknown) => fail(error),
    );
    rotating = settled;
  };

  /**
   * Begin a staged rewrite: bytes sent from now on go to a temp file, and the file at the path is untouched until
   * `commitRewrite` replaces it in one rename.  A crash before the commit leaves the old log intact; the leftover
   * temp file is truncated by the next rewrite.
   */
  const beginRewrite = (): void => {
    if (staging !== null) {
      fail(new Error('a rewrite is already being staged'));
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
    const before = Promise.all([ready, writing, rotating]).then(() => undefined);
    const task = Promise.all([before, stage.writes]).then(async () => {
      if (stage.error !== undefined) throw stage.error;
      if (failure !== undefined) throw failure;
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
      (error: unknown) => fail(error),
    );
    rotating = settled;
  };

  return {
    async send(bytes: Uint8Array): Promise<void> {
      if (ended !== null) throw new ChannelClosed(ended);
      await ready;
      if (failure !== undefined) throw failure;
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
      // Queued behind a rotation or a commit: a write asked for while the file is being swapped lands in the new one.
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
      if (failure !== undefined) handler(failure);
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
      await ready;
      if (failure !== undefined || ended !== null) return false;
      const size = await stat(path).then((found) => found.size, () => 0);
      return size > cursor;
    },
    /**
     * Commands of the medium:
     *
     * `{ op: 'rewrite' }` begins staging a replacement log in a temp file; sends go there until `{ op: 'commit' }`
     * flushes it and renames it over the path in one step, then reads the new log from its start.  A crash before
     * the commit leaves the old log intact.
     *
     * `{ op: 'rotate', to?: string, gzip?: boolean }` archives the log at `to` (default `<path>.old`) or at `<to>.gz`
     * with `gzip: true`, and starts an empty log at the path; a control file records the rotation across a crash.
     */
    control(command) {
      if (command.op === 'rewrite') return beginRewrite();
      if (command.op === 'commit') return commitRewrite();
      if (command.op !== 'rotate') return;
      const to = typeof command.to === 'string' && command.to !== '' ? resolve(dirname(path), command.to) : `${path}.old`;
      rotate(to, command.gzip === true);
    },
  };
}
