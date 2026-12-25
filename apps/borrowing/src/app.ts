import type { Pool } from 'pg';
import { loanId, localUrl } from '@library/contracts';
import { fail, finish, httpApp, protect, unavailable } from '@library/runtime';
import * as input from './inputs';
import { LoanRepository } from './repository';

export function createBorrowing(pool: Pool, authUrl = localUrl('auth'), catalogUrl = localUrl('catalog')) {
  const loans = new LoanRepository(pool);
  const app = httpApp('borrowing', () => loans.ready());
  const member = protect(authUrl);

  app.post('/v1/copies', protect(authUrl, 'librarian'), async (req, res) => {
    const copy = input.copy.safeParse(req.body);
    if (!copy.success) return fail(res, 400, 'INVALID_COPY', 'Expected id and bookId');
    const { id, bookId } = copy.data;
    try {
      const book = await fetch(catalogUrl + '/v1/books/' + bookId, {
        headers: { 'x-request-id': String(res.getHeader('X-Request-Id')) },
        signal: AbortSignal.timeout(2000), redirect: 'error',
      });
      await book.body?.cancel();
      if (book.status === 404) return fail(res, 404, 'BOOK_NOT_FOUND', 'Unknown book');
      if (book.status !== 200) return unavailable(res);
    } catch {
      return unavailable(res);
    }
    if (!await loans.addCopy(id, bookId)) return fail(res, 409, 'COPY_EXISTS', 'Copy already exists');
    res.status(201).json(copy.data);
  });

  app.post('/v1/loans', member, async (req, res) => {
    const key = input.key.safeParse(req.get('idempotency-key'));
    const payload = input.checkout.safeParse(req.body);
    if (!key.success || !payload.success) return fail(res, 400, 'INVALID_CHECKOUT', 'Expected Idempotency-Key and copyId');
    const result = await loans.execute(res.locals.actor.sub, key.data, {
      operation: 'checkout', copyId: payload.data.copyId,
    }, String(res.getHeader('X-Request-Id')));
    res.status(result.status).json(result.body);
  });

  app.post('/v1/loans/:id/return', member, async (req, res) => {
    const key = input.key.safeParse(req.get('idempotency-key'));
    const id = loanId.safeParse(req.params.id);
    if (!key.success || !id.success || !input.empty.safeParse(req.body).success) {
      return fail(res, 400, 'INVALID_RETURN', 'Expected Idempotency-Key, loan ID and empty object');
    }
    const result = await loans.execute(res.locals.actor.sub, key.data, {
      operation: 'return', loanId: id.data,
    }, String(res.getHeader('X-Request-Id')));
    res.status(result.status).json(result.body);
  });

  app.get('/v1/loans', member, async (req, res) => {
    if (!input.active.safeParse(req.query).success) return fail(res, 400, 'INVALID_QUERY', 'Expected active=true');
    res.json({ items: await loans.active(res.locals.actor.sub) });
  });
  return finish(app, 'borrowing');
}
