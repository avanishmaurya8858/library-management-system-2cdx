import { createHash, randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { identity, type Identity } from '@library/contracts';

const issuer = 'library-auth';
const audience = 'library-api';
export const accessSeconds = 300;
const claims = identity.extend({
  sid: z.uuid(), jti: z.uuid(), exp: z.int(), iat: z.int(),
});
export type Session = Identity & { sid: string };

export function accessTokens(secret: string) {
  if (Buffer.byteLength(secret) < 32) throw new Error('JWT_SECRET must have at least 32 bytes');
  return {
    issue(session: Session) {
      const { sub, role, sid } = session;
      return jwt.sign({ sub, role, sid }, secret, {
        jwtid: randomUUID(), algorithm: 'HS256', issuer, audience, expiresIn: accessSeconds,
      });
    },
    verify(header?: string) {
      const match = /^Bearer ([^\s]+)$/i.exec(header ?? '');
      if (!match?.[1]) return;
      try {
        const decoded = jwt.verify(match[1], secret, {
          algorithms: ['HS256'], issuer, audience, maxAge: accessSeconds,
        });
        return claims.parse(decoded);
      } catch {
        return undefined;
      }
    },
  };
}

export const newRefresh = () => randomBytes(32).toString('base64url');
export const digest = (token: string) => createHash('sha256').update(token).digest();
