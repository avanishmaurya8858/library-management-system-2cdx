import type { PoolClient } from 'pg';
import { command, log } from '@library/runtime';

// Run inside a fresh transaction. Both projections observe the same snapshot
// even when the consumers commit new events during the rebuild.
export async function rebuild(client: PoolClient) {
  await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await client.query('CREATE TEMP TABLE replay (LIKE report.daily INCLUDING ALL) ON COMMIT DROP');
  await client.query(`
    INSERT INTO pg_temp.replay(day,loans,returns,assessed_paise)
    SELECT day, count(*) FILTER (WHERE kind='LoanOpened.v1'),
      count(*) FILTER (WHERE kind='LoanReturned.v1'), sum(amount_paise)
    FROM report.events GROUP BY day
  `);
  const { rows: [summary] } = await client.query<{ days: number; mismatches: number }>(`
    SELECT count(r.day)::int AS days,
      count(*) FILTER (WHERE (r.loans,r.returns,r.assessed_paise)
        IS DISTINCT FROM (d.loans,d.returns,d.assessed_paise))::int AS mismatches
    FROM pg_temp.replay r FULL JOIN report.daily d USING(day)
  `);
  return summary!;
}

if (require.main === module) void command('report', 'rebuild', async client => {
  const { days, mismatches } = await rebuild(client);
  log('report', 'rebuild.comparison', { days, mismatches });
  if (mismatches) throw new Error('Rebuilt totals differ from live totals');
});
