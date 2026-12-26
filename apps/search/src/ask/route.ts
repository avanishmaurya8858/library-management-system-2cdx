import type { Express, Response } from 'express';
import { askInput, localUrl, type AskEvent, type Book } from '@library/contracts';
import { endStream, fail, log, protect, startStream, streamSignal, writeEvent } from '@library/runtime';
import { InvalidEvidence, selectEvidence, terms, verifyClaim } from './evidence';
import type { AnswerModel } from './model';
import { Usage, type AskBudget, type Outcome } from './usage';

export type Answers = {
  model: AnswerModel;
  budget: Pick<AskBudget, 'reserve' | 'settle'>;
  authUrl?: string;
  timeoutMs?: number;
};
type Retrieve = (question: string, keywords: string[], signal: AbortSignal) => Promise<Book[]>;
type Terminal = Extract<AskEvent, { event: 'done' | 'error' }>;

async function answer(res: Response, question: string, retrieve: Retrieve, model: AnswerModel,
  usage: Usage, signal: AbortSignal): Promise<string[]> {
  const candidates = await retrieve(question, terms(question), signal);
  const sources = selectEvidence(question, candidates);
  const citations = new Set<string>();
  await writeEvent(res, { event: 'sources', data: {
    provider: model.name, sources: sources.map(({ id, title }) => ({ id, title })),
  } }, signal);

  if (sources.length) {
    for await (const claim of model.stream(question, sources, usage, signal)) {
      const source = verifyClaim(sources, citations, claim.bookId, claim.title);
      const prefix = citations.size ? '\n' : '';
      citations.add(source.id);
      // Validate a complete claim before emitting any part of it.
      for (const text of [prefix + source.title + ' [' + source.id + '] ', source.excerpt]) {
        await writeEvent(res, { event: 'delta', data: { text, bookId: source.id } }, signal);
      }
    }
  }
  if (!citations.size) await writeEvent(res, {
    event: 'delta', data: { text: 'There is not enough evidence in the public catalog to answer this question.' },
  }, signal);
  return [...citations];
}

export function registerAsk(app: Express, retrieve: Retrieve, options: Answers) {
  const { budget, model, authUrl = localUrl('auth'), timeoutMs = 20000 } = options;
  app.post('/v1/ask', protect(authUrl), async (req, res) => {
    if (res.destroyed) return;
    const input = askInput.safeParse(req.body);
    if (!input.success) return fail(res, 400, 'INVALID_QUESTION', 'Expected a question of 1 to 200 characters');
    const signal = streamSignal(res, timeoutMs);
    let id;
    try {
      id = await budget.reserve(res.locals.actor.sub);
    } catch {
      return fail(res, 503, 'ASK_UNAVAILABLE', 'Usage service unavailable');
    }
    if (!id) return fail(res, 429, 'ASK_BUDGET_EXCEEDED', 'Member usage limit reached');

    const usage = new Usage();
    let outcome: Outcome;
    let terminal: Terminal;
    try {
      signal.throwIfAborted();
      startStream(res);
      // A provider must cooperate with cancellation. Bound the HTTP wait even
      // when a third-party adapter stalls before its next yield.
      const stopped = new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      const citations = await Promise.race([
        answer(res, input.data.question, retrieve, model, usage, signal), stopped,
      ]);
      outcome = citations.length ? 'answered' : 'abstained';
      terminal = { event: 'done', data: {
        citations, abstained: !citations.length, inputTokens: usage.input, outputTokens: usage.output,
      } };
    } catch (error) {
      outcome = res.destroyed ? 'cancelled' : signal.aborted ? 'timeout' : 'failed';
      terminal = { event: 'error', data: { code: signal.aborted ? 'DEADLINE_EXCEEDED'
        : error instanceof InvalidEvidence ? 'INVALID_EVIDENCE' : 'ANSWER_FAILED' } };
    }
    try {
      await budget.settle(id, usage, outcome);
    } catch {
      // The pending reservation remains fully charged if reconciliation fails.
      log('search', 'ask.settlement_failed', { requestId: String(res.getHeader('X-Request-Id')) });
      terminal = { event: 'error', data: { code: 'ANSWER_FAILED' } };
    }
    endStream(res, terminal);
  });
}
