import { z } from 'zod';
import type { Pool } from 'pg';
import { localUrl } from '@library/contracts';
import { fail, finish, httpApp, protect } from '@library/runtime';
import { ReportRepository } from './repository';

const day = z.iso.date().refine(value => !value.startsWith('0000'));
export const reportRange = z.strictObject({ from: day.optional(), to: day.optional() })
  .transform(({ from, to }) => {
    const first = from ?? to ?? new Date().toISOString().slice(0, 10);
    return { from: first, to: to ?? first };
  })
  .refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) <= 30 * 86400000);

export function createReport(pool: Pool, authUrl = localUrl('auth')) {
  const repository = new ReportRepository(pool);
  const app = httpApp('report', () => repository.ready());
  app.get('/v1/reports/daily', protect(authUrl, 'librarian'), async (req, res) => {
    const range = reportRange.safeParse(req.query);
    if (!range.success) return fail(res, 400, 'INVALID_RANGE', 'Use from and to as UTC dates, up to 31 days inclusive');
    const { from, to } = range.data;
    res.json({ items: await repository.daily(from, to) });
  });
  return finish(app, 'report');
}
