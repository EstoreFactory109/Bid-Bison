/**
 * One stock rule per product (Basecamp, Dec 2026): a new or edited stock rule may not watch a
 * product another stock rule watches. "Every product" clashes with any other rule.
 */
import { describe, expect, it } from 'vitest';
import { stockClashMessage, stockProductClash, stockRuleSub } from '../../utils/stock-rule.util.js';

const rule = (id: number, products: 'all' | string[], rule_status = 'ACTIVE') =>
  ({ id, name: `Rule ${id}`, rule_status, products: products === 'all' ? 'all' as const : new Set(products) });

describe('stockProductClash', () => {
  it('no other rule, or no shared product: no clash', () => {
    expect(stockProductClash('all', [])).toBeNull();
    expect(stockProductClash(new Set(['B1']), [rule(1, ['B2'])])).toBeNull();
  });

  it('a shared product clashes, naming every shared one', () => {
    expect(stockProductClash(new Set(['B1', 'B2', 'B3']), [rule(1, ['B3', 'B1'])])).toMatchObject({ id: 1, asins: ['B1', 'B3'], other_all: false, mine_all: false });
  });

  it('every product clashes both ways', () => {
    expect(stockProductClash(new Set(['B1']), [rule(1, 'all')])).toMatchObject({ other_all: true });
    expect(stockProductClash('all', [rule(1, ['B9'])])).toMatchObject({ mine_all: true });
    expect(stockProductClash('all', [rule(1, [])])).toMatchObject({ mine_all: true });
  });

  it('a switched-on rule is named before one that is off', () => {
    expect(stockProductClash(new Set(['B1']), [rule(1, ['B1'], 'INACTIVE'), rule(2, ['B1'])])!.id).toBe(2);
  });
});

describe('stockClashMessage', () => {
  it('says which rule and which products, without em dashes', () => {
    const many = stockClashMessage({ id: 1, name: 'Low stock', rule_status: 'INACTIVE', other_all: false, mine_all: false, asins: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'] });
    expect(many).toBe('These products are already in the stock rule "Low stock" (it is off): A1, A2, A3, A4, A5 and 2 more. A product can be in only one stock rule, so leave them out of this rule.');
    expect(stockClashMessage({ id: 1, name: 'All', rule_status: 'ACTIVE', other_all: true, mine_all: false, asins: [] })).toMatch(/already watches every product/);
    expect(stockClashMessage({ id: 1, name: 'Some', rule_status: 'ACTIVE', other_all: false, mine_all: true, asins: [] })).toMatch(/limit this rule to other products/);
    expect(many).not.toContain('\u2014');
  });
});

describe('stockRuleSub', () => {
  it('reads the products sub-rule, as the guard does', () => {
    expect(stockRuleSub([{ id: 1, rule_type: 'keywords' }, { id: 2, rule_type: 'products' }])).toMatchObject({ id: 2 });
    expect(stockRuleSub([{ id: 1, rule_type: 'keywords' }])).toMatchObject({ id: 1 });
    expect(stockRuleSub([])).toBeUndefined();
  });
});
