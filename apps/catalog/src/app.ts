import type { Pool, PoolClient } from 'pg';
import { localUrl } from '@library/contracts';
import { finish, httpApp } from '@library/runtime';
import { registerBookRoutes } from './books/book.controller';
import { BookRepository } from './books/book.repository';

export function createApp(db: Pool | PoolClient, authUrl = localUrl('auth')) {
  const books = new BookRepository(db);
  const app = httpApp('catalog', () => books.ready(), { outbox: db });
  registerBookRoutes(app, books, authUrl);
  return finish(app, 'catalog');
}
