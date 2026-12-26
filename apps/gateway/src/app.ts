import { forwardAsk } from './ask';
import { registerGraphql } from './graphql';
import type { RequestHandler } from 'express';
import { bookId, loanId, localUrl } from '@library/contracts';
import { fail, finish, httpApp, protect, unavailable } from '@library/runtime';

export const localServices = {
  auth: localUrl('auth'), user: localUrl('user'), catalog: localUrl('catalog'),
  borrowing: localUrl('borrowing'), notification: localUrl('notification'), fine: localUrl('fine'),
};

export function createGateway(urls = localServices, searchUrl = localUrl('search'), reportUrl = localUrl('report')) {
  const required = process.env.GATEWAY_SCOPE === 'checkout'
    ? [urls.auth, urls.catalog, urls.borrowing, urls.fine] : Object.values(urls);
  const app = httpApp('gateway', async () => {
    await Promise.all(required.map(async url => {
      const res = await fetch(url + '/health/ready', { signal: AbortSignal.timeout(2500), redirect: 'error' });
      await res.body?.cancel();
      if (!res.ok) throw new Error('Downstream unavailable');
    }));
  });

  // Only route to known destinations. Rebuild paths and headers instead of copying arbitrary input.
  function forward(base: string, path: string, bearer = false): RequestHandler {
    return async (req, res) => {
      const headers: Record<string, string> = {
        'content-type': 'application/json', 'x-request-id': String(res.getHeader('X-Request-Id')),
      };
      if (bearer && req.get('authorization')) headers.authorization = req.get('authorization')!;
      let target = base + path;
      if (path.endsWith('/:id')) {
        const id = bookId.safeParse(req.params.id);
        if (!id.success) return fail(res, 400, 'INVALID_BOOK_ID', 'Invalid book ID');
        target = target.replace(':id', id.data);
      }
      if (path === '/v1/loans/:id/return') {
        const id = loanId.safeParse(req.params.id);
        if (!id.success) return fail(res, 400, 'INVALID_LOAN_ID', 'Invalid loan ID');
        target = target.replace(':id', id.data);
      }
      const key = req.get('idempotency-key');
      if (key && path.startsWith('/v1/loans') && req.method === 'POST') headers['idempotency-key'] = key;
      if (req.method === 'GET' && ['/v1/books', '/v1/loans', '/v1/search', '/v1/reports/daily'].includes(path)) target += new URL(req.originalUrl, base).search;
      try {
        const upstream = await fetch(target, {
          method: req.method, headers,
          body: ['POST', 'PUT'].includes(req.method) ? JSON.stringify(req.body) : undefined,
          signal: AbortSignal.timeout(5000), redirect: 'error',
        });
        if (upstream.status === 204 || req.method === 'HEAD') return res.status(upstream.status).end();
        const retry = upstream.headers.get('retry-after');
        if (upstream.status === 503 && retry && /^\d+$/.test(retry)) res.set('Retry-After', retry);
        const data = await upstream.json();
        res.status(upstream.status).json(data);
      } catch {
        if (path === '/v1/search') return fail(res, 503, 'SEARCH_UNAVAILABLE', 'Keyword search is temporarily unavailable');
        unavailable(res);
      }
    };
  }

  for (const action of ['register', 'login', 'refresh', 'logout']) {
    const path = '/v1/auth/' + action;
    app.post(path, forward(urls.auth, path, action === 'logout'));
  }
  const member = protect(urls.auth);
  const librarian = protect(urls.auth, 'librarian');
  app.get('/v1/me', member, forward(urls.user, '/v1/me', true));
  app.put('/v1/me', member, forward(urls.user, '/v1/me', true));
  app.get('/v1/books', forward(urls.catalog, '/v1/books'));
  app.get('/v1/books/:id', forward(urls.catalog, '/v1/books/:id'));
  app.post('/v1/books', librarian, forward(urls.catalog, '/v1/books', true));
  app.put('/v1/books/:id', librarian, forward(urls.catalog, '/v1/books/:id', true));
  app.post('/v1/copies', librarian, forward(urls.borrowing, '/v1/copies', true));
  app.post('/v1/loans', member, forward(urls.borrowing, '/v1/loans', true));
  app.post('/v1/loans/:id/return', member, forward(urls.borrowing, '/v1/loans/:id/return', true));
  app.get('/v1/loans', member, forward(urls.borrowing, '/v1/loans', true));
  app.get('/v1/notifications', member, forward(urls.notification, '/v1/notifications', true));
  app.get('/v1/fines', member, forward(urls.fine, '/v1/fines', true));
  app.get('/v1/reports/daily', librarian, forward(reportUrl, '/v1/reports/daily', true));
  // Search is optional. Its outage must not take Catalog routes out of service.
  app.post('/v1/ask', member, forwardAsk(searchUrl));
  app.get('/v1/search', forward(searchUrl, '/v1/search'));
  registerGraphql(app, urls.catalog, searchUrl);
  return finish(app, 'gateway');
}
