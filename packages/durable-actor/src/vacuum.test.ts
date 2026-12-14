// ── vacuum: a log rewritten as what its state needs ─────────────────────────
//
// Run:  bun test src/vacuum.test.ts
//
// An append-only log keeps every change; a vacuum rewrites it as the records that rebuild the present state from
// nothing.  What is proven: the rewrite leaves the same fold, a follower is told nothing it was not told before, a
// request that arrives during the rewrite is answered afterwards, and the log on the other side of a restart folds
// to the state it was vacuumed at.

import { afterEach, describe, expect, it } from 'vitest';

import type { Channel } from 'posipaki/port';

import { counterSpec, type CounterRecord } from './counter';
import { openLog } from './log';
import { mirrorChannel } from './mirror';
import { type RecordOutMessage } from './interface';
import { makeDurableActor } from './record';
import { vacuum, vacuumProcess } from './vacuum';

const counter = makeDurableActor(counterSpec);

type Proc = Awaited<ReturnType<typeof counter.spawn>>;

const sealed: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const shut of sealed.reverse()) await shut();
  sealed.length = 0;
});

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let waited = 0; waited < 3000; waited += 10) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`${what} did not happen`);
}

function said(proc: Proc, requestId: string): Promise<RecordOutMessage> {
  return new Promise<RecordOutMessage>((resolve) => {
    const stop = proc.subscribe('message', (message) => {
      if (message.requestId !== requestId) return;
      stop();
      resolve(message as RecordOutMessage);
    });
  });
}

async function running(initial: CounterRecord[]): Promise<{
  log: ReturnType<typeof openLog<CounterRecord>>;
  proc: Proc;
}> {
  const log = openLog<CounterRecord>(initial);
  const proc = await counter.spawn({ log: log.channel() }, { name: 'counter' });
  await proc.ready();
  sealed.push(async () => {
    proc.send({ type: 'STOP' });
    await proc.wait();
  });
  // Attached, so the process stays up between the requests this test makes.
  proc.send({ type: 'ATTACH' });
  await until(() => (proc.state?.watching ?? 0) === 1, 'the watcher');
  return { log, proc };
}

describe('vacuum, the records', () => {
  it('gives the records that rebuild the state from nothing', () => {
    const state = { total: 7, added: 3, by: 'you' };
    expect(vacuum(counterSpec, state)).toEqual([
      { type: 'COUNTED', by: 'you', total: 7, added: 3 },
    ]);
    // An empty log holds nothing, so there is nothing to rebuild and no record to write.
    expect(vacuum(counterSpec, null)).toEqual([]);
  });

  it('refuses a diff that does not fold back into the state, before touching the log', () => {
    const broken = { ...counterSpec, diff: () => [] };
    const log = openLog<CounterRecord>([
      { type: 'ADD', by: 'me', n: 2 },
      { type: 'ADD', by: 'me', n: 3 },
    ]);
    const channel = log.channel();
    expect(() => vacuum(broken, { total: 5, added: 2, by: 'me' })).toThrow(/did not rebuild/);
    // The channel was only read for its count: nothing was rotated or written.
    expect(channel.info['records']).toBe(2);
  });
});

