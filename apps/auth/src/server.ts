import { databasePool, serve, setting } from '@library/runtime';
import { createAuth } from './app';
import { connectRedis } from './redis';

const secret = setting('JWT_SECRET');
const pool = databasePool('auth', 'library_dev');
const redis = connectRedis();
serve('auth', createAuth(pool, redis, secret), async () => {
  redis.disconnect();
  await pool.end();
});
