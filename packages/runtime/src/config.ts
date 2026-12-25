import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { z } from 'zod';

export function setting(name: string, fallback?: string) {
  // Keep administrative credentials out of the service process environment.
  const file = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
  const value = process.env[name] ?? file[name] ?? fallback;
  if (!value) throw new Error('Missing setting ' + name);
  return value;
}

export function localPort(key: string, fallback: number) {
  return z.coerce.number().int().min(1).max(65535).parse(setting(key, String(fallback)));
}
