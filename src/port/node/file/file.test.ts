// ── one file, both ways ─────────────────────────────────────────────────────
//
// Run:  bun test src/ports/file/file.test.ts
//
// A real file on a temporary directory.  What is proven: what the file already holds is read on the first
// subscription, a write comes back to the same reader, and a read takes only what it has not taken before.

import { appendFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { afterEach, describe, expect, it } from 'vitest';

import { rotatedFileChannel } from './rotate.js';
import { fileChannel } from './file.js';

const opened: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const shut of opened.reverse()) await shut();
  opened.length = 0;
});

const decoder = new TextDecoder();

/** A file holding what it was given, and a channel over it. */
async function file(held = ''): Promise<{ path: string; channel: ReturnType<typeof fileChannel> }> {
  const dir = await mkdtemp(join(tmpdir(), 'file-'));
  const path = join(dir, 'j.txt');
  await writeFile(path, held);
  const channel = fileChannel(path);
  opened.push(async () => {
    await channel.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { path, channel };
}

/** The same, through the channel that can rotate the file. */
async function rotated(held = ''): Promise<{ path: string; channel: ReturnType<typeof rotatedFileChannel> }> {
  const dir = await mkdtemp(join(tmpdir(), 'file-'));
  const path = join(dir, 'j.txt');
  await writeFile(path, held);
  const channel = rotatedFileChannel(path);
  opened.push(async () => {
    await channel.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { path, channel };
}

function until(condition: () => boolean, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let waited = 0;
    const tick = (): void => {
      if (condition()) return resolve();
      waited += 10;
      if (waited > 3000) return reject(new Error(`${what} did not happen`));
      setTimeout(tick, 10);
    };
    tick();
  });
}

describe('a file as a channel', () => {
  it('hands over what the file already holds', async () => {
    const { channel } = await file('first\nsecond\n');
    const seen: string[] = [];
    channel.onFrame((bytes) => seen.push(decoder.decode(bytes)));
    await until(() => seen.length === 1, 'the framed file');
    expect(seen.join('')).toBe('first\nsecond\n');
  });

  it('reads only what it has not read: a second frame is the second write', async () => {
    const { channel } = await file('one');
    const seen: string[] = [];
    channel.onFrame((bytes) => seen.push(decoder.decode(bytes)));
    await until(() => seen.length === 1, 'the file it found');

    await channel.send(new TextEncoder().encode(' two'));
    await until(() => seen.length === 2, 'what was sent');
    expect(seen).toEqual(['one', ' two']);
  });

  it('wakes every channel on the same path', async () => {
    const { path, channel } = await file('one');
    const other = fileChannel(path);
    opened.push(() => other.close());
    const here: string[] = [];
    const there: string[] = [];
    channel.onFrame((bytes) => here.push(decoder.decode(bytes)));
    other.onFrame((bytes) => there.push(decoder.decode(bytes)));
    await until(
      () => here.length === 1 && there.length === 1,
      'both channels reading what the file holds',
    );

    await channel.send(new TextEncoder().encode(' two'));
    await until(() => there.length === 2, 'the other channel hearing the write');
    expect(there.join('')).toBe('one two');
  });
});

describe("a file, asked whether it has more", () => {
  it("says what it holds past the cursor, and answers again when it grows", async () => {
    const { path, channel } = await file("first");
    const frames: string[] = [];
    channel.onFrame((bytes) => frames.push(decoder.decode(bytes)));

    // Either the bytes are there or the read for them is running: both mean a frame is coming.
    expect(await channel.hasFrames()).toBe(true);
    await until(() => frames.length === 1, "the first frame");
    expect(frames).toEqual(["first"]);
    // Nothing past the cursor and nothing being fetched — the file has been handed over.
    expect(await channel.hasFrames()).toBe(false);

    // Written around the channel, which is what another process does: the length is still the truth.
    await appendFile(path, "second");
    expect(await channel.hasFrames()).toBe(true);
  });
});

describe('a file, rotated', () => {
  it('keeps what was there in .old, starts empty, and reads the next write from the new file', async () => {
    const { path, channel } = await rotated('old\n');
    const seen: string[] = [];
    channel.onFrame((bytes) => seen.push(decoder.decode(bytes)));
    await until(() => seen.length === 1, 'what the file held before the rotation');

    channel.control({ op: 'rotate' });
    await until(() => existsSync(`${path}.old`), 'the rotated file');
    expect(readFileSync(`${path}.old`, 'utf8')).toBe('old\n');
    await until(() => readFileSync(path, 'utf8') === '', 'the new empty log');
    expect(readFileSync(path, 'utf8')).toBe('');

    await channel.send(new TextEncoder().encode('new\n'));
    await until(() => seen.length === 2, 'the write after the rotation');
    // The archive is a copy of its own: writing the new log does not change it.
    expect(readFileSync(`${path}.old`, 'utf8')).toBe('old\n');
    expect(seen.join('')).toBe('old\nnew\n');
  });

  it('takes a name for the rotated file, beside the one being rotated', async () => {
    const { path, channel } = await rotated('first');
    const seen: string[] = [];
    channel.onFrame((bytes) => seen.push(decoder.decode(bytes)));
    await until(() => seen.length === 1, 'the first frame');

    channel.control({ op: 'rotate', to: 'taken.log' });
    const beside = join(dirname(path), 'taken.log');
    await until(() => existsSync(beside), 'the rotated file');
    expect(readFileSync(beside, 'utf8')).toBe('first');
    expect(existsSync(path)).toBe(true);
  });

  it('lands a write asked for right after the rotation in the new file, not the renamed one', async () => {
    const { path, channel } = await rotated('old');
    channel.control({ op: 'rotate' });
    await channel.send(new TextEncoder().encode('new'));

    await until(() => existsSync(`${path}.old`), 'the rotated file');
    expect(readFileSync(`${path}.old`, 'utf8')).toBe('old');
    expect(readFileSync(path, 'utf8')).toBe('new');
    await channel.close();
  });
});

describe('a file, rewritten in place', () => {
  it('stages bytes in a temp file and swaps them in only at commit', async () => {
    const { path, channel } = await file('old one\nold two\n');
    const seen: string[] = [];
    channel.onFrame((bytes) => seen.push(decoder.decode(bytes)));
    await until(() => seen.length === 1, 'what the file held before the rewrite');

    channel.control({ op: 'rewrite' });
    await channel.send(new TextEncoder().encode('new\n'));
    // Before the commit the log at the path is still the old one, and nothing new was handed to its reader.
    expect(readFileSync(path, 'utf8')).toBe('old one\nold two\n');
    expect(seen.join('')).toBe('old one\nold two\n');
    expect(existsSync(`${path}.rewrite`)).toBe(true);

    channel.control({ op: 'commit' });
    await until(() => readFileSync(path, 'utf8') === 'new\n', 'the commit');
    await until(() => seen.length === 2, 'the replaced log handed over');
    expect(seen[1]).toBe('new\n');
    expect(existsSync(`${path}.rewrite`)).toBe(false);

    await channel.send(new TextEncoder().encode('more\n'));
    await until(() => seen.length === 3, 'the write after the commit');
    expect(readFileSync(path, 'utf8')).toBe('new\nmore\n');
  });

  it('leaves the old file at the path when a rewrite is abandoned before commit', async () => {
    const { path, channel } = await file('old\n');
    channel.control({ op: 'rewrite' });
    await channel.send(new TextEncoder().encode('partial\n'));
    await channel.close();
    expect(readFileSync(path, 'utf8')).toBe('old\n');
    // The next rewrite truncates the leftover temp file and commits from scratch.
    const again = fileChannel(path);
    opened.push(() => again.close());
    again.control({ op: 'rewrite' });
    await again.send(new TextEncoder().encode('compact\n'));
    again.control({ op: 'commit' });
    await until(() => readFileSync(path, 'utf8') === 'compact\n', 'the second rewrite');
  });
});

describe('a file, rotated and archived', () => {
  it('keeps the old file as the archive, and gzips it when asked', async () => {
    const { path, channel } = await rotated('old log\n');
    channel.control({ op: 'rotate', to: 'archive.jsonl', gzip: true });
    const archive = join(dirname(path), 'archive.jsonl');
    const gz = `${archive}.gz`;
    await until(() => existsSync(gz), 'the gzipped archive');
    await until(() => readFileSync(path, 'utf8') === '', 'the new empty log');
    expect(gunzipSync(readFileSync(gz)).toString()).toBe('old log\n');
    expect(existsSync(archive)).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('');
  });

  it('keeps the old file as a plain archive when gzip is not asked for', async () => {
    const { path, channel } = await rotated('old log\n');
    channel.control({ op: 'rotate', to: 'archive.jsonl' });
    const archive = join(dirname(path), 'archive.jsonl');
    await until(() => existsSync(archive), 'the archive');
    await until(() => readFileSync(path, 'utf8') === '', 'the new empty log');
    expect(readFileSync(archive, 'utf8')).toBe('old log\n');
    expect(readFileSync(path, 'utf8')).toBe('');
  });
});

describe('a rotation a crash left in flight', () => {
  const controlFor = (file: string): string => join(dirname(file), `.${basename(file)}.rotate`);
  const tempFor = (file: string, tag: string): string => join(dirname(file), `.${basename(file)}.${tag}`);

  interface Planned {
    version: 1;
    oldPath: string;
    archivePath: string;
    newTemp: string;
    archiveTemp: string;
    compress: boolean;
    oldDev: number;
    oldIno: number;
    oldSize: number;
  }

  async function planned(path: string, archive: string, tag: string): Promise<Planned> {
    const found = statSync(path);
    const record: Planned = {
      version: 1,
      oldPath: path,
      archivePath: archive,
      newTemp: tempFor(path, `${tag}new`),
      archiveTemp: tempFor(archive, `${tag}arc`),
      compress: false,
      oldDev: found.dev,
      oldIno: found.ino,
      oldSize: found.size,
    };
    await writeFile(controlFor(path), JSON.stringify(record));
    await writeFile(controlFor(archive), JSON.stringify(record));
    return record;
  }

  async function workspace(): Promise<{ dir: string; path: string; archive: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'rotation-crash-'));
    const path = join(dir, 'log.txt');
    await writeFile(path, 'old log\n');
    return { dir, path, archive: join(dir, 'log.txt.old') };
  }

  it('resumes when the archive was not renamed yet', async () => {
    const { dir, path, archive } = await workspace();
    const record = await planned(path, archive, 'a');
    // A partial archive temp from the interrupted write.
    await writeFile(record.archiveTemp, 'part');
    const channel = rotatedFileChannel(path);
    opened.push(async () => {
      await channel.close();
      await rm(dir, { recursive: true, force: true });
    });
    await until(() => readFileSync(path, 'utf8') === '', 'the new empty log');
    await until(() => !existsSync(controlFor(path)), 'the control files removed');
    expect(readFileSync(archive, 'utf8')).toBe('old log\n');
    expect(existsSync(controlFor(path))).toBe(false);
    expect(existsSync(controlFor(archive))).toBe(false);
    expect(existsSync(record.archiveTemp)).toBe(false);
  });

  it('resumes when the archive was renamed but the new log was not', async () => {
    const { dir, path, archive } = await workspace();
    await planned(path, archive, 'b');
    await writeFile(archive, 'old log\n');
    const channel = rotatedFileChannel(path);
    opened.push(async () => {
      await channel.close();
      await rm(dir, { recursive: true, force: true });
    });
    await until(() => readFileSync(path, 'utf8') === '', 'the new empty log');
    await until(() => !existsSync(controlFor(path)), 'the control files removed');
    expect(readFileSync(archive, 'utf8')).toBe('old log\n');
    expect(existsSync(controlFor(path))).toBe(false);
  });

  it('only cleans up when the new log already took the path', async () => {
    const { dir, path, archive } = await workspace();
    const record = await planned(path, archive, 'c');
    await writeFile(archive, 'old log\n');
    // The new empty log was already renamed over the path, so it has a different inode than the recorded old one.
    const moved = join(dir, 'moved-in');
    await writeFile(moved, '');
    await rename(moved, path);
    expect(statSync(path).ino).not.toBe(record.oldIno);

    const channel = rotatedFileChannel(path);
    opened.push(async () => {
      await channel.close();
      await rm(dir, { recursive: true, force: true });
    });
    await until(() => !existsSync(controlFor(path)), 'the control files removed');
    expect(readFileSync(path, 'utf8')).toBe('');
    expect(readFileSync(archive, 'utf8')).toBe('old log\n');
    expect(existsSync(controlFor(archive))).toBe(false);
  });
});
