// Local demonstration. Creates a profile only when the seeded librarian lacks one.
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
const env = { ...parseEnv(readFileSync('.env', 'utf8')), ...process.env };

async function call(method, path, expected, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const response = await fetch('http://127.0.0.1:3000/v1/' + path, {
    method, headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  console.log(method, path, response.status);
  if (!expected.includes(response.status)) throw new Error('Unexpected HTTP status');
  const data = response.status === 204 ? {} : await response.json();
  return { data, status: response.status };
}

async function login() {
  const response = await call('POST', 'auth/login', [200], undefined, {
    email: env.LIBRARIAN_EMAIL, password: env.LIBRARIAN_PASSWORD,
  });
  return response.data;
}

try {
  await call('GET', 'books/b01', [200]);
  await call('GET', 'me', [401]);
  const session = await login();
  const profile = await call('GET', 'me', [200, 404], session.accessToken);
  if (profile.status === 404) {
    await call('PUT', 'me', [200], session.accessToken, { displayName: 'Demo librarian' });
    await call('GET', 'me', [200], session.accessToken);
  }
  const refresh = { refreshToken: session.refreshToken };
  const rotated = await call('POST', 'auth/refresh', [200], undefined, refresh);
  await call('POST', 'auth/refresh', [401], undefined, refresh);
  await call('GET', 'me', [401], rotated.data.accessToken);
  const other = await login();
  await call('POST', 'auth/logout', [204], other.accessToken);
  await call('GET', 'me', [401], other.accessToken);
  console.log('PASS  Catalog read, private profile, refresh replay and logout');
} catch {
  console.error('Identity check failed. Check service health and local librarian setup.');
  process.exitCode = 1;
}
