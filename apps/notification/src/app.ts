import type { Pool } from 'pg';
import { localUrl } from '@library/contracts';
import { finish, httpApp, protect } from '@library/runtime';

export function createNotification(pool: Pool, authUrl = localUrl('auth')) {
  const app = httpApp('notification', () => pool.query('SELECT event_id FROM notification.inbox LIMIT 0'));
  app.get('/v1/notifications', protect(authUrl), async (_req, res) => {
    const items = await pool.query(
      `SELECT event_id AS "eventId", kind AS type, loan_id AS "loanId", copy_id AS "copyId",
              occurred_at AS "occurredAt", correlation_id AS "correlationId",
              fine_id AS "fineId", amount_paise AS "amountPaise"
       FROM notification.inbox WHERE recipient=$1 ORDER BY received_at DESC,event_id`,
      [res.locals.actor.sub],
    );
    res.json({ items: items.rows.map(({ fineId, amountPaise, ...item }) =>
      fineId ? { ...item, fineId, amountPaise } : item) });
  });
  return finish(app, 'notification');
}
