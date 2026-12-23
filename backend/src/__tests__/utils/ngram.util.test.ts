/** N-gram analysis of search terms (utils/ngram.util.ts). */
import { describe, it, expect } from 'vitest';
import { aggregateNgrams, isAsinTerm, isWastedGram, ngramsOf, wordsOf, type TermStats } from '../../utils/ngram.util.js';

const t = (term: string, spend: number, orders = 0, sales = 0, clicks = 10): TermStats => ({ term, spend, sales, orders, clicks, impressions: 100 });

describe('wordsOf / ngramsOf', () => {
  it('splits on anything that is not a letter or digit, lower case, any script', () => {
    expect(wordsOf('Dog-Collar, LARGE!')).toEqual(['dog', 'collar', 'large']);
    expect(wordsOf('café  au lait')).toEqual(['café', 'au', 'lait']);
    expect(wordsOf('日本 ペン')).toEqual(['日本', 'ペン']);
  });

  it('leaves stop words out of single words and stop-word-only pairs', () => {
    expect(ngramsOf('collar for the dog', 1)).toEqual(['collar', 'dog']);
    expect(ngramsOf('collar for the dog', 2)).toEqual(['collar for', 'the dog']);
    expect(ngramsOf('collar for the dog', 3)).toEqual(['collar for the', 'for the dog']);
  });

  it('counts a word once per term, however often it repeats', () => {
    expect(ngramsOf('red red collar', 1)).toEqual(['red', 'collar']);
  });
});

describe('aggregateNgrams', () => {
  it('sums every term into each of its grams and counts the terms', () => {
    const grams = aggregateNgrams([t('dog collar', 5, 1, 30), t('cat collar', 3), t('dog bed', 2, 2, 50)], [1]);
    const collar = grams.find((g) => g.gram === 'collar')!;
    expect(collar).toMatchObject({ size: 1, terms: 2, spend: 8, orders: 1, sales: 30, clicks: 20 });
    expect(grams.find((g) => g.gram === 'dog')).toMatchObject({ terms: 2, spend: 7, orders: 3, sales: 80 });
  });

  it('leaves ASIN search terms out', () => {
    expect(isAsinTerm('b0abc12345')).toBe(true);
    expect(aggregateNgrams([t('B0ABC12345', 9)], [1])).toEqual([]);
  });
});

describe('isWastedGram', () => {
  const g = (o: Partial<{ orders: number; terms: number; clicks: number; spend: number }>) => ({
    gram: 'x', size: 1, terms: 2, spend: 10, sales: 0, orders: 0, clicks: 20, impressions: 0, ...o,
  });

  it('needs no order, enough clicks and at least two different terms', () => {
    expect(isWastedGram(g({}), { minClicks: 15 })).toBe(true);
    expect(isWastedGram(g({ orders: 1 }), { minClicks: 15 })).toBe(false);
    expect(isWastedGram(g({ clicks: 14 }), { minClicks: 15 })).toBe(false);
    expect(isWastedGram(g({ terms: 1 }), { minClicks: 15 })).toBe(false);
  });
});

import { termMatchesNegative, termsWithAnyGram } from '../../utils/ngram.util.js';

describe('termsWithAnyGram', () => {
  const rows = [t('red dog collar', 10), t('blue dog collar', 20), t('cat toy', 5), t('b0abcdefgh', 99)];
  it('counts each term once however many grams it holds', () => {
    const r = termsWithAnyGram(rows, [{ gram: 'dog', size: 1 }, { gram: 'collar', size: 1 }, { gram: 'dog collar', size: 2 }]);
    expect(r).toEqual({ terms: 2, spend: 30, clicks: 20 });
  });
  it('leaves ASIN terms out and returns zero for no match', () => {
    expect(termsWithAnyGram(rows, [{ gram: 'b0abcdefgh', size: 1 }])).toEqual({ terms: 0, spend: 0, clicks: 0 });
  });
});

describe('termMatchesNegative', () => {
  it('exact: the same words in the same order', () => {
    expect(termMatchesNegative('dog collar', 'Dog Collar', 'NEGATIVE_EXACT')).toBe(true);
    expect(termMatchesNegative('red dog collar', 'dog collar', 'NEGATIVE_EXACT')).toBe(false);
  });
  it('phrase: the words one after the other inside the term', () => {
    expect(termMatchesNegative('red dog collar large', 'dog collar', 'NEGATIVE_PHRASE')).toBe(true);
    expect(termMatchesNegative('collar for dog', 'dog collar', 'NEGATIVE_PHRASE')).toBe(false);
    expect(termMatchesNegative('dog red collar', 'dog collar', 'NEGATIVE_PHRASE')).toBe(false);
  });
  it('an empty negative matches nothing', () => {
    expect(termMatchesNegative('dog collar', '  ', 'NEGATIVE_PHRASE')).toBe(false);
  });
});
