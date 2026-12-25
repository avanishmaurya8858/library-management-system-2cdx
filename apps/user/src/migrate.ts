import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { command, migrateSchema } from '@library/runtime';

export const migrate = (client: PoolClient) =>
  migrateSchema(client, 'profile', join(__dirname, '../migrations'));

if (require.main === module) void command('profile', 'migrate', migrate);
