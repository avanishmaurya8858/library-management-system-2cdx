import type { Pool } from 'pg';
import { log } from '@library/runtime';
import type { LoanEvent } from '@library/contracts';

export const backoff = (attempts: number) => Math.min(30000, 250 * 2 ** attempts);

export async function relayOne(pool: Pool, publish: (event: LoanEvent) => Promise<void>, loanId?: string) {
  const client = await pool.connect();
  let locked = false;
  let broken = false;
  const disconnect = () => { broken = true; };
  client.on('error', disconnect);
  try {
    // One local publisher at a time. No SQL transaction spans the broker call.
    locked = (await client.query('SELECT pg_try_advisory_lock(3003,4) AS acquired')).rows[0].acquired;
    if (!locked) return false;
    const result = await client.query<{ event: LoanEvent; attempts: number }>(
      `SELECT event,attempts FROM borrowing.outbox o
       WHERE ($1::uuid IS NULL OR loan_id=$1) AND sent_at IS NULL AND next_attempt <= now()
         AND NOT EXISTS (SELECT 1 FROM borrowing.outbox prev
                         WHERE prev.loan_id=o.loan_id AND prev.version<o.version AND prev.sent_at IS NULL)
       ORDER BY next_attempt,event_id LIMIT 1`, [loanId],
    );
    const row = result.rows[0];
    if (!row) return false;
    const { eventId, correlationId } = row.event;
    try {
      await publish(row.event);
    } catch {
      await client.query(
        `UPDATE borrowing.outbox SET attempts=attempts+1,
          next_attempt=now()+$2 * interval '1 millisecond' WHERE event_id=$1`,
        [eventId, backoff(row.attempts)],
      );
      log('borrowing', 'outbox.retry', { eventId, correlationId });
      return false;
    }
    await client.query('UPDATE borrowing.outbox SET sent_at=now() WHERE event_id=$1', [eventId]);
    log('borrowing', 'outbox.sent', { eventId, correlationId });
    return true;
  } catch (error) {
    // Acquisition may have succeeded on the server even if the response timed out.
    broken = true;
    throw error;
  } finally {
    try {
      if (locked) await client.query('SELECT pg_advisory_unlock(3003,4)');
    } catch {
      broken = true;
    }
    client.off('error', disconnect);
    client.release(broken);
  }
}
