/**
 * The currency a seller is shown must be the currency they bid in.
 *
 * Every rule log, harvest log and day-parting remark used to be built with a hardcoded "$",
 * so a UK account read "Bid INCREASE 15%: $0.45 → $0.52" about pounds. The number was right
 * and the symbol belonged to someone else — which is worse than no symbol, because it is
 * confidently wrong.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currencySymbolFor, MARKETPLACE_LIST } from '../../utils/marketplace.data.js';

const here = dirname(fileURLToPath(import.meta.url));
const src = (p: string) => readFileSync(join(here, '../../', p), 'utf8');

describe('currencySymbolFor', () => {
  it('gives each marketplace its own symbol', () => {
    expect(currencySymbolFor('ATVPDKIKX0DER')).toBe('$');      // US
    expect(currencySymbolFor('A1F83G8C2ARO7P')).toBe('£');     // UK
    expect(currencySymbolFor('A1PA6795UKMFR9')).toBe('€');     // DE
    expect(currencySymbolFor('A1VC38T7YXB528')).toBe('¥');     // JP
    expect(currencySymbolFor('A21TJRUUN4KGV')).toBe('₹');      // IN
  });

  it('falls back to the ISO code, never to a dollar sign', () => {
    // An unfamiliar code is a question; a wrong symbol is a wrong answer.
    expect(currencySymbolFor('nope')).toBe('');
    expect(currencySymbolFor(null)).toBe('');
    expect(currencySymbolFor(undefined)).toBe('');
  });

  it('has a symbol for every marketplace that has a currency', () => {
    const missing = MARKETPLACE_LIST
      .filter((m) => m.currency_code)
      .filter((m) => !currencySymbolFor(m.id))
      .map((m) => `${m.name} (${m.currency_code})`);
    expect(missing).toEqual([]);
  });
});

describe('no worker writes a hardcoded currency symbol into text a seller reads', () => {
  const FILES = [
    'workers/rule-evaluation.worker.ts',
    'workers/keyword-harvesting.worker.ts',
    'workers/dayparting-execution.worker.ts',
  ];

  for (const file of FILES) {
    it(file, () => {
      // `$${` is a literal dollar immediately before an interpolation — i.e. a money figure
      // being labelled with a currency nobody checked.
      const hits = (src(file).match(/\$\$\{/g) ?? []).length;
      expect(hits, 'use currencySymbolFor(marketplaceId) instead').toBe(0);
    });
  }
});
