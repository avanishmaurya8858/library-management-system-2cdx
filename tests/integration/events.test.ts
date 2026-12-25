import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { openRabbit, publishLoan, type Rabbit, databasePool, transaction } from '@library/runtime';
import { migrate } from '../../apps/borrowing/src/migrate';
import { LoanRepository } from '../../apps/borrowing/src/repository';
import { relayOne } from '../../apps/borrowing/src/relay';
import { migrate as migrateInbox } from '../../apps/notification/src/migrate';
import { consume } from '../../apps/notification/src/consumer';

const db = databasePool('borrowing', 'library_test');
const inbox = databasePool('notification', 'library_test');
const loans = new LoanRepository(db);
const member = randomUUID();
const copyId = 'c' + randomInt(1e8, 1e9);
const request = { operation: 'checkout', copyId } as const;
const exchange = 'test-' + randomUUID();
let added = false;
let producer: Rabbit;
let consumer: Rabbit;

beforeAll(async () => {
  await transaction(db, migrate);
  await transaction(inbox, migrateInbox);
  added = await loans.addCopy(copyId, 'b02');
  expect(added).toBe(true);
});

afterAll(async () => {
  try {
    await consumer?.close();
    if (producer) {
      await producer.channel.deleteQueue(producer.queue);
      await producer.channel.deleteExchange(producer.exchange);
    }
  } finally {
    await producer?.close();
    await inbox.query('DELETE FROM notification.dead_letters WHERE source=$1', ['notification.' + exchange]);
    await inbox.query('DELETE FROM notification.inbox WHERE recipient=$1', [member]);
    await db.query('DELETE FROM borrowing.idempotency WHERE member_id=$1', [member]);
    await db.query('DELETE FROM borrowing.loans WHERE member_id=$1', [member]);
    if (added) await db.query('DELETE FROM borrowing.copies WHERE id=$1', [copyId]);
    await Promise.all([db.end(), inbox.end()]);
  }
}, 30000);

it('rolls back the loan and event if the final idempotency write fails', async () => {
  // Bypass HTTP validation to force a real PostgreSQL B-tree entry size error
  // on the final INSERT, after both the loan and outbox row were written.
  const oversized = randomBytes(3800).toString('base64');
  await expect(loans.execute(member, oversized, request, exchange)).rejects.toMatchObject({ code: '54000' });
  expect((await db.query('SELECT 1 FROM borrowing.loans WHERE member_id=$1', [member])).rowCount).toBe(0);
  expect((await db.query("SELECT 1 FROM borrowing.outbox WHERE event->>'correlationId'=$1", [exchange])).rowCount).toBe(0);
});

it('redelivers after acknowledgement, preserves order, quarantines poison and acknowledges deliveries', async () => {
  producer = await openRabbit(exchange);
  consumer = await openRabbit(exchange);
  const loan = await loans.execute(member, randomUUID(), request, exchange);
  const loanId = (loan.body as { id: string }).id;
  await loans.execute(member, randomUUID(), { operation: 'return', loanId }, exchange);
  const ids: string[] = [];
  const publish = async (event: import('@library/contracts').LoanEvent) => {
    expect(event.aggregateId).toBe(loanId);
    await publishLoan(producer, event);
    ids.push(event.eventId);
  };
  await relayOne(db, async event => {
    await publish(event);
    throw new Error('simulated crash after broker acknowledgement');
  }, loanId);
  const first = await db.query('SELECT sent_at,attempts FROM borrowing.outbox WHERE event_id=$1', [ids[0]]);
  expect(first.rows[0]).toEqual({ sent_at: null, attempts: 1 });
  await sleep(350);
  expect(await relayOne(db, publish, loanId)).toBe(true);
  expect(await relayOne(db, publish, loanId)).toBe(true);
  expect(ids[0]).toBe(ids[1]);
  expect(ids[2]).not.toBe(ids[1]);
  producer.channel.publish(exchange, loanId, Buffer.from('{broken'), { persistent: true });
  await producer.channel.waitForConfirms();
  expect((await producer.channel.checkQueue(producer.queue)).messageCount).toBe(4);
  await consume(consumer, inbox);
  for (let i = 0; i < 60; i++) {
    if ((await inbox.query('SELECT 1 FROM notification.dead_letters WHERE source=$1', [producer.queue])).rowCount) break;
    await sleep(200);
  }
  await consumer.close();
  expect((await producer.channel.checkQueue(producer.queue)).messageCount).toBe(0);
  const items = await inbox.query(
    'SELECT kind,correlation_id FROM notification.inbox WHERE recipient=$1 ORDER BY received_at', [member]);
  expect(items.rows).toEqual(['LoanOpened.v1', 'LoanReturned.v1'].map(kind => ({ kind, correlation_id: exchange })));
  const bad = await inbox.query('SELECT reason FROM notification.dead_letters WHERE source=$1', ['notification.' + exchange]);
  expect(bad.rows).toEqual([{ reason: 'INVALID_EVENT' }]);
}, 45000);

it('rejects a mandatory publish when the binding is missing', async () => {
  const isolated = await openRabbit('unbound-' + randomUUID());
  try {
    await isolated.channel.unbindQueue(isolated.queue, isolated.exchange, '#');
    const event = { aggregateId: randomUUID(), eventId: randomUUID(), correlationId: exchange,
      type: 'LoanOpened.v1' as const, version: 1 as const, occurredAt: new Date().toISOString(),
      data: { loanId: '', memberId: member, bookId: 'b02', copyId, dueAt: new Date().toISOString() } };
    event.data.loanId = event.aggregateId;
    await expect(publishLoan(isolated, event)).rejects.toThrow('no route');
  } finally {
    await isolated.channel.deleteQueue(isolated.queue);
    await isolated.channel.deleteExchange(isolated.exchange);
    await isolated.close();
  }
});
