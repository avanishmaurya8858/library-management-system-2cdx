import { containerNetwork, networkHost } from '@library/contracts';
import Redis from 'ioredis';
import { localPort, log } from '@library/runtime';

export function connectRedis(test = false) {
  const redis = new Redis({
    host: networkHost('redis'), port: localPort('REDIS_PORT', containerNetwork() ? 6379 : 6380),
    db: test ? 1 : 0,
    keyPrefix: 'library:denied:',
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    connectTimeout: 1000,
    commandTimeout: 1000,
    retryStrategy: n => Math.min(250 * n, 5000),
  });
  redis.on('error', () => log('auth', 'redis.unavailable'));
  return redis;
}
