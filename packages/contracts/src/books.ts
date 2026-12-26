import { z } from 'zod';

export const bookId = z.string().regex(/^b[0-9]{1,32}$/);
const text = z.string().trim().min(1);
export const book = z.strictObject({ id: bookId, title: text, author: text, summary: text });
export type Book = z.infer<typeof book>;
export const bookPage = z.strictObject({ items: book.array(), total: z.int().nonnegative() });
export const sourceBook = book.extend({ revision: z.int().positive() });
export type SourceBook = z.infer<typeof sourceBook>;
