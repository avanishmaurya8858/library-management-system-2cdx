import { databasePool, serve } from '@library/runtime';
import { createNotification } from './app';

const pool = databasePool('notification', 'library_dev');
serve('notification', createNotification(pool), () => pool.end());
