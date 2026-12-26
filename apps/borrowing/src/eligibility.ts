import { eligible, fineLimit, localUrl } from '@library/contracts';
import { log, setting } from '@library/runtime';

type Lookup = (memberId: string, requestId: string) => Promise<'allow' | 'deny'>;
type Decision = 'allow' | 'deny' | { retryAfter: number };

export function fineLookup(url = localUrl('fine'), secret = setting('FINE_SERVICE_TOKEN'), timeoutMs = 1000): Lookup {
  return async (memberId, requestId) => {
    const response = await fetch(url + '/internal/eligibility', {
      method: 'POST', body: JSON.stringify({ memberId }),
      headers: { 'content-type': 'application/json', 'x-request-id': requestId, 'x-service-token': secret },
      signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
    });
    const body = await response.json();
    if (response.status === 200 && eligible.safeParse(body).success) return 'allow';
    if (response.status === 403 && fineLimit.safeParse(body).success) return 'deny';
    throw new Error('Unexpected eligibility response');
  };
}

export class EligibilityBreaker {
  private failures = 0;
  private openUntil = 0;
  private probing = false;
  private generation = 0;

  constructor(private readonly lookup: Lookup = fineLookup(), private readonly now = () => performance.now()) {}

  state() {
    if (!this.openUntil) return 0;
    return this.probing || this.now() >= this.openUntil ? 2 : 1;
  }

  async check(memberId: string, requestId: string): Promise<Decision> {
    const remaining = this.openUntil - this.now();
    if (remaining > 0) return { retryAfter: Math.ceil(remaining / 1000) };
    if (this.probing) return { retryAfter: 1 };
    if (this.openUntil) this.probing = true;

    // Requests started before a trip cannot close a newer circuit.
    const generation = this.generation;
    try {
      const decision = await this.lookup(memberId, requestId);
      if (generation === this.generation) {
        if (this.probing) log('borrowing', 'fine.recovered', { requestId });
        this.openUntil = 0;
        this.failures = 0;
        this.probing = false;
      }
      return decision;
    } catch {
      if (generation === this.generation && (this.probing || ++this.failures >= 3)) {
        this.generation++;
        this.openUntil = this.now() + 5000;
        this.probing = false;
        log('borrowing', 'fine.open', { requestId });
      }
      return { retryAfter: Math.max(1, Math.ceil((this.openUntil - this.now()) / 1000)) };
    }
  }
}
