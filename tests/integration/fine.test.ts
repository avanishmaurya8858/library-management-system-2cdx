import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { type LoanReturned } from '@library/contracts';
import { databasePool, openRabbit, publishEvent, publishLoan, relayPending, transaction,
  type Rabbit } from '@library/runtime';
import { migrate } from '../../apps/fine/src/migrate';
import { FineRepository } from '../../apps/fine/src/repository';
import { consumeReturns } from '../../apps/fine/src/workers';
import { migrate as migrateInbox } from '../../apps/notification/src/migrate';
import { consume } from '../../apps/notification/src/consumer';

const db = databasePool('fine', 'library_test');
const inbox = databasePool('notification', 'library_test');
const fines = new FineRepository(db);
const member = randomUUID();
const loanIds: string[] = [];
const exchanges: Rabbit[] = [];
const listeners: Rabbit[] = [];

function returned(secondsLate: number): LoanReturned {
  const loanId = randomUUID();
  loanIds.push(loanId);
  const dueAt = '2024-02-29T10:30:00.000Z';
  const returnedAt = new Date(Date.parse(dueAt) + secondsLate * 1000).toISOString();
  return {
    type: 'LoanReturned.v1', eventId: randomUUID(), aggregateId: loanId, version: 2,
    correlationId: randomUUID(), occurredAt: returnedAt,
    data: { loanId, memberId: member, bookId: 'b01', copyId: 'c01', dueAt, returnedAt },
  };
}

async function until(done: () => Promise<boolean>) {
  for (let i = 0; i < 60; i++) {
    if (await done()) return;
    await sleep(100);
  }
  throw new Error('Timed out waiting for durable effect');
}

beforeAll(async () => {
  await transaction(db, migrate);
  await transaction(inbox, migrateInbox);
});

afterAll(async () => {
  try {
    for (const broker of listeners) await broker.close();
    for (const broker of exchanges) {
      await broker.channel.deleteQueue(broker.queue);
      await broker.channel.deleteExchange(broker.exchange);
    }
  } finally {
    await Promise.all(exchanges.map(broker => broker.close()));
    await inbox.query('DELETE FROM notification.inbox WHERE recipient=$1', [member]);
    await db.query('DELETE FROM fine.ledger WHERE member_id=$1', [member]);
    await db.query('DELETE FROM fine.processed_returns WHERE loan_id=ANY($1)', [loanIds]);
    await Promise.all([db.end(), inbox.end()]);
  }
});

it('deduplicates concurrent deliveries by both source event and loan ID', async () => {
  const event = returned(86401);
  const results = await Promise.all([event, event, { ...event, eventId: randomUUID() }]
    .map(input => fines.assess(input)));
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(results.find(Boolean)?.data.amountPaise).toBe(1000);
  const duplicateId = returned(1);
  expect(await fines.assess({ ...duplicateId, eventId: event.eventId })).toBeUndefined();
  expect(await fines.assess(returned(0))).toBeUndefined();
  expect((await db.query('SELECT 1 FROM fine.ledger WHERE loan_id=$1', [event.aggregateId])).rowCount).toBe(1);
});

it('rolls back the processed marker and debit if outgoing event validation fails', async () => {
  const event = returned(1);
  await expect(fines.assess({ ...event, correlationId: '' })).rejects.toThrow();
  expect((await db.query('SELECT 1 FROM fine.processed_returns WHERE event_id=$1', [event.eventId])).rowCount).toBe(0);
  expect((await db.query('SELECT 1 FROM fine.ledger WHERE loan_id=$1', [event.aggregateId])).rowCount).toBe(0);
  expect(await fines.assess(event)).toBeDefined();
});

it('assesses a delayed one-second-late return once and delivers a single fine notification after replay', async () => {
  const late = returned(1);
  const onTime = returned(0);
  const source = await openRabbit('returns-' + randomUUID(), 'fine');
  exchanges.push(source);
  const target = await openRabbit('assessments-' + randomUUID());
  exchanges.push(target);

  // No consumer while the member returns a copy. Replay the message before starting Fine.
  await publishLoan(source, late);
  await publishLoan(source, late);
  await publishLoan(source, { ...late, eventId: randomUUID() });
  await publishLoan(source, onTime);
  expect((await fines.list(member)).items).not.toContainEqual(expect.objectContaining({ loanId: late.aggregateId }));
  const reader = await openRabbit(source.exchange, 'fine');
  listeners.push(reader);
  await consumeReturns(reader, db);
  await until(async () => Boolean((await db.query(
    'SELECT 1 FROM fine.processed_returns WHERE event_id=$1', [onTime.eventId],
  )).rowCount));
  const debits = await db.query('SELECT id, amount_paise FROM fine.ledger WHERE loan_id=ANY($1)',
    [[late.aggregateId, onTime.aggregateId]]);
  expect(debits.rows).toEqual([{ id: expect.any(String), amount_paise: 500 }]);
  const id = debits.rows[0].id;
  const sent = await relayPending(db, 'fine', async event => {
    expect(event.data.fineId).toBe(id);
    await publishEvent(target, event);
    await publishEvent(target, event);
  }, id);
  expect(sent).toBe(true);
  expect(await relayPending(db, 'fine', async () => {}, id)).toBe(false);
  const receiver = await openRabbit(target.exchange);
  listeners.push(receiver);
  // An empty queue can still have an in-flight duplicate. Wait for both actual acknowledgements.
  const acknowledgements = jest.spyOn(receiver.channel, 'ack');
  await consume(receiver, inbox);
  await until(async () => acknowledgements.mock.calls.length === 2);
  acknowledgements.mockRestore();
  await receiver.close();
  expect((await target.channel.checkQueue(target.queue)).messageCount).toBe(0);
  const items = await inbox.query(
    'SELECT kind,loan_id,amount_paise,correlation_id FROM notification.inbox WHERE fine_id=$1', [id]);
  expect(items.rows).toEqual([{ kind: 'FineAssessed.v1', loan_id: late.aggregateId,
    amount_paise: 500, correlation_id: late.correlationId }]);
}, 30000);
