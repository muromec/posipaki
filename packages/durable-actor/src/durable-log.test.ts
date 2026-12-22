// ── starting a durable actor over its log ───────────────────────────────────
//
// Run:  bun test src/durable-log.test.ts
//
// The authority is the process; starting it through the caller's spawn keeps it in the caller's tree, and
// `addRecord` awaits its answer on that process handle.

import { afterEach, describe, expect, it } from 'vitest';

import { counterSpec, type Counter, type CounterAsk, type CounterRecord } from './counter';
import { addRecord, openDurableLog } from './durable-log';
import { logChannel } from './log';
import { Refused } from './upstream';
import { vacuumProcess } from './vacuum';

const sealed: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const shut of sealed.reverse()) await shut();
  sealed.length = 0;
});

describe('a durable log', () => {
  it('adds requests, answers refusals and watches the fold it changed', async () => {
    const log = logChannel<CounterRecord>([{ type: 'COUNTED', by: 'me', total: 1, added: 1 }]);
    const durable = await openDurableLog(counterSpec, log, { name: 'counter' });
    sealed.push(async () => {
      await durable.stop();
    });
    // Attached, so the process stays up between the requests.
    durable.send({ type: 'ATTACH' });
    expect(durable.state?.state).toEqual({ total: 1, added: 1, by: 'me' });

    const seen: Array<Counter | null> = [];
    let known = durable.state?.state ?? null;
    const stop = durable.subscribe('state', () => {
      const now = durable.state?.state ?? null;
      if (JSON.stringify(known) === JSON.stringify(now)) return;
      known = now;
      seen.push(now);
    });
    sealed.push(stop);

    await addRecord(durable, { n: 4, by: 'caller' });
    expect(durable.state?.state).toEqual({ total: 5, added: 2, by: 'caller' });
    expect(seen).toEqual([{ total: 5, added: 2, by: 'caller' }]);

    await expect(addRecord(durable, { n: -9, by: 'caller' })).rejects.toBeInstanceOf(Refused);
    await expect(addRecord(durable, { n: -9, by: 'caller' })).rejects.toMatchObject({
      reason: '5 and -9 is below zero',
    });
    // A refusal changes nothing and tells no state watcher.
    expect(durable.state?.state).toEqual({ total: 5, added: 2, by: 'caller' });
    expect(seen).toEqual([{ total: 5, added: 2, by: 'caller' }]);
  });

  it('vacuums its log and leaves the caller in the same fold', async () => {
    const log = logChannel<CounterRecord>([
      { type: 'ADD', by: 'me', n: 2 },
      { type: 'ADD', by: 'me', n: 3 },
    ]);
    const durable = await openDurableLog(counterSpec, log, { name: 'counter' });
    sealed.push(async () => {
      await durable.stop();
    });
    durable.send({ type: 'ATTACH' });
    await addRecord(durable, { n: 1, by: 'caller' });
    const before = durable.state?.state;
    expect(before).toEqual({ total: 6, added: 3, by: 'caller' });

    await vacuumProcess(durable);
    expect(durable.state?.state).toEqual(before);
    expect(log.info['records']).toBe(1);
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
    sealed.push(async () => {
      await durable.stop();
    });
    expect(asked).toEqual({ name: 'mine' });
    expect(durable.state?.state).toEqual({ total: 2, added: 1, by: 'me' });
  });
});
