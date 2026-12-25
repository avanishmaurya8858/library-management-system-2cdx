import type { Express } from 'express';
import { fail, protect } from '@library/runtime';
import { book, bookId, pagination } from './book';
import type { BookRepository } from './book.repository';

export function registerBookRoutes(app: Express, books: BookRepository, authUrl: string) {
  const librarian = protect(authUrl, 'librarian');
  app.post('/v1/books', librarian, async (req, res) => {
    const input = book.safeParse(req.body);
    if (!input.success) return fail(res, 400, 'INVALID_BOOK', 'Expected id, title, author and summary');
    const created = await books.create(input.data);
    if (!created) return fail(res, 409, 'BOOK_EXISTS', 'Book ID already exists');
    res.status(201).json(created);
  });

  app.put('/v1/books/:id', librarian, async (req, res) => {
    const input = book.omit({ id: true }).safeParse(req.body);
    const id = bookId.safeParse(req.params.id);
    if (!input.success || !id.success) return fail(res, 400, 'INVALID_BOOK', 'Invalid book details');
    const updated = await books.update({ id: id.data, ...input.data });
    if (!updated) return fail(res, 404, 'BOOK_NOT_FOUND', 'Book not found');
    res.json(updated);
  });

  app.get('/v1/books/:id', async (req, res) => {
    const id = bookId.safeParse(req.params.id);
    if (!id.success) return fail(res, 400, 'INVALID_BOOK_ID', 'Invalid book ID');

    const book = await books.findById(id.data);
    if (!book) return fail(res, 404, 'BOOK_NOT_FOUND', 'Book not found');
    res.json(book);
  });

  app.get('/v1/books', async (req, res) => {
    const page = pagination.safeParse(req.query);
    if (!page.success) {
      return fail(res, 400, 'INVALID_PAGINATION',
        'Use integer limit from 1 to 100 and nonnegative integer offset');
    }
    const { limit, offset } = page.data;
    res.json(await books.list(limit, offset));
  });
}
