import { z } from 'zod';

export const identity = z.object({
  sub: z.uuid(),
  role: z.enum(['member', 'librarian']),
});
export type Identity = z.infer<typeof identity>;

export const bookId = z.string().regex(/^b[0-9]{1,32}$/);
export const loanId = z.uuid().toLowerCase();
export const ports = { gateway: 3000, auth: 3001, user: 3002, borrowing: 3003, catalog: 3004, notification: 3006 } as const;
export type Service = keyof typeof ports;
export const localUrl = (service: Service) => 'http://127.0.0.1:' + ports[service];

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
