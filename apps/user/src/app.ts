import type { Pool } from 'pg';
import { z } from 'zod';
import { localUrl } from '@library/contracts';
import { fail, finish, httpApp, protect } from '@library/runtime';
import { ProfileRepository } from './repository';

const profile = z.strictObject({ displayName: z.string().trim().min(1).max(100) });

export function createUser(pool: Pool, authUrl = localUrl('auth')) {
  const profiles = new ProfileRepository(pool);
  const app = httpApp('user', () => profiles.ready());
  const authenticated = protect(authUrl);

  app.get('/v1/me', authenticated, async (_req, res) => {
    const found = await profiles.find(res.locals.actor.sub);
    if (!found) return fail(res, 404, 'PROFILE_NOT_FOUND', 'Create your profile with PUT first');
    res.json(found);
  });
  app.put('/v1/me', authenticated, async (req, res) => {
    const input = profile.safeParse(req.body);
    if (!input.success) return fail(res, 400, 'INVALID_PROFILE', 'Expected only displayName');
    res.json(await profiles.save(res.locals.actor.sub, input.data.displayName));
  });
  return finish(app, 'user');
}
