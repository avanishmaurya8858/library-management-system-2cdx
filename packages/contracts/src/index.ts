import { z } from 'zod';

export const identity = z.object({
  sub: z.uuid(),
  role: z.enum(['member', 'librarian']),
});
export type Identity = z.infer<typeof identity>;

export const bookId = z.string().regex(/^b[0-9]{1,32}$/);
export const ports = { gateway: 3000, auth: 3001, user: 3002, catalog: 3004 } as const;
export type Service = keyof typeof ports;
export const localUrl = (service: Service) => 'http://127.0.0.1:' + ports[service];
