// ── a file, rotated and archived ─────────────────────────────────────────────
//
// Rotation is two files and two renames — the archive and the new empty log — which cannot be one atomic step.  It
// is therefore written down first: control files next to the log and the archive name both paths, the temp names,
// the old inode and its size.  The archive is written and renamed first, then the empty new log is renamed over the
// old path, and the control files are removed last.  A crash leaves a control file behind; opening the log again
// finishes or cleans up the recorded rotation before any byte is read or written.

import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, link, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

import { ChannelClosed, type Channel } from '../../channel.js';

import { fileChannel } from './file.js';
import { syncDir, syncFile } from './sync.js';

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
export async function recoverFileRotation(path: string): Promise<void> {
  const control = rotateControl(path);
  const record = await readControl(control);
  if (record !== null) {
    await recoverRecord(record);
    return;
  }
  // A control file that never reached its name is a crash while writing it: nothing moved yet.
  await unlinkIfThere(`${control}.tmp`);
}

/** Where the archive goes and whether it is compressed. */
export interface RotateOptions {
  /** The archive path, beside the log by default as `<path>.old`. */
  to?: string;
  /** Compress the archive to `<to>.gz`. */
  gzip?: boolean;
}

/**
 * Rotate `path`: archive what it holds at `to` (default `<path>.old`) or `<to>.gz` with `gzip`, and start an empty
 * file at `path`.  A rotation an earlier crash left in flight is finished before this one starts.
 */
export async function rotateFile(path: string, options: RotateOptions = {}): Promise<void> {
  const to = options.to !== undefined && options.to !== '' ? resolve(dirname(path), options.to) : `${path}.old`;
  const compress = options.gzip === true;
  const archivePath = compress ? `${to}.gz` : to;
  if (archivePath === path) throw new Error('a rotation cannot archive the log onto itself');
  await recoverFileRotation(path);
  const other = await readControl(rotateControl(archivePath));
  if (other !== null) await recoverRecord(other);
  await recoverFileRotation(path);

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
}

/**
 * A file channel that understands `{ op: 'rotate', to?, gzip? }`.
 *
 * Everything else is `fileChannel`'s.  The wrapper recovers a rotation left in flight before opening the file, and
 * closes and reopens its inner channel around a rotation so the new empty log is read from its start.
 */
export function rotatedFileChannel(path: string): Channel<Uint8Array, string> {
  const readers = new Set<(bytes: Uint8Array) => void>();
  const stops = new Map<(bytes: Uint8Array) => void, () => void>();
  const closers = new Set<(reason: string) => void>();
  const errorers = new Set<(error: unknown) => void>();
  let inner: Channel<Uint8Array, string> | null = null;
  let innerPromise: Promise<Channel<Uint8Array, string>> | null = null;
  let failure: unknown = undefined;
  let ended: string | null = null;
  let barrier: Promise<void> = Promise.resolve();

  const fail = (error: unknown): void => {
    failure = error;
    for (const errorer of errorers) errorer(error);
  };

  const attach = (channel: Channel<Uint8Array, string>): void => {
    inner = channel;
    stops.clear();
    for (const reader of readers) stops.set(reader, channel.onFrame(reader));
    channel.onClose((reason) => {
      for (const closer of closers) closer(reason);
    });
    channel.onError((error) => fail(error));
  };

  const open = async (): Promise<Channel<Uint8Array, string>> => {
    if (inner !== null) return inner;
    if (innerPromise === null) {
      innerPromise = (async () => {
        await recoverFileRotation(path);
        const channel = fileChannel(path);
        if (ended !== null) {
          await channel.close(ended);
          return channel;
        }
        attach(channel);
        return channel;
      })();
    }
    return innerPromise;
  };

  /** Run one operation after everything asked before it; a failure is reported on `onError`. */
  const enqueue = (operation: () => Promise<void>): Promise<void> => {
    const run = barrier.then(operation);
    barrier = run.then(
      () => undefined,
      (error: unknown) => fail(error),
    );
    return run;
  };

  // Recovery starts at once, so a crash left next to the log is settled before a read or a write.
  void open().catch((error: unknown) => fail(error));

  return {
    async send(bytes: Uint8Array): Promise<void> {
      if (ended !== null) throw new ChannelClosed(ended);
      await enqueue(async () => {
        if (ended !== null) throw new ChannelClosed(ended);
        if (failure !== undefined) throw failure;
        const channel = await open();
        await channel.send(bytes);
      });
    },
    onFrame(handler) {
      readers.add(handler);
      if (inner !== null) stops.set(handler, inner.onFrame(handler));
      return () => {
        readers.delete(handler);
        const stop = stops.get(handler);
        stops.delete(handler);
        stop?.();
      };
    },
    onClose(handler) {
      closers.add(handler);
      return () => closers.delete(handler);
    },
    onError(handler) {
      errorers.add(handler);
      if (failure !== undefined) handler(failure);
      return () => errorers.delete(handler);
    },
    async close(reason = 'the file is closed'): Promise<void> {
      if (ended !== null) return;
      ended = reason;
      await barrier;
      const channel = inner ?? (await innerPromise?.catch(() => null));
      if (channel !== null && channel !== undefined) await channel.close(reason);
    },
    get info(): Record<string, unknown> {
      return inner?.info ?? { path };
    },
    async hasFrames(): Promise<boolean> {
      await barrier;
      if (failure !== undefined || ended !== null) return false;
      return (await open()).hasFrames().then((answer) => answer === true);
    },
    control(command) {
      if (command.op === 'rotate') {
        void enqueue(async () => {
          if (ended !== null) return;
          const to = typeof command.to === 'string' && command.to !== '' ? command.to : undefined;
          const old = inner;
          if (old !== null) {
            await old.close('the log is being rotated');
            inner = null;
            innerPromise = null;
          }
          await rotateFile(path, { ...(to === undefined ? {} : { to }), gzip: command.gzip === true });
          await open();
        }).catch(() => {});
        return;
      }
      void enqueue(async () => {
        if (ended !== null) return;
        const channel = await open();
        channel.control(command);
      }).catch(() => {});
    },
  };
}
