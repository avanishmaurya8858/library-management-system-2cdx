import { timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { eligibilityRequest, localUrl } from '@library/contracts';
import { fail, finish, httpApp, protect, setting } from '@library/runtime';
import { canBorrow } from './policy';
import { FineRepository } from './repository';

export function createFine(pool: Pool, authUrl = localUrl('auth'), secret = setting('FINE_SERVICE_TOKEN')) {
  const fines = new FineRepository(pool);
  const app = httpApp('fine', () => fines.ready(), { outbox: pool });
  const expected = Buffer.from(secret);

  app.get('/v1/fines', protect(authUrl), async (_req, res) => {
    res.json(await fines.list(res.locals.actor.sub));
  });

  app.post('/internal/eligibility', async (req, res) => {
    const token = Buffer.from(req.get('x-service-token') ?? '');
    if (!token.length || token.length !== expected.length || !timingSafeEqual(token, expected)) {
      return fail(res, 401, 'UNAUTHORIZED', 'Service credential required');
    }
    const input = eligibilityRequest.safeParse(req.body);
    if (!input.success) return fail(res, 400, 'INVALID_MEMBER', 'Expected member ID');
    if (!canBorrow(await fines.balance(input.data.memberId))) {
      return fail(res, 403, 'FINE_LIMIT_REACHED', 'Recorded unpaid fines reached the borrowing limit');
    }
    res.json({ eligible: true });
  });
  return finish(app, 'fine');
}
