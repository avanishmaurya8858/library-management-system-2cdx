import { databasePool, serve } from '@library/runtime';
import { createUser } from './app';

const pool = databasePool('profile', 'library_dev');
serve('user', createUser(pool), () => pool.end());
