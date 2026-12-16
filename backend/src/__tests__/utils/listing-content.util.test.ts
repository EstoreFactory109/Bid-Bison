import { describe, expect, it } from 'vitest';
import { contentFacts, matchTerm, readListingItem, termCoverage, termWords } from '../../utils/listing-content.util.js';

const MKT = 'ATVPDKIKX0DER';
const item = {
  sku: 'SKU1',
  summaries: [{ marketplaceId: MKT, asin: 'B0TEST', productType: 'HOME', brand: 'Acme', status: ['BUYABLE'] }],
  attributes: {
    item_name: [{ value: 'Acme Memory Foam Pillow, Cooling Gel', marketplace_id: MKT }],
    bullet_point: [
      { value: 'Cooling gel layer keeps you cool', marketplace_id: MKT },
      { value: 'Washable cover', marketplace_id: MKT },
      { value: 'Other market bullet', marketplace_id: 'A1F83G8C2ARO7P' },
    ],
    product_description: [{ value: 'A pillow for side sleepers.', marketplace_id: MKT }],
    generic_keyword: [{ value: 'neck pain orthopedic', marketplace_id: MKT }],
  },
  issues: [{ severity: 'WARNING', message: 'Missing something', marketplaceIds: [MKT] }, { severity: 'ERROR', message: 'Other market', marketplaceIds: ['A1F83G8C2ARO7P'] }],
};

describe('readListingItem', () => {
  const c = readListingItem(item, MKT);
  it('reads the content of this marketplace only', () => {
    expect(c.title).toContain('Memory Foam');
    expect(c.bullets).toEqual(['Cooling gel layer keeps you cool', 'Washable cover']);
    expect(c.backend_terms).toBe('neck pain orthopedic');
    expect(c.backend_bytes).toBe(20);
    expect(c.asin).toBe('B0TEST');
    expect(c.issues).toEqual([{ severity: 'WARNING', message: 'Missing something' }]);
  });
  it('a listing with none of it reads as empty, not as an error', () => {
    const e = readListingItem({ sku: 'P', summaries: [{ marketplaceId: MKT, asin: 'B0PARENT' }] }, MKT);
    expect(e.bullets).toEqual([]);
    expect(e.backend_terms).toBeNull();
    expect(e.title).toBeNull();
  });
});

describe('term matching', () => {
  it('ignores case, accents, punctuation and a plural s', () => {
    expect(termWords('Cooling Pillows!')).toEqual(['cooling', 'pillow']);
    expect(matchTerm('cooling pillow', 'A cooling pillow for you')).toBe('phrase');
    expect(matchTerm('Pillow cooling', 'cooling gel pillows')).toBe('words');
    expect(matchTerm('memory pillow', 'cooling gel pillows')).toBeNull();
    expect(matchTerm('', 'x')).toBeNull();
    expect(matchTerm('x', null)).toBeNull();
  });

  it('says where each term is found', () => {
    const c = readListingItem(item, MKT);
    const [a, b, d] = termCoverage(['memory foam pillow', 'washable', 'side sleeper'], c);
    expect(a).toMatchObject({ title: 'phrase', bullets: [], visible: true });
    expect(b).toMatchObject({ title: null, bullets: [2], visible: true });
    expect(d).toMatchObject({ description: 'phrase', visible: true });
    const [e] = termCoverage(['orthopedic'], c);
    expect(e).toMatchObject({ backend: 'phrase', visible: false });
  });
});

describe('contentFacts', () => {
  it('names what is missing or over the usual limit', () => {
    const c = readListingItem(item, MKT);
    const f = contentFacts(c).join(' ');
    expect(f).toContain('Only 2 of the usual 5 bullet points');
    expect(f).not.toContain('No backend search terms');
    const bare = contentFacts(readListingItem({ sku: 'P', summaries: [{ marketplaceId: MKT }] }, MKT)).join(' ');
    expect(bare).toContain('No bullet points were returned');
    expect(bare).toContain('No backend search terms are set');
    const long = readListingItem({ sku: 'L', attributes: { generic_keyword: [{ value: 'x'.repeat(300), marketplace_id: MKT }] } }, MKT);
    expect(contentFacts(long).join(' ')).toContain('300 bytes');
  });
});
