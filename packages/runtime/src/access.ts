import type { RequestHandler, Response } from 'express';
import { identity, type Identity } from '@library/contracts';
import { fail } from './http';

export function unauthorized(res: Response) {
  fail(res, 401, 'UNAUTHORIZED', 'Invalid or expired credentials');
}

export function unavailable(res: Response) {
  fail(res, 503, 'SERVICE_UNAVAILABLE', 'Required service unavailable');
}

// Verify the forwarded bearer with the session owner. Ignore all identity headers.
export function protect(authUrl: string, role?: Identity['role']): RequestHandler {
  return async (req, res, next) => {
    const authorization = req.get('authorization');
    if (!authorization) return unauthorized(res);
    try {
      const result = await fetch(authUrl + '/internal/session', {
        headers: { authorization, 'x-request-id': String(res.getHeader('X-Request-Id')) },
        signal: AbortSignal.timeout(2500), redirect: 'error',
      });
      const data = await result.json();
      if (result.status === 401) return unauthorized(res);
      if (!result.ok) return unavailable(res);
      const actor = identity.parse(data);
      if (role && actor.role !== role) return fail(res, 403, 'FORBIDDEN', 'Librarian role required');
      res.locals.actor = actor;
    } catch {
      return unavailable(res);
    }
    next();
  };
}
