import { randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { accessSeconds, accessTokens, digest, newRefresh, type Session } from '../../src/tokens';

const secret = randomBytes(32).toString('hex');
const tokens = accessTokens(secret);
const session: Session = { sub: randomUUID(), role: 'member', sid: randomUUID() };

it('issues a new short-lived token ID for each access token', () => {
  const first = tokens.verify('Bearer ' + tokens.issue(session))!;
  const second = tokens.verify('Bearer ' + tokens.issue(session))!;
  expect(first).toMatchObject(session);
  expect(first.exp - first.iat).toBe(accessSeconds);
  expect(first.jti).not.toBe(second.jti);
});

it.each<[string, jwt.SignOptions]>([
  ['wrong audience', { audience: 'other' }],
  ['wrong issuer', { issuer: 'other' }],
  ['disallowed algorithm', { algorithm: 'HS384' }],
  ['expired token', { expiresIn: -1 }],
  ['missing expiry', { expiresIn: undefined }],
])('rejects %s', (_reason, overrides) => {
  const options: jwt.SignOptions = {
    jwtid: randomUUID(), algorithm: 'HS256', issuer: 'library-auth', audience: 'library-api',
    expiresIn: 120, ...overrides,
  };
  if (!options.expiresIn) delete options.expiresIn;
  const token = jwt.sign(session, secret, options);
  expect(tokens.verify('Bearer ' + token)).toBeUndefined();
});

it('rejects a different signing key and malformed credentials', () => {
  const foreign = accessTokens(randomBytes(32).toString('hex')).issue(session);
  expect(tokens.verify('Bearer ' + foreign)).toBeUndefined();
  expect(tokens.verify('Basic invalid')).toBeUndefined();
  expect(tokens.verify()).toBeUndefined();
});

it('generates independent opaque refresh values with stable 32-byte digests', () => {
  const token = newRefresh();
  expect(digest(token).length).toBe(32);
  expect(digest(token).equals(digest(token))).toBe(true);
  expect(digest(token).equals(digest(newRefresh()))).toBe(false);
});
