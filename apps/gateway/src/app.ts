import type { RequestHandler } from 'express';
import { bookId, localUrl } from '@library/contracts';
import { fail, finish, httpApp, protect, unavailable } from '@library/runtime';

export const localServices = {
  auth: localUrl('auth'), user: localUrl('user'), catalog: localUrl('catalog'),
};

export function createGateway(urls = localServices) {
  const app = httpApp('gateway', async () => {
    await Promise.all(Object.values(urls).map(async url => {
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
      if (req.method === 'GET' && path === '/v1/books') target += new URL(req.originalUrl, base).search;
      try {
        const upstream = await fetch(target, {
          method: req.method, headers,
          body: ['POST', 'PUT'].includes(req.method) ? JSON.stringify(req.body) : undefined,
          signal: AbortSignal.timeout(5000), redirect: 'error',
        });
        if (upstream.status === 204 || req.method === 'HEAD') return res.status(upstream.status).end();
        const data = await upstream.json();
        res.status(upstream.status).json(data);
      } catch {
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
  return finish(app, 'gateway');
}
