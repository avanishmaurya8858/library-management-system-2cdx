import { checkout, dueAt, empty, key } from '../../apps/borrowing/src/inputs';

it('adds exactly 336 hours even across a daylight saving transition', () => {
  const start = new Date('2026-03-01T23:30:00-05:00');
  expect(dueAt(start).toISOString()).toBe('2026-03-16T04:30:00.000Z');
  expect(start.toISOString()).toBe('2026-03-02T04:30:00.000Z');
});

it.each(['', ' ', 'a,b', 'x'.repeat(129), undefined])('rejects ambiguous or invalid key %p', value => {
  expect(key.safeParse(value).success).toBe(false);
});

it('rejects client-supplied identity, timestamps and malformed copy IDs', () => {
  expect(checkout.safeParse({ copyId: 'c02', memberId: 'other' }).success).toBe(false);
  expect(checkout.safeParse({ copyId: 'b02' }).success).toBe(false);
  expect(empty.safeParse({ returnedAt: new Date() }).success).toBe(false);
});