describe('vacuum, the rewrite', () => {
  it('rewrites a file-backed channel as the records that rebuild its state', async () => {
    // The log is a file on disk, as a thread's log is: the same verbs, and the rewrite is read back from it.
    const { fileChannel } = await import('posipaki/port/node');
    const { linesChannel, mapChannel } = await import('posipaki/port');
    const { mkdtemp, readFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');

    const dir = await mkdtemp(join(tmpdir(), 'durable-vacuum-'));
    const path = join(dir, 'counter.jsonl');
    const channel = mapChannel<CounterRecord, string, string>(
      linesChannel(fileChannel(path)),
      (record) => JSON.stringify(record),
      (line) => JSON.parse(line) as CounterRecord,
    );

    const proc = await counter.spawn({ log: channel }, { name: 'file-counter' });
    sealed.push(async () => {
      proc.send({ type: 'STOP' });
      await proc.wait();
    });
    await proc.ready();
    proc.send({ type: 'ATTACH' });
    await until(() => (proc.state?.watching ?? 0) === 1, 'the watcher');

    for (const [requestId, n] of [
      ['r-1', 2],
      ['r-2', 3],
    ] as const) {
      const answered = said(proc, requestId);
      proc.send({ type: 'ADD_RECORD', requestId, request: { n, by: 'me' } });
      expect(await answered).toEqual({ type: 'RECORD_ACCEPTED', requestId });
    }
    await until(() => proc.state?.state?.total === 5, 'the fold');
    const before = proc.state?.state;
    expect((await readFile(path, 'utf-8')).trim().split('\n')).toHaveLength(2);

    await vacuumProcess(proc);
    expect(proc.state?.state).toEqual(before);
    // The file now holds one line: the record that rebuilds the state.
    expect((await readFile(path, 'utf-8')).trim().split('\n')).toEqual([
      JSON.stringify({ type: 'COUNTED', by: 'me', total: 5, added: 2 }),
    ]);
    // And writing goes on into the same file.
    const answered = said(proc, 'r-3');
    proc.send({ type: 'ADD_RECORD', requestId: 'r-3', request: { n: 4, by: 'me' } });
    expect(await answered).toEqual({ type: 'RECORD_ACCEPTED', requestId: 'r-3' });
    expect(proc.state?.state).toEqual({ total: 9, added: 3, by: 'me' });
  });

  it('recovers on the old log when a rewrite crashed before its commit', async () => {
    const { fileChannel } = await import('posipaki/port/node');
    const { linesChannel, mapChannel } = await import('posipaki/port');
    const { existsSync } = await import('node:fs');
    const { mkdtemp, readFile, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');

    const dir = await mkdtemp(join(tmpdir(), 'durable-crash-'));
    const path = join(dir, 'counter.jsonl');
    const old: CounterRecord[] = [
      { type: 'ADD', by: 'me', n: 2 },
      { type: 'ADD', by: 'me', n: 3 },
    ];
    const held = old.map((record) => JSON.stringify(record)).join('\n') + '\n';
    await writeFile(path, held);

    // A rewrite that got as far as staging and then died: the bytes are in the temp file, nothing was committed.
    const crashed = fileChannel(path);
    crashed.control({ op: 'rewrite' });
    await crashed.send(new TextEncoder().encode('{"type":"COUNTED"'));
    await crashed.close();
    expect(await readFile(path, 'utf-8')).toBe(held);
    expect(existsSync(`${path}.rewrite`)).toBe(true);

    // A fresh process reads the log at the path: the half-staged rewrite is not part of it.
    const channel = mapChannel<CounterRecord, string, string>(
      linesChannel(fileChannel(path)),
      (record) => JSON.stringify(record),
      (line) => JSON.parse(line) as CounterRecord,
    );
    const proc = await counter.spawn({ log: channel }, { name: 'recovered' });
    sealed.push(async () => {
      proc.send({ type: 'STOP' });
      await proc.wait();
    });
    await proc.ready();
    proc.send({ type: 'ATTACH' });
    await until(() => proc.state?.state?.total === 5, 'the fold of the old log');

    // And a vacuum from here drops the stale temp file and replaces the log.
    await vacuumProcess(proc);
    expect(proc.state?.state).toEqual({ total: 5, added: 2, by: 'me' });
    expect(await readFile(path, 'utf-8')).toBe(
      `${JSON.stringify({ type: 'COUNTED', by: 'me', total: 5, added: 2 })}\n`,
    );
    expect(existsSync(`${path}.rewrite`)).toBe(false);
  });

  it('leaves the state alone and shrinks the log, and the log restarts at that state', async () => {
    const { log, proc } = await running([
      { type: 'ADD', by: 'me', n: 2 },
      { type: 'ADD', by: 'me', n: 3 },
    ]);
    await until(() => proc.state?.state?.total === 5, 'the first fold');
    const before = proc.state?.state;
    const told: CounterRecord[] = [];

    // A follower of the authority: the mirror says where it stands once, then only what changed.
    const mirror = mirrorChannel(proc, counterSpec);
    mirror.onFrame((record) => told.push(record));
    await until(() => told.length === 1, 'the mirror to speak');
    expect(told).toEqual([{ type: 'COUNTED', by: 'me', total: 5, added: 2 }]);

    await vacuumProcess(proc);
    expect(proc.state?.state).toEqual(before);
    // Nothing was told: the state never left the fold it was in.
    expect(told).toEqual([{ type: 'COUNTED', by: 'me', total: 5, added: 2 }]);
    expect(log.channel().info['records']).toBe(1);

    // A restart reads the vacuumed log and comes up in the same state.
    const again = await counter.spawn({ log: log.channel() }, { name: 'again' });
    sealed.push(async () => {
      again.send({ type: 'STOP' });
      await again.wait();
    });
    await again.ready();
    expect(again.state?.state).toEqual(before);
  });

  it('holds a request that arrives while the log is being rewritten, and answers it afterwards', async () => {
    const log = openLog<CounterRecord>([
      { type: 'ADD', by: 'me', n: 2 },
      { type: 'ADD', by: 'me', n: 3 },
    ]);
    // The channel below is the in-memory log, wrapped so its staged writes wait after a rewrite starts: the rewrite
    // is made slow on purpose, so a request can land in the middle of it.
    const backing = log.channel();
    let staged = false;
    let held = false;
    let release: () => void = () => {};
    const blocked = new Promise<void>((resolve) => (release = resolve));
    const slow: Channel<CounterRecord, string> = {
      ...backing,
      async send(record) {
        if (held) await blocked;
        return backing.send(record);
      },
      control(command) {
        if (command.op === 'rewrite') {
          staged = true;
          held = true;
        }
        backing.control(command);
      },
    };
    const proc = await counter.spawn({ log: slow }, { name: 'slow' });
    sealed.push(async () => {
      proc.send({ type: 'STOP' });
      await proc.wait();
    });
    await proc.ready();
    proc.send({ type: 'ATTACH' });
    await until(() => proc.state?.state?.total === 5, 'the first fold');

    const vacuumSaid = said(proc, 'vac-1');
    proc.send({ type: 'VACUUM', requestId: 'vac-1' });
    await until(() => staged, 'the rewrite to start');

    const during = said(proc, 'during');
    proc.send({ type: 'ADD_RECORD', requestId: 'during', request: { n: 4, by: 'me' } });
    // The rewrite is still blocked, so the request cannot have been taken against the old state or against nothing.
    expect(proc.state?.state?.total).toBe(5);

    release();
    expect(await vacuumSaid).toEqual({ type: 'VACUUMED', requestId: 'vac-1' });
    expect(await during).toEqual({ type: 'RECORD_ACCEPTED', requestId: 'during' });
    expect(proc.state?.state).toEqual({ total: 9, added: 3, by: 'me' });
    expect(log.channel().info['records']).toBe(2);
  });

  it('answers a vacuum over an empty log without writing anything', async () => {
    const { log, proc } = await running([]);
    expect(proc.state?.state).toBeNull();
    await vacuumProcess(proc);
    expect(proc.state?.state).toBeNull();
    expect(log.channel().info['records']).toBe(0);
  });
});
