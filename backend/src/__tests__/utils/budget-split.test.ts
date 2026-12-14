/**
 * The monthly budget pacer's daily split and afternoon top-up (utils/budget-split.util.ts).
 */
import { describe, it, expect } from 'vitest';
import {
  planDay, planTopUps, stockFactorOf, LOW_STOCK_DAYS, type TopUpCandidate,
} from '../../utils/budget-split.util.js';

const sum = (m: Map<string, number>) => [...m.values()].reduce((a, v) => a + v, 0);

describe('stockFactorOf', () => {
  it('weights each product by its sales: out = 0, low = half, unknown = in stock', () => {
    const days = new Map<string, number | null>([['A', 0], ['B', LOW_STOCK_DAYS - 1], ['C', 30], ['D', null]]);
    expect(stockFactorOf([{ asin: 'A', sales: 100 }], days)).toBe(0);
    expect(stockFactorOf([{ asin: 'B', sales: 100 }], days)).toBe(0.5);
    expect(stockFactorOf([{ asin: 'A', sales: 50 }, { asin: 'C', sales: 50 }], days)).toBe(0.5);
    expect(stockFactorOf([{ asin: 'D', sales: 10 }], days)).toBe(1);
    expect(stockFactorOf([{ asin: 'E', sales: 10 }], days)).toBe(1);
    expect(stockFactorOf([], days)).toBe(1);
  });
});

describe('planDay', () => {
  it('with money to spare, every campaign keeps its own budget (nothing squeezed)', () => {
    const out = planDay(1000, [
      { id: 'a', spend30: 300, sales30: 900, ownBudget: 50 },
      { id: 'b', spend30: 30, sales30: 30, ownBudget: 40 },
    ], 1);
    expect(out.get('a')).toBe(50);
    expect(out.get('b')).toBe(40);
  });

  it('when money is short, the money goes first to what campaigns really spend, more to the better ROAS', () => {
    // a spends ~10/day at ROAS 3, b ~10/day at ROAS 1, c has a big budget it never uses (~1/day).
    const out = planDay(15, [
      { id: 'a', spend30: 300, sales30: 900, ownBudget: 30 },
      { id: 'b', spend30: 300, sales30: 300, ownBudget: 30 },
      { id: 'c', spend30: 30, sales30: 60, ownBudget: 100 },
    ], 1);
    expect(sum(out)).toBeLessThanOrEqual(15);
    expect(out.get('a')!).toBeGreaterThan(out.get('b')!);
    // c gets about what it can spend, not a share of its 100 budget.
    expect(out.get('c')!).toBeLessThanOrEqual(1.3 + 1e-9);
  });

  it('a campaign whose products are out of stock gets the minimum, its money goes to the others', () => {
    const out = planDay(20, [
      { id: 'a', spend30: 300, sales30: 900, ownBudget: 30, stockFactor: 1 },
      { id: 'oos', spend30: 300, sales30: 900, ownBudget: 30, stockFactor: 0 },
    ], 1);
    expect(out.get('oos')).toBe(1);
    expect(out.get('a')).toBe(19);
  });

  it('low stock gets less than the same campaign in stock', () => {
    const out = planDay(10, [
      { id: 'in', spend30: 300, sales30: 600, ownBudget: 30, stockFactor: 1 },
      { id: 'low', spend30: 300, sales30: 600, ownBudget: 30, stockFactor: 0.5 },
    ], 1, 2, { floors: false });
    expect(out.get('in')!).toBeGreaterThan(out.get('low')!);
  });

  it('keeps floors (usual spend, at most half the own budget) while they fit', () => {
    const out = planDay(120, [
      { id: 'big', spend30: 3000, sales30: 12000, ownBudget: 200 },
      { id: 'small', spend30: 150, sales30: 150, ownBudget: 10 },
    ], 1);
    expect(out.get('small')!).toBeGreaterThanOrEqual(5);
    expect(sum(out)).toBeLessThanOrEqual(120);
  });

  it('drops the floors when they alone are more than the day, and never goes over the day', () => {
    const out = planDay(30, [
      { id: 'a', spend30: 1800, sales30: 5400, ownBudget: 100 },
      { id: 'b', spend30: 1800, sales30: 1800, ownBudget: 100 },
    ], 1);
    expect(sum(out)).toBeLessThanOrEqual(30);
    expect(out.get('a')!).toBeGreaterThan(out.get('b')!);
  });

  it('never under the minimum, rounds down to the currency, empty with no campaigns', () => {
    const out = planDay(2, [
      { id: 'a', spend30: 1000, sales30: 3000, ownBudget: 50 },
      { id: 'new', spend30: 0, sales30: 0, ownBudget: 20 },
    ], 1);
    expect(out.get('new')!).toBeGreaterThanOrEqual(1);
    expect(planDay(500, [{ id: 'y', spend30: 3000, sales30: 9000, ownBudget: 333 }], 100, 0).get('y')).toBe(333);
    expect(planDay(50, [], 1).size).toBe(0);
    // No spend and no known budget: at most an even share, never all that is left.
    const unknown = planDay(100, [
      { id: 'a', spend30: 30, sales30: 90, ownBudget: 2 },
      { id: 'u', spend30: 0, sales30: 0, ownBudget: null },
    ], 1);
    expect(unknown.get('u')!).toBeLessThanOrEqual(50);
  });
});

