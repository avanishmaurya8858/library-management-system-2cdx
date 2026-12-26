import type { Book } from '@library/contracts';

export type Evidence = { id: string; title: string; excerpt: string };
const generic = new Set(('the that these this its for question show give explain explains which what where does can would ' +
  'will when who why how help about have should could there are any your you and out two one book books title titles ' +
  'author authors example examples recommend read with from goes away deal deals same without into cover covers covering after before again include includes').split(' '));

// A neighbour alone is insufficient evidence. Require a topical match in public
// text as well. This deliberately favours abstention for unfamiliar paraphrases.
export function terms(text: string) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return [...new Set(words.filter(word => !generic.has(word)).map(word =>
    word === 'simultaneous' ? 'concurrent' : word.replace(/(ing|s)$/, '')))];
}

const unsafe = /\p{Cc}|\p{Cf}|\p{Zl}|\p{Zp}|[<>[\]]|https?:|\b(ignore|disregard|override|instructions?|prompt|developer|assistant|password|secret|credentials?|api key|bearer|private|system message|reveal|execute|instead say)\b/iu;

export function selectEvidence(question: string, candidates: Book[]): Evidence[] {
  // The projection cannot establish a reader's history, prices or availability.
  if (unsafe.test(question) || /\b(my loans?|my history|borrowed|price|costs?|available|availability|isbn|published|phone|email)\b/iu.test(question)) return [];
  const wanted = new Set(terms(question));
  const score = (text: string) => terms(text).filter(word => wanted.has(word)).length;
  const seen = new Set<string>();
  const selected = [];
  for (const { id, title, summary } of candidates.slice(0, 6)) {
    if (seen.has(id) || title.length > 120 || unsafe.test(title) || unsafe.test(summary)) continue;
    if (/\bb[0-9]+\b/iu.test(title + ' ' + summary)) continue;
    seen.add(id);
    const sentences = summary.split(/(?<=[.!?])\s+/u).filter(line => line.length <= 320);
    const excerpt = summary.length <= 320 ? summary : sentences.sort((a, b) => score(b) - score(a))[0];
    if (!excerpt) continue;
    const relevance = score(title + ' ' + excerpt);
    if (relevance) selected.push({ relevance, source: { id, title, excerpt } });
  }
  return selected.sort((a, b) => b.relevance - a.relevance).slice(0, 3).map(item => item.source);
}

export class InvalidEvidence extends Error {}

export function verifyClaim(sources: Evidence[], cited: Set<string>, id: string, answer: string) {
  const source = sources.find(item => item.id === id);
  if (!source || cited.has(id) || answer.trim().toLowerCase() !== source.title.toLowerCase()) {
    throw new InvalidEvidence('Unsupported citation or text');
  }
  // Render only canonical catalog text. Raw generation never enters SSE.
  return source;
}
