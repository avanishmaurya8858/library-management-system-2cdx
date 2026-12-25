import { z } from 'zod';

import { bookId } from '@library/contracts';
export { bookId };
const text = z.string().trim().min(1);
export const book = z.strictObject({ id: bookId, title: text, author: text, summary: text });
export type Book = z.infer<typeof book>;

const integer = z.string().regex(/^[0-9]+$/).transform(Number).pipe(z.int());
export const pagination = z.object({
  limit: integer.pipe(z.number().min(1).max(100)).default(20),
  offset: integer.default(0),
});
