import { z } from 'zod';
import { bookId, book, sourceBook } from './books';
export * from './books';
export * from './ask';

export const identity = z.object({
  sub: z.uuid(),
  role: z.enum(['member', 'librarian']),
});
export type Identity = z.infer<typeof identity>;

export const loanId = z.uuid().toLowerCase();
export const ports = { gateway: 3000, auth: 3001, user: 3002, borrowing: 3003, catalog: 3004, fine: 3005, notification: 3006, search: 3007, report: 3008 } as const;
export type Service = keyof typeof ports;
// Container destinations come from this fixed service list, never from client headers.
export const containerNetwork = () => process.env.LIBRARY_NETWORK === 'container';
export const bindHost = () => containerNetwork() ? '0.0.0.0' : '127.0.0.1';
export const networkHost = (name: Service | 'postgres' | 'redis' | 'elasticsearch' | 'rabbitmq') =>
  containerNetwork() ? name : '127.0.0.1';
export const localUrl = (service: Service) => 'http://' + networkHost(service) + ':' + ports[service];

export const loanExchange = 'library.loans.v1';
const envelope = {
  eventId: z.uuid(), aggregateId: loanId, occurredAt: z.iso.datetime(),
  correlationId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
};
const data = {
  loanId, memberId: z.uuid(), bookId, copyId: z.string().regex(/^c[0-9]{1,32}$/),
  dueAt: z.iso.datetime(),
};
export const loanEvent = z.discriminatedUnion('type', [
  z.strictObject({ ...envelope, type: z.literal('LoanOpened.v1'), version: z.literal(1),
    data: z.strictObject(data) }),
  z.strictObject({ ...envelope, type: z.literal('LoanReturned.v1'), version: z.literal(2),
    data: z.strictObject({ ...data, returnedAt: z.iso.datetime() }) }),
]).refine(event => event.aggregateId === event.data.loanId);
export type LoanEvent = z.infer<typeof loanEvent>;

export type LoanReturned = Extract<LoanEvent, { type: 'LoanReturned.v1' }>;
export const fineExchange = 'library.fines.v1';
export const fineEvent = z.strictObject({
  ...envelope, type: z.literal('FineAssessed.v1'), version: z.literal(1),
  data: z.strictObject({
    fineId: z.uuid(), loanId, memberId: data.memberId, copyId: data.copyId,
    amountPaise: z.int().positive(),
  }),
}).refine(event => event.aggregateId === event.data.fineId);
export type FineEvent = z.infer<typeof fineEvent>;
export const inboxEvent = z.union([loanEvent, fineEvent]);
export const eligibilityRequest = z.strictObject({ memberId: z.uuid() });
export const eligible = z.strictObject({ eligible: z.literal(true) });
export const fineLimit = z.object({ error: z.object({ code: z.literal('FINE_LIMIT_REACHED') }) });

export const catalogExchange = 'library.catalog.v1';
const text = z.string().trim().min(1);
export const bookEvent = z.strictObject({
  ...envelope, type: z.literal('BookUpserted.v1'), aggregateId: bookId,
  version: z.int().positive(), data: sourceBook,
}).refine(event => event.aggregateId === event.data.id && event.version === event.data.revision);
export type BookEvent = z.infer<typeof bookEvent>;

export const pageArgs = z.strictObject({
  limit: z.int().min(1).max(100).default(20), offset: z.int().min(0).max(9900).default(0),
});
export const searchArgs = pageArgs.extend({
  query: text.max(200).optional(), author: text.max(150).optional(), title: text.max(200).optional(),
});
export type SearchArgs = z.infer<typeof searchArgs>;

const discoveryLimit = z.int().min(1).max(10).default(3);
export const semanticArgs = z.strictObject({ query: text.max(200), limit: discoveryLimit });
export const recommendationArgs = z.strictObject({ bookId, limit: discoveryLimit });
export const discoveryResult = z.strictObject({
  items: book.array().max(10),
  mode: z.enum(['VECTOR', 'KEYWORD']),
  model: z.string().nullable(),
});
export type DiscoveryResult = z.infer<typeof discoveryResult>;
