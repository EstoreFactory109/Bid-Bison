/**
 * The pure pieces behind the redesigned Autopilot page:
 *   - the monthly budget pacer's arithmetic (paceMonth, splitBudget, minDailyBudget);
 *   - the one-sentence status (statusOf) — every state a seller can be in has one line,
 *     and "waiting for data" is never shown as a silent "pending";
 *   - the timeline's daily wording, the ASIN cleaner and the default bid limits.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));

import { paceMonth, splitBudget, minDailyBudget } from '../../services/budget-pacer.service.js';
import { statusOf, dailySummary, nextWeeklyCheck, type StatusInput } from '../../services/autopilot-insights.service.js';
import { dayCountsOf, dayCountsSql } from '../../utils/change-day-counts.util.js';
import { movedIntoSql, movedTermBlockSql } from '../../utils/harvest-log.util.js';
import { normalizeAsins, defaultBidLimits, NO_DATA_ERROR } from '../../services/autopilot.service.js';
import type { AutopilotSettings } from '../../types/autopilot.types.js';

describe('paceMonth', () => {
  it('spreads what is left over the days left, holding back the safety buffer', () => {
    // 31-day month, the 11th: 21 days left including today. 3000 × 95% = 2850 usable.
    const p = paceMonth(3000, 1000, new Date(Date.UTC(2026, 9, 11)));
    expect(p.daysLeft).toBe(21);
    expect(p.remaining).toBe(1850);
    expect(p.allowedToday).toBeCloseTo(1850 / 21, 2);
    expect(p.month).toBe('2026-10');
  });

  it('says on track, ahead, or reached', () => {
    const d = new Date(Date.UTC(2026, 9, 16)); // half-way through October
    expect(paceMonth(3000, 1400, d).status).toBe('on_track');
    expect(paceMonth(3000, 2200, d).status).toBe('ahead');
    expect(paceMonth(3000, 2900, d).status).toBe('reached');
  });

  it('never allows a negative day', () => {
    const p = paceMonth(100, 500, new Date(Date.UTC(2026, 1, 3)));
    expect(p.allowedToday).toBe(0);
    expect(p.status).toBe('reached');
  });
});

describe('splitBudget', () => {
  it('gives more to the campaign that turns spend into sales best, and sums to the day', () => {
    const out = splitBudget(100, [
      { id: 'good', spend30: 300, sales30: 1500 },
      { id: 'poor', spend30: 300, sales30: 300 },
    ], 1);
    expect(out.get('good')!).toBeGreaterThan(out.get('poor')!);
    expect(out.get('good')! + out.get('poor')!).toBeLessThanOrEqual(100);
  });

  it('never goes below the minimum, and gives a new campaign a starter share', () => {
    const out = splitBudget(10, [
      { id: 'a', spend30: 1000, sales30: 3000 },
      { id: 'new', spend30: 0, sales30: 0 },
    ], 1);
    expect(out.get('new')).toBeGreaterThanOrEqual(1);
  });

  it('is empty with no campaigns', () => {
    expect(splitBudget(50, [], 1).size).toBe(0);
  });

  it('uses whole yen in Japan', () => {
    expect(minDailyBudget('A1VC38T7YXB528')).toBe(100);
    expect(minDailyBudget('ATVPDKIKX0DER')).toBe(1);
  });
});

const settings = (over: Partial<AutopilotSettings> = {}): AutopilotSettings => ({
  marketplace_id: 'M', mode: 'auto', target_acos: 25, break_even_acos: null, bid_floor: 0.02, bid_ceiling: 1,
  aggressiveness: 'balanced', max_actions_per_run: 100, max_bid_change_pct: 25, excluded_campaigns: [],
  harvesting_enabled: true, negation_enabled: true, harvest_min_clicks: null, harvest_max_acos_multiple: null,
  negation_min_clicks_no_sale: null, negation_match_type: null, dayparting_enabled: false, dayparting_min_mult: 0.6,
  dayparting_max_mult: 1.4, dayparting_last_planned_at: null, last_planned_at: null, paused_at: null, paused_reason: null,
  included_asins: [], monthly_budget_cap: null, created_at: 1_760_000_000, ...over,
});

const input = (over: Partial<StatusInput> = {}): StatusInput => ({
  platformEnabled: true, settings: settings(), latestPlan: null, activeStrategies: 0,
  dataProgress: null, changesSoFar: 0, nextCheckAt: null, now: 1_760_100_000, ...over,
});

describe('statusOf', () => {
  it('off, paused, not available', () => {
    expect(statusOf(input({ settings: null })).state).toBe('off');
    expect(statusOf(input({ settings: settings({ mode: 'off' }) })).state).toBe('off');
    expect(statusOf(input({ settings: settings({ paused_at: 1_760_050_000 }) })).state).toBe('paused');
    expect(statusOf(input({ platformEnabled: false })).state).toBe('not_available');
  });

  it('says it is waiting for data, the case that left a seller wondering if it started', () => {
    const s = statusOf(input({
      latestPlan: { id: 1, status: 'pending', error: NO_DATA_ERROR, created_at: 1_760_000_100 },
      dataProgress: { done: 12, total: 40 },
    }));
    expect(s.state).toBe('waiting_data');
    expect(s.detail).toMatch(/12 of 40 reports/);
  });

  it('asks for approval, says running, or says nothing to do', () => {
    expect(statusOf(input({ settings: settings({ mode: 'suggest' }), latestPlan: { id: 2, status: 'staged', error: null, created_at: 1 } })).state)
      .toBe('needs_approval');
    const running = statusOf(input({ latestPlan: { id: 3, status: 'applied', error: null, created_at: 1 }, activeStrategies: 3, changesSoFar: 342 }));
    expect(running.state).toBe('running');
    expect(running.detail).toMatch(/342 changes/);
    expect(statusOf(input({ latestPlan: { id: 4, status: 'pending', error: null, created_at: 1 } })).state).toBe('nothing_to_do');
  });

  it('names the weekly strategy review and the 48-hour AI check apart', () => {
    const d = statusOf(input({
      latestPlan: { id: 3, status: 'applied', error: null, created_at: Date.parse('2026-10-21T07:00:00Z') / 1000 },
      activeStrategies: 3,
      nextCheckAt: Date.parse('2026-10-28T07:00:00Z') / 1000,
      nextAiCheckAt: Date.parse('2026-10-23T13:00:00Z') / 1000,
    })).detail ?? '';
    expect(d).toMatch(/Strategies reviewed 21 Oct\./);
    expect(d).toMatch(/reviewed once a week, next on 28 Oct\./);
    expect(d).toMatch(/Bids are checked every 48 hours, next on 23 Oct\./);
    expect(d).not.toMatch(/Last checked/);
  });

  it('is "getting ready" before the first plan exists', () => {
    expect(statusOf(input()).state).toBe('starting');
  });
});

describe('nextWeeklyCheck', () => {
  it('is in the future and at most a week away', () => {
    const now = 1_760_100_000;
    const next = nextWeeklyCheck('593', 'A1F83G8C2ARO7P', now);
    expect(next).toBeGreaterThan(now);
    expect(next - now).toBeLessThanOrEqual(8 * 86_400);
  });
});

describe('dailySummary', () => {
  const none = { campaigns: 0, ad_groups: 0, keywords: 0, product_ads: 0, other: 0 };
  const base = { up: 0, down: 0, low_imp_up: 0, rule_up: 0, rule_down: 0, budgets: 0, added: 0, blocked: 0, moved: 0, paused: none, resumed: 0 };
  it('reads like a sentence', () => {
    expect(dailySummary({ ...base, up: 12, down: 1, added: 4 }))
      .toBe('AI check raised 12 bids, lowered 1 bid. Bid Bison also added 4 keywords.');
    expect(dailySummary(base)).toBe('');
  });

  it('says what was paused (That Mouse, Dec 2026: "paused 21." named nothing)', () => {
    expect(dailySummary({ ...base, up: 44, down: 26, added: 2, blocked: 3, paused: { ...none, product_ads: 21 } }))
      .toBe('AI check raised 44 bids, lowered 26 bids. Bid Bison also added 2 keywords, blocked 3 search terms, paused 21 product ads.');
    expect(dailySummary({ ...base, paused: { ...none, campaigns: 1, keywords: 2 } }))
      .toBe('Bid Bison paused 1 campaign, 2 keywords.');
  });

  it('names where each bid count came from (That Mouse 3 Dec: 85 raised vs the check 18)', () => {
    // 3 Dec: 18 check raises + 67 low-impression raises, all by AI strategies.
    expect(dailySummary({ ...base, up: 18, down: 31, low_imp_up: 67, paused: { ...none, product_ads: 2 } }))
      .toBe('AI check raised 18 bids, lowered 31 bids. AI raised another 67 bids on keywords getting too few impressions. '
        + 'Bid Bison also paused 2 product ads.');
    expect(dailySummary({ ...base, low_imp_up: 1 })).toBe('AI raised 1 bid on keywords getting too few impressions.');
    expect(dailySummary({ ...base, up: 2, rule_up: 3, rule_down: 1 }))
      .toBe('AI check raised 2 bids. Rule Book rules raised 3 bids, lowered 1 bid.');
    expect(dailySummary({ ...base, paused: { ...none, campaigns: 1 } })).toBe('Bid Bison paused 1 campaign.');
  });

  it('says a move is a move, not a block of a term that does not sell', () => {
    expect(dailySummary({ ...base, moved: 1, blocked: 2 }))
      .toBe('Bid Bison moved 1 selling search term to manual campaigns, blocked 2 search terms.');
  });
});

describe('dayCountsOf', () => {
  it('counts a move once (as a move, not also as an added keyword) and splits pauses by kind', () => {
    // `added` comes from the SQL already without the moves' keyword rows (movedIntoSql).
    const c = dayCountsOf({
      added: '1', moved: '2', blocked: '1', paused_product_ads: '21', paused_keywords: '1', paused_all: '23', up: null,
    });
    expect(c.added).toBe(1);
    expect(c.moved).toBe(2);
    expect(c.paused).toEqual({ campaigns: 0, ad_groups: 0, keywords: 1, product_ads: 21, other: 1 });
    expect(c.up).toBe(0);
  });

  it('counts AI bids (Autopilot rows and AI strategy masters) apart from Rule Book rule bids', () => {
    const sql = dayCountsSql('ce', [7, 9]);
    expect(sql).toContain(`(ce.source = 'autopilot' OR (ce.source = 'rule' AND COALESCE(ce.source_id, 0) IN (7,9)))`);
    expect(sql).toMatch(/AS rule_up/);
    // Low-impression raises are their own count, out of both the check's and the Rule Book's.
    expect(sql).toContain(`COALESCE(ce.source_name, '') = 'AI raise for low impressions') AS low_imp_up`);
    expect(sql).toMatch(/AND NOT COALESCE\(ce\.source_name, ''\) = 'AI raise for low impressions'\) AS up/);
    expect(dayCountsOf({ low_imp_up: '67' }).low_imp_up).toBe(67);
    expect(dayCountsSql('ce')).toContain(`ce.source = 'autopilot'`);
    expect(dayCountsOf({ up: '18', down: '31', rule_up: '67' })).toMatchObject({ up: 18, down: 31, rule_up: 67, rule_down: 0 });
  });

  it('builds its blocked and moved columns from the one moved-term predicate', () => {
    const sql = dayCountsSql('ce');
    expect(sql).toContain(`NOT ${movedTermBlockSql('ce')}) AS blocked`);
    expect(sql).toContain(`AND ${movedTermBlockSql('ce')}) AS moved`);
    expect(sql).toMatch(/AS moved_at/);
    // A move's keyword rows (one per match type) are left out of "added", not subtracted.
    expect(sql).toContain(`AND NOT ${movedIntoSql('ce')}) AS added`);
    expect(sql).toMatch(/AS blocked_at/);
  });
});

describe('normalizeAsins / defaultBidLimits', () => {
  it('keeps only real ASINs, upper-cased and de-duplicated', () => {
    expect(normalizeAsins(['b0c1234567', 'B0C1234567', ' bad ', 'B0X'])).toEqual(['B0C1234567']);
    expect(normalizeAsins('nope')).toEqual([]);
  });

  it('uses three times the average click cost, never below ten floors', () => {
    expect(defaultBidLimits(0.8, { minBid: 0.02, decimals: 2 })).toEqual({ bid_floor: 0.02, bid_ceiling: 2.4 });
    expect(defaultBidLimits(null, { minBid: 0.02, decimals: 2 })).toEqual({ bid_floor: 0.02, bid_ceiling: 0.2 });
    expect(defaultBidLimits(null, { minBid: 2, decimals: 0 })).toEqual({ bid_floor: 2, bid_ceiling: 20 });
  });
});

describe('a circuit-breaker pause', () => {
  it('is told apart from a seller pause', async () => {
    const { isBreakerPause } = await import('../../utils/autopilot-guard.util.js');
    expect(isBreakerPause('Circuit breaker: Spend rose 79.6%')).toBe(true);
    expect(isBreakerPause('Day-parting circuit breaker: spend rose')).toBe(true);
    expect(isBreakerPause('Paused by user')).toBe(false);
    expect(isBreakerPause(null)).toBe(false);
  });

  it('tells the seller it starts again by itself, and why it stopped', () => {
    const st = statusOf(input({ settings: settings({ paused_at: 1_760_050_000, paused_reason: 'Circuit breaker: Spend rose 79.6% (2328.55 → 4181.68) while ACoS worsened 16.4% → 24.5%.' }) }));
    expect(st.state).toBe('paused');
    expect(st.detail).toMatch(/^Autopilot paused itself to protect your budget\. Spend rose 79\.6%/);
    expect(st.detail).toMatch(/starts again by itself once spend and ACoS have been back within limits for 3 days, at the earliest 7 days after it paused/);
    expect(st.detail).not.toMatch(/—/);
  });

  it('a seller pause still just says Resume', () => {
    expect(statusOf(input({ settings: settings({ paused_at: 1_760_050_000, paused_reason: 'Paused by user' }) })).detail).toBe('Press Resume to start it again.');
  });
});