const cand = (o: Partial<TopUpCandidate>): TopUpCandidate => ({
  id: 'x', budget: 20, usedPct: 90, level: 'near', spend30: 300, sales30: 1200, ownBudget: 20, stockFactor: 1, ...o,
});

describe('planTopUps', () => {
  it('tops up a well-selling campaign running out, best ROAS first, within the room', () => {
    const out = planTopUps(15, [
      cand({ id: 'good', sales30: 1500 }),
      cand({ id: 'ok', sales30: 1200 }),
    ], 3, null);
    expect(out[0]).toEqual({ id: 'good', budget: 30, extra: 10 });
    expect(out[1]).toEqual({ id: 'ok', budget: 25, extra: 5 });
  });

  it('never more than half the budget at once, nor past 1.5x its own budget', () => {
    expect(planTopUps(100, [cand({ budget: 20, ownBudget: 20 })], 1, null)[0]!.budget).toBe(30);
    expect(planTopUps(100, [cand({ budget: 24, ownBudget: 20 })], 1, null)[0]!.budget).toBe(30);
    expect(planTopUps(100, [cand({ budget: 30, ownBudget: 20 })], 1, null)).toEqual([]);
    expect(planTopUps(100, [cand({ budget: 20, ownBudget: 20, maxBudget: 25 })], 1, null)[0]!.budget).toBe(25);
    expect(planTopUps(100, [cand({ budget: 25, ownBudget: 20, maxBudget: 25 })], 1, null)).toEqual([]);
  });

  it('leaves out campaigns not running short, selling worse than the group, out of stock or with no sales', () => {
    expect(planTopUps(100, [cand({ usedPct: 40, level: 'ok' })], 1, null)).toEqual([]);
    expect(planTopUps(100, [cand({ sales30: 300 })], 2, null)).toEqual([]);
    expect(planTopUps(100, [cand({ stockFactor: 0.5 })], 1, null)).toEqual([]);
    expect(planTopUps(100, [cand({ sales30: 0 })], 0, null)).toEqual([]);
  });

  it('a campaign on target ACoS counts as working even under the group ROAS', () => {
    // ROAS 2 (ACoS 50%) against a group ROAS of 3: in with a 60% target, out with 40%.
    expect(planTopUps(100, [cand({ sales30: 600 })], 3, 60)).toHaveLength(1);
    expect(planTopUps(100, [cand({ sales30: 600 })], 3, 40)).toHaveLength(0);
  });

  it('on pace to run out counts even under 80% used; nothing when there is no room', () => {
    expect(planTopUps(100, [cand({ usedPct: 60, level: 'will_run_out' })], 1, null)).toHaveLength(1);
    expect(planTopUps(0, [cand({})], 1, null)).toEqual([]);
    expect(planTopUps(1, [cand({})], 1, null)).toEqual([]); // 1 is under 10% of 20
  });
});
