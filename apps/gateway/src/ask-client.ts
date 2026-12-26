import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { askInput, localUrl, readAnswer } from '@library/contracts';

async function request(question: string, token: string) {
  const response = await fetch(localUrl('gateway') + '/v1/ask', {
    method: 'POST', signal: AbortSignal.timeout(30000), redirect: 'error',
    headers: {
      'content-type': 'application/json', accept: 'text/event-stream', authorization: 'Bearer ' + token,
    },
    body: JSON.stringify(askInput.parse({ question })),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('Request failed');
  }
  return readAnswer(response.body);
}

async function checkLocalModel(token: string) {
  const fixtures: { question: string; expectedBookIds: string[] }[] =
    JSON.parse(await readFile(join(__dirname, '../../../fixtures/questions.json'), 'utf8'));
  let total = 0;
  for (const [i, { question, expectedBookIds }] of fixtures.entries()) {
    let text = '';
    let sources: string[] = [];
    for await (const { event, data } of await request(question, token)) {
      if (event === 'sources') {
        if (data.provider !== 'flan-t5') throw new Error('Expected local model');
        sources = data.sources.map(item => item.id);
      }
      if (event === 'delta') text += data.text;
      if (event === 'error') throw new Error('Stream failed');
      if (event === 'done') {
        const { citations, abstained, inputTokens, outputTokens } = data;
        if (abstained !== !expectedBookIds.length ||
          citations.length !== expectedBookIds.length ||
          expectedBookIds.some(id => !citations.includes(id) || !sources.includes(id) || !text.includes('[' + id + ']')) ||
          (abstained && !text.includes('not enough evidence')) ||
          (!abstained && (!inputTokens || !outputTokens)) || inputTokens > 512 || outputTokens > 96) {
          throw new Error('Fixture mismatch');
        }
        total += inputTokens + outputTokens;
        console.log(JSON.stringify({ fixture: i + 1, citations, abstained, inputTokens, outputTokens }));
      }
    }
  }
  console.log('FLAN-T5 fixtures passed', fixtures.length, 'Total tokens', total);
}

async function main() {
  const token = process.env.MEMBER_TOKEN;
  if (!token) throw new Error('Set MEMBER_TOKEN');
  const question = process.argv.slice(2).join(' ');
  if (question === '--check') return checkLocalModel(token);
  for await (const { event, data } of await request(question, token)) {
    if (event === 'sources') console.log('Provider', data.provider, 'Sources', data.sources.map(book => book.id));
    if (event === 'delta') process.stdout.write(data.text);
    if (event === 'done') console.log('\nCitations', data.citations, 'Usage', data.inputTokens, data.outputTokens);
    if (event === 'error') {
      console.error('\nStream failed', data.code);
      process.exitCode = 1;
    }
  }
}

void main().catch(() => {
  console.error('Answer failed. Check MEMBER_TOKEN, the question, usage budget and local services.' +
    (process.argv.includes('--check') ? ' Fixture verification requires FLAN-T5 and the original demo books.' : ''));
  process.exitCode = 1;
});
