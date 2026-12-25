import type { Delivery } from '@library/runtime';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { backoff } from '../../apps/borrowing/src/relay';
import { decode, processRecord } from '../../apps/notification/src/consumer';

const id = randomUUID();
const key = Buffer.from(id);
const event = {
  aggregateId: id, type: 'LoanOpened.v1', version: 1, eventId: randomUUID(),
  occurredAt: new Date().toISOString(), correlationId: 'demo-1',
  data: { memberId: randomUUID(), loanId: id, copyId: 'c01', bookId: 'b01', dueAt: new Date().toISOString() },
};

it('caps relay backoff at 30 seconds', () => {
  expect([0, 1, 2, 10, 100].map(backoff)).toEqual([250, 500, 1000, 30000, 30000]);
});
it('accepts a keyed v1 event and rejects malformed, misrouted or unsupported messages', () => {
  const raw = Buffer.from(JSON.stringify(event));
  expect(decode(key, raw)).toEqual(event);
  expect(decode(null, raw)).toBeUndefined();
  expect(decode(key, null)).toBeUndefined();
  for (const change of [{ version: 2 }, { type: 'LoanOpened.v2' }, { email: 'private' },
    { data: { ...event.data, loanId: randomUUID() } }]) {
    expect(decode(key, Buffer.from(JSON.stringify({ ...event, ...change })))).toBeUndefined();
  }
});

it('limits attempts and durably quarantines an exhausted record', async () => {
  const query = jest.fn().mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ rowCount: 1 });
  const record = { fields: { routingKey: id }, content: Buffer.from(JSON.stringify(event)) } as Delivery;
  await processRecord({ query } as unknown as Pool, 'test', record);
  expect(query).toHaveBeenCalledTimes(4);
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining('notification.dead_letters'),
    expect.arrayContaining(['RETRIES_EXHAUSTED']));
});

it('propagates quarantine failures so the caller cannot acknowledge the delivery', async () => {
  const query = jest.fn().mockRejectedValue(new Error('storage unavailable'));
  const record = { fields: { routingKey: id }, content: Buffer.from('{') } as Delivery;
  await expect(processRecord({ query } as unknown as Pool, 'test', record)).rejects.toThrow('storage unavailable');
  expect(query).toHaveBeenCalledTimes(1);
});
