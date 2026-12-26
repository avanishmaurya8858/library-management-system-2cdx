import { z } from 'zod';

export { book, bookId, type Book } from '@library/contracts';

const integer = z.string().regex(/^[0-9]+$/).transform(Number).pipe(z.int());
export const pagination = z.object({
  limit: integer.pipe(z.number().min(1).max(100)).default(20),
  offset: integer.default(0),
});
