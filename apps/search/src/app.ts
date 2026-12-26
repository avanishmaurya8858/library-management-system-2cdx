import { z } from 'zod';
import { recommendationArgs, searchArgs, semanticArgs } from '@library/contracts';
import { fail, finish, httpApp } from '@library/runtime';
import { registerAsk, type Answers } from './ask/route';
import type { BookIndex } from './index-store';

const integer = z.string().regex(/^\d+$/).transform(Number).optional();
const parameters = z.strictObject({
  q: searchArgs.shape.query, author: searchArgs.shape.author, title: searchArgs.shape.title,
  limit: integer.pipe(searchArgs.shape.limit), offset: integer.pipe(searchArgs.shape.offset),
}).transform(({ q, ...rest }) => ({ ...rest, query: q }));

const semantic = z.strictObject({ q: semanticArgs.shape.query, limit: integer.pipe(semanticArgs.shape.limit) });
const related = z.strictObject({ bookId: recommendationArgs.shape.bookId, limit: integer.pipe(recommendationArgs.shape.limit) });

export function createSearch(index: BookIndex, bootstrapped = () => true, answers?: Answers) {
  const app = httpApp('search', async () => {
    if (!bootstrapped()) throw new Error('Initial indexing in progress');
    await index.ready();
  });
  function read<T>(path: string, args: z.ZodType<T>, run: (input: T) => Promise<unknown>) {
    app.get(path, async (req, res) => {
      const input = args.safeParse(req.query);
      if (!input.success) return fail(res, 400, 'INVALID_SEARCH', 'Invalid query, filter or pagination');
      if (!bootstrapped()) return fail(res, 503, 'SEARCH_UNAVAILABLE', 'Initial indexing in progress');
      try {
        const result = await run(input.data);
        if (!result) return fail(res, 404, 'BOOK_NOT_FOUND', 'Book not found');
        res.json(result);
      } catch {
        fail(res, 503, 'SEARCH_UNAVAILABLE', path === '/v1/search'
          ? 'Keyword search is temporarily unavailable' : 'Search is temporarily unavailable');
      }
    });
  }
  read('/v1/search', parameters, input => index.search(input));
  read('/v1/search/semantic', semantic, ({ q, limit }) => index.semantic(q, limit));
  read('/v1/recommendations', related, ({ bookId, limit }) => index.recommendations(bookId, limit));
  if (answers) registerAsk(app, async (question, keywords, signal) => {
    if (!bootstrapped()) throw new Error('Initial indexing in progress');
    return index.candidates(question, keywords, signal);
  }, answers);
  return finish(app, 'search');
}
