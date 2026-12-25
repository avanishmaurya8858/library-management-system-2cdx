import { z } from 'zod';
import { bookId } from '@library/contracts';

const copyId = z.string().regex(/^c[0-9]{1,32}$/);
export const copy = z.strictObject({ id: copyId, bookId });
export const checkout = z.strictObject({ copyId });
export const empty = z.strictObject({});
export const active = z.strictObject({ active: z.literal('true') });
export const key = z.string().regex(/^[\x21-\x2b\x2d-\x7e]{1,128}$/);

export function dueAt(start: Date) {
  return new Date(start.getTime() + 14 * 24 * 60 * 60 * 1000);
}
