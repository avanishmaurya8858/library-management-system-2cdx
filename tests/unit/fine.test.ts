import { EligibilityBreaker } from '../../apps/borrowing/src/eligibility';
import { canBorrow, lateFeePaise } from '../../apps/fine/src/policy';

const due = '2026-02-28T23:59:59.000Z';
it.each([
  [-1, 0], [0, 0], [1, 500], [1000, 500], [86400000, 500],
  [86401000, 1000], [172800000, 1000], [172800001, 1500],
])('charges for each started 24 hours at %i ms from the deadline', (delta, expected) => {
  const returned = new Date(Date.parse(due) + delta).toISOString();
  expect(lateFeePaise(due, returned)).toBe(expected);
});

it.each([[0, true], [4999, true], [5000, false], [5001, false]] as const)(
  'checks the recorded balance of %i paise', (amount, allowed) => {
    expect(canBorrow(amount)).toBe(allowed);
  },
);

it('opens after three failures, permits a single probe and closes on a healthy business rejection', async () => {
  let now = 0;
  const lookup = jest.fn().mockRejectedValue(new Error('timeout'));
  const breaker = new EligibilityBreaker(lookup, () => now);
  const check = () => breaker.check('member', 'request');
  expect(await check()).toEqual({ retryAfter: 1 });
  expect(await check()).toEqual({ retryAfter: 1 });
  expect(await check()).toEqual({ retryAfter: 5 });
  now = 4999;
  expect(await check()).toEqual({ retryAfter: 1 });
  expect(lookup).toHaveBeenCalledTimes(3);
  now = 5000;
  const probe = check();
  expect(await check()).toEqual({ retryAfter: 1 });
  expect(lookup).toHaveBeenCalledTimes(4);
  expect(await probe).toEqual({ retryAfter: 5 });
  now = 9999;
  expect(await check()).toEqual({ retryAfter: 1 });
  now = 10000;
  lookup.mockResolvedValue('deny');
  for (let i = 0; i < 5; i++) expect(await check()).toBe('deny');
  lookup.mockResolvedValue('allow');
  expect(await check()).toBe('allow');
});

it('ignores stale completions from requests started before the trip', async () => {
  let resolve!: (result: 'allow') => void;
  const pending = new Promise<'allow'>(done => { resolve = done; });
  const lookup = jest.fn().mockReturnValueOnce(pending).mockRejectedValue(new Error());
  const breaker = new EligibilityBreaker(lookup, () => 0);
  const late = breaker.check('first', 'test');
  for (let i = 0; i < 3; i++) await breaker.check('member', 'test');
  resolve('allow');
  expect(await late).toBe('allow');
  expect(await breaker.check('member', 'test')).toEqual({ retryAfter: 5 });
  expect(lookup).toHaveBeenCalledTimes(4);
});
