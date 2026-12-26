import { readFile } from 'node:fs/promises';
import { fineExchange, loanExchange, inboxEvent } from '@library/contracts';
import { openRabbit, publishEvent, databasePool, log } from '@library/runtime';

async function replay() {
  const [, , id, correction] = process.argv;
  if (!id || !/^\d+$/.test(id)) throw new Error('Expected dead-letter ID');
  const pool = databasePool('notification', 'library_dev');
  try {
    const result = await pool.query('SELECT payload FROM notification.dead_letters WHERE id=$1', [id]);
    if (!result.rowCount) throw new Error('Unknown dead letter');
    const raw = correction ? await readFile(correction, 'utf8') : result.rows[0].payload.toString();
    const event = inboxEvent.parse(JSON.parse(raw));
    const broker = await openRabbit(event.type === 'FineAssessed.v1' ? fineExchange : loanExchange);
    try {
      await publishEvent(broker, event);
    } finally {
      await broker.close();
    }
    await pool.query('UPDATE notification.dead_letters SET replayed_at=now() WHERE id=$1', [id]);
    log('notification', 'replay.sent', { id, eventId: event.eventId });
  } finally {
    await pool.end();
  }
}

void replay().catch(() => {
  log('notification', 'replay.failed');
  process.exitCode = 1;
});
