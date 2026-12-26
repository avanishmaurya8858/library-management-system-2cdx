import type { Pool } from 'pg';
import { log } from './http';
import type { LoanEvent, FineEvent, BookEvent } from '@library/contracts';

export const backoff = (attempts: number) => Math.min(30000, 250 * 2 ** attempts);

type Events = { borrowing: LoanEvent; fine: FineEvent; catalog: BookEvent };

export async function relayPending<Owner extends keyof Events>(
  pool: Pool, owner: Owner, publish: (event: Events[Owner]) => Promise<void>, aggregateId?: string,
) {
  const client = await pool.connect();
  const lock = { borrowing: 3003, fine: 3005, catalog: 3004 }[owner];
  let locked = false;
  let broken = false;
  const disconnect = () => { broken = true; };
  client.on('error', disconnect);
  try {
    // One local publisher at a time. No SQL transaction spans the broker call.
    locked = (await client.query('SELECT pg_try_advisory_lock($1,4) AS acquired', [lock])).rows[0].acquired;
    if (!locked) return false;
    // Identifiers come only from these service constants. Fine has one event per assessment.
    const column = { borrowing: 'loan_id', fine: 'fine_id', catalog: 'book_id' }[owner];
    const idType = owner === 'catalog' ? 'text' : 'uuid';
    const ordered = owner === 'fine' ? '' : `AND NOT EXISTS (
        SELECT 1 FROM ${owner}.outbox prev
        WHERE prev.${column}=o.${column} AND prev.version<o.version AND prev.sent_at IS NULL)`;
    const result = await client.query<{ event: Events[Owner]; attempts: number }>(
      `SELECT event,attempts FROM ${owner}.outbox o
       WHERE sent_at IS NULL AND next_attempt <= now() AND ($1::${idType} IS NULL OR ${column}=$1)
       ${ordered}
       ORDER BY next_attempt,event_id LIMIT 1`, [aggregateId],
    );
    const row = result.rows[0];
    if (!row) return false;
    const { eventId, correlationId } = row.event;
    try {
      await publish(row.event);
    } catch {
      await client.query(
        `UPDATE ${owner}.outbox SET attempts=attempts+1,
          next_attempt=now()+$2 * interval '1 millisecond' WHERE event_id=$1`,
        [eventId, backoff(row.attempts)],
      );
      log(owner, 'outbox.retry', { eventId, correlationId });
      return false;
    }
    await client.query(`UPDATE ${owner}.outbox SET sent_at=now() WHERE event_id=$1`, [eventId]);
    log(owner, 'outbox.sent', { eventId, correlationId });
    return true;
  } catch (error) {
    // Acquisition may have succeeded on the server even if the response timed out.
    broken = true;
    throw error;
  } finally {
    try {
      if (locked) await client.query('SELECT pg_advisory_unlock($1,4)', [lock]);
    } catch {
      broken = true;
    }
    client.off('error', disconnect);
    client.release(broken);
  }
}
