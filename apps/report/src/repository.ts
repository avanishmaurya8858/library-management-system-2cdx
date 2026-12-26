import type { Pool } from 'pg';
import type { FineEvent, LoanEvent } from '@library/contracts';

export class ReportRepository {
  constructor(private readonly pool: Pool) {}

  async ready() {
    await this.pool.query('SELECT day,loans,returns,assessed_paise FROM report.daily LIMIT 0');
    await this.pool.query('SELECT event_id,day,kind,amount_paise FROM report.events LIMIT 0');
  }

  async record(event: LoanEvent | FineEvent) {
    // The PK elects one writer per event. Concurrent distinct events add to the
    // current row under its PostgreSQL lock, independent of delivery order.
    const result = await this.pool.query(
      `WITH accepted AS (
         INSERT INTO report.events(event_id,day,kind,amount_paise)
         VALUES ($1, ($2::timestamptz AT TIME ZONE 'UTC')::date, $3, $4)
         ON CONFLICT (event_id) DO NOTHING RETURNING day, kind, amount_paise
       )
       INSERT INTO report.daily(day,loans,returns,assessed_paise)
       SELECT day, (kind='LoanOpened.v1')::int, (kind='LoanReturned.v1')::int, amount_paise
       FROM accepted
       ON CONFLICT (day) DO UPDATE SET
         loans=report.daily.loans + excluded.loans,
         returns=report.daily.returns + excluded.returns,
         assessed_paise=report.daily.assessed_paise + excluded.assessed_paise`,
      [event.eventId, event.occurredAt, event.type,
        event.type === 'FineAssessed.v1' ? event.data.amountPaise : 0],
    );
    return result.rowCount === 1;
  }

  async daily(from: string, to: string) {
    const result = await this.pool.query<{
      date: string; loans: string; returns: string; assessedPaise: string;
    }>(
      `SELECT to_char(days.day,'YYYY-MM-DD') AS date,
              coalesce(loans,0) AS loans, coalesce(returns,0) AS returns,
              coalesce(assessed_paise,0) AS "assessedPaise"
       FROM (SELECT $1::date + i AS day FROM generate_series(0,$2::date - $1::date) AS i) days
       LEFT JOIN report.daily USING(day)
       ORDER BY days.day`, [from, to],
    );
    return result.rows.map(row => ({
      date: row.date, loans: integer(row.loans), returns: integer(row.returns),
      assessedPaise: integer(row.assessedPaise),
    }));
  }
}

function integer(value: string) {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error('Report total exceeds JSON integer precision');
  return n;
}
