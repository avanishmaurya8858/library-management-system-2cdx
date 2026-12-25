import * as argon2 from 'argon2';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import { z } from 'zod';
import type { Response } from 'express';
import { fail, finish, httpApp, unauthorized, unavailable } from '@library/runtime';
import { credentials, hashPassword } from './credentials';
import { AuthRepository } from './repository';
import { accessTokens, digest, newRefresh } from './tokens';

const refreshBody = z.strictObject({ refreshToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

export function createAuth(pool: Pool, redis: Redis, secret: string) {
  const accounts = new AuthRepository(pool);
  const tokens = accessTokens(secret);
  const app = httpApp('auth', () => Promise.all([accounts.ready(), redis.ping()]));

  async function checkRedis(res: Response, check: () => Promise<unknown>) {
    try {
      return await check();
    } catch {
      unavailable(res);
      return undefined;
    }
  }

  app.post('/v1/auth/register', async (req, res) => {
    const input = credentials.safeParse(req.body);
    if (!input.success) return fail(res, 400, 'INVALID_ACCOUNT', 'Expected only email and a 12–128 character password');
    const { email, password } = input.data;
    const id = await accounts.register(email, await hashPassword(password));
    if (!id) return fail(res, 409, 'EMAIL_EXISTS', 'Email already registered');
    res.status(201).json({ id, role: 'member' });
  });

  app.post('/v1/auth/login', async (req, res) => {
    const input = credentials.safeParse(req.body);
    if (!input.success) return unauthorized(res);
    if (!await checkRedis(res, () => redis.ping())) return;
    const { email, password } = input.data;
    const account = await accounts.find(email);
    if (!account) {
      await hashPassword(password);
      return unauthorized(res);
    }
    if (!await argon2.verify(account.hash, password)) return unauthorized(res);
    const refreshToken = newRefresh();
    const session = await accounts.login(account, digest(refreshToken));
    res.json({ accessToken: tokens.issue(session), refreshToken });
  });

  app.post('/v1/auth/refresh', async (req, res) => {
    const input = refreshBody.safeParse(req.body);
    if (!input.success) return unauthorized(res);
    if (!await checkRedis(res, () => redis.ping())) return;
    const refreshToken = newRefresh();
    const session = await accounts.rotate(digest(input.data.refreshToken), digest(refreshToken));
    if (!session) return unauthorized(res);
    res.json({ accessToken: tokens.issue(session), refreshToken });
  });

  app.post('/v1/auth/logout', async (req, res) => {
    const session = tokens.verify(req.get('authorization'));
    if (!session) return unauthorized(res);
    // Revoke durably even if Redis is unavailable. Retrying can finish the denylist write.
    await accounts.revoke(session);
    if (session.exp * 1000 > Date.now()) {
      const saved = await checkRedis(res, () => redis.set(session.jti, '1', 'EXAT', session.exp));
      if (!saved) return;
    }
    res.sendStatus(204);
  });

  app.get('/internal/session', async (req, res) => {
    const session = tokens.verify(req.get('authorization'));
    if (!session) return unauthorized(res);
    const denied = await checkRedis(res, () => redis.exists(session.jti));
    if (denied === undefined) return;
    if (denied || !await accounts.active(session)) return unauthorized(res);
    res.json({ sub: session.sub, role: session.role });
  });

  return finish(app, 'auth');
}
