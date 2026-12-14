// ── a durable actor wrapped in the verbs a caller uses ──────────────────────
//
// Run:  bun test src/durable-log.test.ts
//
// The wrapper keeps the process and its log together: add a request and await its answer, watch the fold, vacuum
// the log, stop the process.  The store is started over a log channel the caller supplies, or through a spawn the
// caller has (a fork in its own tree).

import { afterEach, describe, expect, it } from 'vitest';

import { counterSpec, type Counter, type CounterAsk, type CounterRecord } from './counter';
import { openDurableLog } from './durable-log';
import { logChannel } from './log';
import { Refused } from './upstream';

const sealed: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const shut of sealed.reverse()) await shut();
  sealed.length = 0;
});

describe('a durable log', () => {
  it('adds requests, answers refusals and watches the fold it changed', async () => {
    const log = logChannel<CounterRecord>([{ type: 'COUNTED', by: 'me', total: 1, added: 1 }]);
    const durable = await openDurableLog(counterSpec, log, { name: 'counter' });
    sealed.push(() => durable.stop());
    // Attached, so the process stays up between the requests.
    durable.proc.send({ type: 'ATTACH' });
    expect(durable.state).toEqual({ total: 1, added: 1, by: 'me' });

    const seen: Array<Counter | null> = [];
    const stop = durable.subscribe((state) => seen.push(state));
    sealed.push(stop);

    await durable.add({ n: 4, by: 'caller' });
    expect(durable.state).toEqual({ total: 5, added: 2, by: 'caller' });
    expect(seen).toEqual([{ total: 5, added: 2, by: 'caller' }]);

    await expect(durable.add({ n: -9, by: 'caller' })).rejects.toBeInstanceOf(Refused);
    await expect(durable.add({ n: -9, by: 'caller' })).rejects.toMatchObject({
      reason: '5 and -9 is below zero',
    });
    // A refusal changes nothing and tells no state watcher.
    expect(durable.state).toEqual({ total: 5, added: 2, by: 'caller' });
    expect(seen).toEqual([{ total: 5, added: 2, by: 'caller' }]);
  });

  it('vacuums its log and leaves the caller in the same fold', async () => {
    const log = logChannel<CounterRecord>([
      { type: 'ADD', by: 'me', n: 2 },
      { type: 'ADD', by: 'me', n: 3 },
    ]);
    const durable = await openDurableLog(counterSpec, log, { name: 'counter' });
    sealed.push(() => durable.stop());
    durable.proc.send({ type: 'ATTACH' });
    await durable.add({ n: 1, by: 'caller' });
    const before = durable.state;
    expect(before).toEqual({ total: 6, added: 3, by: 'caller' });

    await durable.vacuum();
    expect(durable.state).toEqual(before);
    expect(durable.log.info['records']).toBe(1);
  });

  it('starts the actor through the spawn the caller has, for a process in its own tree', async () => {
    const log = logChannel<CounterRecord>([{ type: 'COUNTED', by: 'me', total: 2, added: 1 }]);
    let asked: { name?: string } | undefined;
    const durable = await openDurableLog<Counter, CounterRecord, CounterAsk>(counterSpec, log, {
      name: 'mine',
      spawn: async (args, name) => {
        asked = { name };
        const { makeDurableActor } = await import('./record');
        return makeDurableActor(counterSpec).spawn(args, { name });
      },
    });
    sealed.push(() => durable.stop());
    expect(asked).toEqual({ name: 'mine' });
    expect(durable.state).toEqual({ total: 2, added: 1, by: 'me' });
  });
});
