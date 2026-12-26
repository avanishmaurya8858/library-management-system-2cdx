import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { fineEvent, type LoanReturned } from '@library/contracts';
import { transaction } from '@library/runtime';
import { lateFeePaise } from './policy';

export class FineRepository {
  constructor(private readonly pool: Pool) {}

  ready() {
    return this.pool.query('SELECT id FROM fine.ledger LIMIT 0');
  }

  async balance(member: string) {
    const rows = await this.pool.query(
      'SELECT coalesce(sum(amount_paise),0) AS balance FROM fine.ledger WHERE member_id=$1', [member],
    );
    return Number(rows.rows[0].balance);
  }

  async list(member: string) {
    const { rows } = await this.pool.query<{ amountPaise: number }>(
      `SELECT id, loan_id AS "loanId", amount_paise AS "amountPaise", assessed_at AS "assessedAt"
       FROM fine.ledger WHERE member_id=$1 ORDER BY assessed_at DESC, id`, [member],
    );
    return { items: rows, balancePaise: rows.reduce((sum, item) => sum + item.amountPaise, 0) };
  }

  async assess(event: LoanReturned) {
    const { loanId, memberId, copyId, dueAt, returnedAt } = event.data;
    const amountPaise = lateFeePaise(dueAt, returnedAt);
    return transaction(this.pool, async client => {
      const inserted = await client.query(
        'INSERT INTO fine.processed_returns(event_id,loan_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [event.eventId, loanId],
      );
      if (!inserted.rowCount || !amountPaise) return;
      const debit = await client.query<{ id: string; assessed_at: Date }>(
        `INSERT INTO fine.ledger(member_id,loan_id,amount_paise) VALUES ($1,$2,$3)
         RETURNING id, assessed_at`, [memberId, loanId, amountPaise],
      );
      const { id, assessed_at } = debit.rows[0]!;
      const assessment = fineEvent.parse({
        eventId: randomUUID(), aggregateId: id, type: 'FineAssessed.v1', version: 1,
        occurredAt: assessed_at.toISOString(), correlationId: event.correlationId,
        data: { fineId: id, loanId, memberId, copyId, amountPaise },
      });
      await client.query('INSERT INTO fine.outbox(event_id,fine_id,event) VALUES ($1,$2,$3)',
        [assessment.eventId, id, assessment]);
      return assessment;
    });
  }
}
