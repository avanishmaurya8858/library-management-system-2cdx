import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import type { LoanEvent, FineEvent } from '@library/contracts';
import { databasePool, openRabbit, publishEvent, transaction, type Rabbit } from '@library/runtime';
import { createReport } from '../../apps/report/src/app';
import { consumeReport } from '../../apps/report/src/consumer';
import { migrate } from '../../apps/report/src/migrate';
import { rebuild } from '../../apps/report/src/rebuild';
import { ReportRepository } from '../../apps/report/src/repository';

const pool = databasePool('report', 'library_test');
const repo = new ReportRepository(pool);
const year = randomInt(4000, 9000);
const first = year + '-12-31';
const second = (year + 1) + '-01-01';
const last = (year + 1) + '-01-02';
const concurrentDay = (year + 1) + '-01-03';
const loanId = randomUUID();
const fineId = randomUUID();
const memberId = randomUUID();
const correlationId = randomUUID();
const dueAt = first + 'T23:59:59.999Z';
const returnedAt = second + 'T00:00:00.000Z';
const data = { loanId, memberId, bookId: 'b01', copyId: 'c01', dueAt };
const opened: LoanEvent = {
  eventId: randomUUID(), correlationId, aggregateId: loanId, type: 'LoanOpened.v1',
  version: 1, occurredAt: first + 'T00:00:00.000Z', data,
};
const returned: LoanEvent = {
  eventId: randomUUID(), correlationId, aggregateId: loanId, type: 'LoanReturned.v1',
  version: 2, occurredAt: returnedAt, data: { ...data, returnedAt },
};
const fine: FineEvent = {
  eventId: randomUUID(), correlationId, aggregateId: fineId, type: 'FineAssessed.v1', version: 1,
  occurredAt: returnedAt, data: { fineId, memberId, loanId, copyId: 'c01', amountPaise: 500 },
};
const ids = [opened.eventId, returned.eventId, fine.eventId];
const brokers: Rabbit[] = [];
const readers: Rabbit[] = [];

beforeAll(async () => {
  await transaction(pool, migrate);
  await transaction(pool, migrate);
  const existing = await pool.query('SELECT day FROM report.daily WHERE day BETWEEN $1 AND $2', [first, concurrentDay]);
  expect(existing.rowCount).toBe(0);
});

afterAll(async () => {
  try {
    await Promise.all(readers.map(reader => reader.close()));
    for (const broker of brokers) {
      await broker.channel.deleteQueue(broker.queue);
      await broker.channel.deleteExchange(broker.exchange);
    }
  } finally {
    await Promise.all(brokers.map(broker => broker.close()));
    try {
      await transaction(pool, async client => {
        const removed = await client.query(
          'DELETE FROM report.events WHERE event_id=ANY($1) RETURNING day::text', [ids]);
        await client.query(`DELETE FROM report.daily d WHERE day=ANY($1::date[])
          AND NOT EXISTS (SELECT 1 FROM report.events e WHERE e.day=d.day)`, [removed.rows.map(row => row.day)]);
      });
    } finally {
      await pool.end();
    }
  }
});

it('handles reversed and duplicate RabbitMQ events and independently reconstructs identical daily rows', async () => {
  const loans = await openRabbit('loans-' + randomUUID(), 'report');
  brokers.push(loans);
  const fines = await openRabbit('fines-' + randomUUID(), 'report');
  brokers.push(fines);
  const loanReader = await openRabbit(loans.exchange, 'report');
  readers.push(loanReader);
  const fineReader = await openRabbit(fines.exchange, 'report');
  readers.push(fineReader);
  const loanAck = jest.spyOn(loanReader.channel, 'ack');
  const fineAck = jest.spyOn(fineReader.channel, 'ack');
  for (const message of [returned, returned, opened, opened]) await publishEvent(loans, message);
  for (const message of [fine, fine, opened]) await publishEvent(fines, message);
  await consumeReport(loanReader, pool, 'loans');
  await consumeReport(fineReader, pool, 'fines');
  for (let i = 0; i < 80 && loanAck.mock.calls.length + fineAck.mock.calls.length < 7; i++) await sleep(100);
  expect(loanAck).toHaveBeenCalledTimes(4);
  expect(fineAck).toHaveBeenCalledTimes(3);
  const before = await repo.daily(first, last);
  expect(before).toEqual([
    { date: first, loans: 1, returns: 0, assessedPaise: 0 },
    { date: second, loans: 0, returns: 1, assessedPaise: 500 },
    { date: last, loans: 0, returns: 0, assessedPaise: 0 },
  ]);
  const metrics = await request(createReport(pool)).get('/metrics').expect(200);
  expect(metrics.text).toMatch(/library_consumer_failures_total\{.*reason="invalid".*\} 1/);
  for (let pass = 0; pass < 2; pass++) {
    await transaction(pool, async client => {
      expect((await rebuild(client)).mismatches).toBe(0);
      const replay = await client.query(`SELECT to_char(day,'YYYY-MM-DD') AS date, loans::int, returns::int,
        assessed_paise::int AS "assessedPaise" FROM pg_temp.replay WHERE day BETWEEN $1 AND $2 ORDER BY day`,
      [first, last]);
      expect(replay.rows).toEqual(before.slice(0, 2));
    });
  }
  expect(await repo.daily(first, last)).toEqual(before);
});

it('elects a single writer under concurrent redelivery and sums distinct same-day fines', async () => {
  const messages = [150, 250, 350].map(amountPaise => {
    const id = randomUUID();
    const eventId = randomUUID();
    ids.push(eventId);
    return { ...fine, eventId, aggregateId: id, occurredAt: concurrentDay + 'T01:00:00Z',
      data: { ...fine.data, fineId: id, loanId: randomUUID(), amountPaise } };
  });
  const results = await Promise.all([...messages, ...messages].map(event => repo.record(event)));
  expect(results.filter(Boolean)).toHaveLength(3);
  expect(await repo.daily(concurrentDay, concurrentDay)).toEqual([{ date: concurrentDay, loans: 0, returns: 0, assessedPaise: 750 }]);
  expect((await transaction(pool, rebuild)).mismatches).toBe(0);
});

it('detects projection drift without overwriting the live row', async () => {
  const day = year + '-03-01';
  const inserted = await pool.query(
    'INSERT INTO report.daily(day,loans,returns,assessed_paise) VALUES ($1,1,0,0) ON CONFLICT DO NOTHING', [day]);
  expect(inserted.rowCount).toBe(1);
  try {
    expect((await transaction(pool, rebuild)).mismatches).toBe(1);
    expect(await repo.daily(day, day)).toEqual([{ date: day, loans: 1, returns: 0, assessedPaise: 0 }]);
  } finally {
    await pool.query('DELETE FROM report.daily WHERE day=$1', [day]);
  }
});
