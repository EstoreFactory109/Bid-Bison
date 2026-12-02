/**
 * Autopilot's harvesting results, as the page and the AI scoreboard read them.
 *
 * Found on That Mouse (Nov 2026): Autopilot's harvest rule had blocked 79 search terms and
 * added nothing, yet the page showed
 *  - "Wasted spend stopped £2,821": blocks were grouped by term text only and the search-term
 *    cost was summed over EVERY campaign, including ones where the term sells (~£194 real);
 *  - negative ASIN blocks and harvested product targets were left out entirely;
 *  - "79 keywords added" on the harvesting card (every success row counted as an addition);
 *  - "New keywords found: Nothing yet" with no reason, while every winner sold in an
 *    automatic campaign, where nothing can be added.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'mysql2/promise';

const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query })) }));
vi.mock('../../services/change-history.service.js', () => ({
  changeHistoryService: { getPerformance: vi.fn(async () => null) },
}));
const createKeywords = vi.fn();
const createSpAsinTargets = vi.fn();
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: vi.fn(() => ({ createKeywords, createSpAsinTargets })),
}));

const { autopilotInsightsService, wastedSpend } = await import('../../services/autopilot-insights.service.js');
const { autopilotRepository } = await import('../../repositories/autopilot.repository.js');
const { executeHarvestRule, noteNoHarvestDestination } = await import('../../workers/keyword-harvesting.worker.js');
const { negateLogSql, noDestinationMessage, HARVEST_NO_DESTINATION_KIND, movedTermBlockSql } = await import('../../utils/harvest-log.util.js');

const DB = 'esf_db_test';
const MKT = 'A1F83G8C2ARO7P';
const rows = (r: unknown[]) => [r, []];
const now = () => Math.floor(Date.now() / 1000);

interface Fixture {
  blocks?: Array<{ term: string; campaign_id: string; at: number }>;
  spent?: Array<{ term: string; campaign_id: string; spent: number; sold: number }>;
  added?: Array<{ entity_id: string; at: number }>;
  salesSince?: { sales: number; orders: number };
  events?: Array<{ kind: string; created_at: number; detail: string | null }>;
}

function route(f: Fixture) {
  query.mockImplementation(async (sql: string) => {
    const s = String(sql);
    if (s.includes('FROM change_events') && s.includes("'negative_keyword','negative_target'")) return rows(f.blocks ?? []);
    if (s.includes('JOIN sp_search_term_report')) return rows(f.spent ?? []);
    if (s.includes('FROM change_events') && s.includes("'keyword','target'")) return rows(f.added ?? []);
    if (s.includes('FROM sp_targeting_report')) return rows([f.salesSince ?? { sales: 0, orders: 0 }]);
    if (s.includes('FROM autopilot_events')) return rows(f.events ?? []);
    return rows([]);
  });
}
const sqlOf = (needle: string): { sql: string; params: unknown[] } => {
  const call = query.mock.calls.find(([sql]) => String(sql).includes(needle));
  return { sql: String(call?.[0] ?? ''), params: (call?.[1] ?? []) as unknown[] };
};

beforeEach(() => {
  vi.clearAllMocks();
  query.mockReset();
});

describe('outcomes: wasted spend stopped', () => {
  it('counts a term blocked in one campaign only there, never where it sells', async () => {
    const at = now() - 2 * 86_400;
    route({
      // "mouse mat" blocked in the auto campaign A only; it also runs (and sells) in B.
      blocks: [{ term: 'mouse mat', campaign_id: 'A', at }],
      // The report read is per term AND campaign: B's sales never reach this row.
      spent: [{ term: 'mouse mat', campaign_id: 'A', spent: 12.5, sold: 0 }],
    });
    const o = await autopilotInsightsService.outcomes(DB, MKT);
    expect(o.wasted_spend_stopped).toEqual({ amount: 12.5, terms: 1 });

    const { sql, params } = sqlOf('JOIN sp_search_term_report');
    expect(sql).toMatch(/s\.campaign_id = x\.c/);
    // Accent-sensitive: "pokémon" and "pokemon" are two searches.
    expect(sql).toContain('CAST(LOWER(s.search_term) AS BINARY) = CAST(LOWER(x.t) AS BINARY)');
    expect(sql).toMatch(/s\.report_date >= DATE_SUB\(x\.d, INTERVAL 30 DAY\) AND s\.report_date < x\.d/);
    expect(params.slice(0, 2)).toEqual(['mouse mat', 'A']);
  });

  it('leaves out a campaign where the blocked term made a sale before the block', async () => {
    route({
      blocks: [
        { term: 'mouse mat', campaign_id: 'A', at: now() - 86_400 },
        { term: 'mouse mat', campaign_id: 'B', at: now() - 86_400 },
      ],
      spent: [
        { term: 'mouse mat', campaign_id: 'A', spent: 10, sold: 0 },
        { term: 'mouse mat', campaign_id: 'B', spent: 900, sold: 2400 },
      ],
    });
    const o = await autopilotInsightsService.outcomes(DB, MKT);
    // One search term, blocked in two campaigns; only the non-selling one is waste.
    expect(o.wasted_spend_stopped).toEqual({ amount: 10, terms: 1 });
  });

  it('includes negative ASIN blocks', async () => {
    route({
      blocks: [{ term: 'b0abcdef12', campaign_id: 'A', at: now() - 86_400 }],
      spent: [{ term: 'b0abcdef12', campaign_id: 'A', spent: 4.2, sold: 0 }],
    });
    const o = await autopilotInsightsService.outcomes(DB, MKT);
    expect(o.wasted_spend_stopped).toEqual({ amount: 4.2, terms: 1 });
    expect(sqlOf("'negative_keyword','negative_target'").sql).toContain('GROUP BY CAST(LOWER(ce.entity_label) AS BINARY), ce.campaign_id');
  });

  it('leaves out terms MOVED to a manual campaign: they were selling (That Mouse, Dec 2026)', async () => {
    route({});
    await autopilotInsightsService.outcomes(DB, MKT);
    expect(sqlOf("'negative_keyword','negative_target'").sql).toContain(`AND NOT ${movedTermBlockSql('ce')}`);
  });

  it('wastedSpend ignores rows that sold and unreadable figures', () => {
    expect(wastedSpend([
      { spent: '3.5', sold: '0' }, { spent: 7, sold: 1 }, { spent: 'x', sold: 0 }, { spent: 1.5 },
    ])).toBe(5);
  });
});

describe('outcomes: new keywords found', () => {
  it('counts harvested product targets with keywords, and their sales since', async () => {
    route({
      added: [{ entity_id: 'kw1', at: now() - 5 * 86_400 }, { entity_id: 'tg1', at: now() - 3 * 86_400 }],
      salesSince: { sales: 88.4, orders: 3 },
    });
    const o = await autopilotInsightsService.outcomes(DB, MKT);
    expect(o.keywords_found).toEqual({ count: 2, sales_since: 88.4, orders_since: 3, blocked_reason: null });
    expect(sqlOf('FROM sp_targeting_report').params).toEqual(expect.arrayContaining(['kw1', 'tg1']));
  });

  it('says why nothing was added when winners sold only in automatic campaigns', async () => {
    route({
      events: [{ kind: HARVEST_NO_DESTINATION_KIND, created_at: now() - 3600, detail: JSON.stringify({ terms: 6 }) }],
    });
    const o = await autopilotInsightsService.outcomes(DB, MKT);
    expect(o.keywords_found.blocked_reason).toBe(noDestinationMessage(6));
    expect(o.keywords_found.blocked_reason).not.toContain('—');
  });

  it('drops a reason older than a week', async () => {
    route({
      events: [{ kind: HARVEST_NO_DESTINATION_KIND, created_at: now() - 8 * 86_400, detail: JSON.stringify({ terms: 6 }) }],
    });
    const o = await autopilotInsightsService.outcomes(DB, MKT);
    expect(o.keywords_found.blocked_reason).toBeNull();
  });
});

describe('getAutomationSummary: blocks are not "keywords added"', () => {
  it('splits success rows into harvested and blocked with the shared predicate', async () => {
    query.mockImplementation(async (sql: string, params?: unknown[]) => {
      const s = String(sql);
      if (s.includes('FROM master_rule_data') && params?.[0] === 'search_term') return rows([{ id: 9, rule_status: 'ACTIVE' }]);
      if (s.includes('FROM adv_applied_rule_logs')) {
        return rows([
          { status: 'success', negate: 1, n: 79, last: 200 },
          { status: 'success', negate: 0, n: 2, last: 150 },
          { status: 'failed', negate: 0, n: 4, last: 100 },
          { status: 'dry_run', negate: 1, n: 5, last: 50 },
        ]);
      }
      return rows([]);
    });
    const s = await autopilotRepository.getAutomationSummary(DB, MKT);
    expect(s.harvest).toEqual({
      id: 9, status: 'ACTIVE', applied: 81, harvested: 2, blocked: 79, previewed: 5, lastRun: 200,
    });
    expect(sqlOf('FROM adv_applied_rule_logs').sql).toContain(negateLogSql());
  });
});

describe('the no-destination diary line', () => {
  const inserts = () => query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO autopilot_events'));

  it('is written once when winners had nowhere to go', async () => {
    route({ events: [] });
    await noteNoHarvestDestination(DB, MKT, { harvested: 0, skippedAutoTerms: 3 });
    expect(inserts()).toHaveLength(1);
    const params = inserts()[0]![1] as unknown[];
    expect(params[0]).toBe(MKT);
    expect(params[1]).toBe(HARVEST_NO_DESTINATION_KIND);
    expect(params[2]).toBe('3 search terms sold well in automatic campaigns, but there is no manual campaign for those products to add them to.');
    expect(JSON.parse(String(params[3]))).toEqual({ terms: 3, harvested: 0 });
  });

  it('is not written twice on the same day', async () => {
    route({ events: [{ kind: HARVEST_NO_DESTINATION_KIND, created_at: now(), detail: null }] });
    await noteNoHarvestDestination(DB, MKT, { harvested: 0, skippedAutoTerms: 3 });
    expect(inserts()).toHaveLength(0);
  });

  it('is written again on a later day', async () => {
    route({ events: [{ kind: HARVEST_NO_DESTINATION_KIND, created_at: now() - 2 * 86_400, detail: null }] });
    await noteNoHarvestDestination(DB, MKT, { harvested: 0, skippedAutoTerms: 1 });
    expect(inserts()).toHaveLength(1);
  });

  it('is written when some winners were added and others had nowhere to go', async () => {
    route({ events: [] });
    await noteNoHarvestDestination(DB, MKT, { harvested: 2, skippedAutoTerms: 3 });
    expect(inserts()).toHaveLength(1);
    expect(JSON.parse(String((inserts()[0]![1] as unknown[])[3]))).toEqual({ terms: 3, harvested: 2 });
  });

  it('is not written when nothing was skipped', async () => {
    route({ events: [] });
    await noteNoHarvestDestination(DB, MKT, { harvested: 0, skippedAutoTerms: 0 });
    expect(query).not.toHaveBeenCalled();
  });

  it('never throws when the diary cannot be read', async () => {
    query.mockRejectedValue(new Error('db down'));
    await expect(noteNoHarvestDestination(DB, MKT, { harvested: 0, skippedAutoTerms: 2 })).resolves.toBeUndefined();
  });
});

describe('executeHarvestRule reports winners skipped in automatic campaigns', () => {
  it('returns them, and sends nothing to Amazon', async () => {
    const term = (search_term: string) => ({
      search_term, campaign_id: 'auto1', campaign_name: 'Auto', ad_group_id: 'ag1', ad_group_name: 'AG',
      impressions: 500, clicks: 20, spend: 10, sales: 60, orders: 3, acos: 16.67, roas: 6, cpc: 0.5, ctr: 4, cvr: 15,
    });
    const poolQuery = vi.fn(async (sql: string) => {
      const s = String(sql);
      if (s.includes('FROM sp_search_term_report')) return rows([term('mouse mat'), term('B0ABCDEF12'), term('Mouse  Mat')]);
      if (s.includes('FROM all_campaign_list')) return rows([{ campaign_id: 'auto1', targeting_settings: 'AUTO' }]);
      return rows([]);
    });
    const run = await executeHarvestRule(
      { query: poolQuery } as unknown as Pool,
      { userId: '1', dbName: DB, marketplaceId: MKT, mode: 'live' } as never,
      9,
      {
        id: 7,
        criteria: JSON.stringify([{ attribute: 'unit_ordered', operator: '>=', value: '2' }]),
        campaign_list: JSON.stringify({ auto1: 'Auto' }),
      },
      '2026-10-01', '2026-10-30',
    );
    expect(run.harvested).toBe(0);
    // "mouse mat" twice (case and spacing) is one term.
    expect([...run.skippedAutoTerms].sort()).toEqual(['b0abcdef12', 'mouse mat']);
    expect(createKeywords).not.toHaveBeenCalled();
    expect(createSpAsinTargets).not.toHaveBeenCalled();
  });
});
