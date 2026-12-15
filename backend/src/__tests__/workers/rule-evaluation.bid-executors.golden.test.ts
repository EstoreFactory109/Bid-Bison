/**
 * Golden tests for the three bid executors (Sponsored Products, Brands, Display) driven through
 * runRuleEvaluation with a mocked tenant DB and a mocked Amazon client. Each scenario snapshots
 * EXACTLY what the run did:
 *  - every bid sent to Amazon, per client method, in order;
 *  - every DB write in order (adv_applied_rule_logs rows with all columns, bid_decisions,
 *    ai_check_runs, change_events, baselines...);
 *  - the executors' log lines (counters such as held_for_placements, skippedTheme...).
 *
 * The snapshots were taken BEFORE the executors were refactored into shared pieces, so any
 * change in behaviour (a bid, a log row, a reason, an order) fails here.
 *
 * Scenarios, for each ad type:
 *  - ai:        AI strategy, live: raise, raise held (too few clicks), cut on a selling keyword
 *               (cautious step), no-sale cut, waste cut, watching, rollback of a worse raise,
 *               measuring hold, the seller's own lower bid as ceiling, SP placement hold,
 *               target routing, SB theme skip, SB/SD no-bid skip, SD vCPM and Set-by-Amazon skip;
 *  - ai_dry:    the same, dry run;
 *  - holdout:   AI strategy with a 20% comparison group;
 *  - manual:    Rule Book rule, live: account max bid cap, floor and learned Amazon minimum,
 *               an Amazon refusal (SD: an optimization-rule refusal flags the ad group);
 *  - manual_dry: the same, dry run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
type AdType = 'SP' | 'SB' | 'SD';
type Mode = 'live' | 'dry_run';

const NOW = new Date('2026-11-16T12:00:00Z');
const nowSec = Math.floor(NOW.getTime() / 1000);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const r2 = (n: number) => Math.round(n * 100) / 100;

/** One keyword / target of a fixture. */
interface K {
  id: string; text?: string; match?: string; campaign?: string; adGroup?: string; bid?: number | null;
  clicks?: number; spend?: number; sales?: number; orders?: number;
}

interface Scenario {
  adType: AdType;
  ai: boolean;
  mode: Mode;
  subs: Row[];
  rows: K[];
  costTypes?: Row[];
  controlled?: Map<string, number>;
  maxBid?: number | null;
  learned?: Record<string, number>;
  placements?: Map<string, { top: number; rest: number; product: number }>;
  placementSpend?: Map<string, Partial<Record<'top' | 'rest' | 'product' | 'off', number>>>;
  prior?: Row[];
  windows?: Row[];
  manual?: Row[];
  holdoutPct: string;
  refuse?: Map<string, string>;
}

let scn: Scenario;
const writes: Array<{ sql: string; params: unknown[] }> = [];
const amazon: Array<{ method: string; payload: unknown }> = [];
const marked: unknown[] = [];

const AD_TYPE_NAME: Record<AdType, string> = { SP: 'SPONSORED_PRODUCTS', SB: 'SPONSORED_BRANDS', SD: 'SPONSORED_DISPLAY' };
const REPORT_TABLE: Record<AdType, string> = { SP: 'sp_targeting_report t', SB: 'sb_targeting_report t', SD: 'sd_targeting_report t' };
const campaignName = (c: string) => ({ c1: 'Camp One', c2: 'Camp Two', c3: 'Camp Three' } as Record<string, string>)[c] ?? c;

function reportRow(adType: AdType, k: K): Row {
  const clicks = k.clicks ?? 0, spend = k.spend ?? 0, sales = k.sales ?? 0, orders = k.orders ?? 0, impressions = 500;
  const m = {
    impressions, clicks, spend, sales, orders,
    acos: sales ? r2((spend / sales) * 100) : 0, roas: spend ? r2(sales / spend) : 0, cpc: clicks ? r2(spend / clicks) : 0,
    ctr: r2((clicks / impressions) * 100), cvr: clicks ? r2((orders / clicks) * 100) : 0,
  };
  const campaign = k.campaign ?? 'c1';
  const common = { campaign_id: campaign, campaign_name: campaignName(campaign), ad_group_id: k.adGroup ?? 'ag1', ad_group_name: `AG ${k.adGroup ?? 'ag1'}`, ...m };
  if (adType === 'SP') return { keyword_id: k.id, keyword: k.text ?? `kw ${k.id}`, match_type: k.match ?? 'EXACT', current_bid: k.bid ?? null, ...common };
  if (adType === 'SB') return { keyword_id: k.id, keyword: k.text ?? `kw ${k.id}`, match_type: k.match ?? 'BROAD', current_bid: null, ntb_orders: 0, ntb_order_share: 0, ...common };
  return { targeting_id: k.id, target_text: k.text ?? `asin="${k.id}"`, dpv: 3, cost_per_dpv: 0.3, ...common };
}

const query = async (sql: string, p: unknown[] = []): Promise<unknown> => {
  const s = norm(sql);
  if (/^(INSERT|UPDATE|DELETE|REPLACE)/.test(s)) {
    writes.push({ sql: s.slice(0, 90), params: p });
    return [{ insertId: 7, affectedRows: 1 }, []];
  }
  if (s.includes('FROM master_rule_data WHERE marketplace_id = ? AND deleted_at IS NULL AND id = ?')) {
    return [[{
      id: 1, name: 'Golden', rule_type: 'bid', rule_mode: scn.ai ? 'AI_STRATEGY' : null,
      description: JSON.stringify({ ad_type: AD_TYPE_NAME[scn.adType], target_acos: 25 }),
      campaign_list: '{"c1":"Camp One","c2":"Camp Two","c3":"Camp Three"}',
    }], []];
  }
  if (s.startsWith("SELECT id FROM master_rule_data WHERE marketplace_id = ? AND rule_mode = 'AI_STRATEGY'")) return [[{ id: 1 }], []];
  // The AI started on this account months ago: past its learning period.
  if (s.startsWith('SELECT MIN(created_at) AS at FROM ai_check_runs')) return [[{ at: Math.floor(NOW.getTime() / 1000) - 90 * 86_400 }], []];
  if (s.includes('FROM rule_management WHERE')) return [scn.subs, []];
  if (s.includes(`FROM ${REPORT_TABLE[scn.adType]}`)) return [scn.rows.map((k) => reportRow(scn.adType, k)), []];
  if (s.startsWith('SELECT keyword_id, MAX(keyword_bid) AS bid FROM all_targeting_list')) {
    return [scn.rows.filter((k) => k.bid != null).map((k) => ({ keyword_id: k.id, bid: k.bid })), []];
  }
  if (s.startsWith('SELECT campaign_id, MAX(cost_type) AS cost_type FROM all_campaign_list')) return [scn.costTypes ?? [], []];
  if (s.includes('LEFT(display_change_text, 20)')) return [scn.prior ?? [], []];
  // One query per change date, filtered to that date's ids (params: 8 dates, marketplace, ids..., from, to).
  if (s.includes('AS b_clicks') && s.includes('AS id,')) {
    const ids = new Set(p.slice(9, -2).map(String));
    return [(scn.windows ?? []).filter((w) => ids.has(String(w['id']))), []];
  }
  if (s.includes('FROM change_events') && s.includes("field = 'bid'")) return [scn.manual ?? [], []];
  if (s.includes(' AS s, SUM(') && s.includes('GROUP BY campaign_id')) return [[{ campaign_id: 'c1', s: 500, o: 10 }, { campaign_id: 'c2', s: 500, o: 10 }], []];
  if (s.includes(' AS s, SUM(')) return [[{ s: 1000, o: 20 }], []];
  return [[], []];
};
vi.mock('../../repositories/user.repository.js', () => ({ userRepository: { findById: async () => ({ created_at: 1_700_000_000 }) } }));
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: (s: string, p?: unknown[]) => query(s, p) }) }));
vi.mock('../../services/user-db-migration.service.js', () => ({
  aiCheckSchemaService: { ensureForTenant: async () => undefined },
  maxBidSchemaService: { ensureForTenant: async () => undefined },
}));

const answer = (method: string, idKey: 'keywordId' | 'targetId') => async (u: Array<Record<string, unknown>>) => {
  amazon.push({ method, payload: u });
  return u.map((x) => {
    const id = String(x[idKey]);
    const refused = scn.refuse?.get(id);
    return refused ? { code: 'INVALID_ARGUMENT', [idKey]: id, details: refused } : { code: 'SUCCESS', [idKey]: id };
  });
};
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class {
    bulkUpdateKeywordBids = answer('bulkUpdateKeywordBids', 'keywordId');
    bulkUpdateSpTargetBids = answer('bulkUpdateSpTargetBids', 'targetId');
    bulkUpdateSbKeywordBids = answer('bulkUpdateSbKeywordBids', 'keywordId');
    bulkUpdateSbTargetBids = answer('bulkUpdateSbTargetBids', 'targetId');
    bulkUpdateSdTargetBids = answer('bulkUpdateSdTargetBids', 'targetId');
  },
}));
vi.mock('../../repositories/max-bid.repository.js', () => ({
  maxBidResolver: async () => (adType: string, campaignId: string, adGroupId?: string) => {
    void adType; void campaignId; void adGroupId;
    return scn.maxBid ?? null;
  },
  learnedMinBids: async () => scn.learned ?? {},
}));
vi.mock('../../repositories/placement.repository.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../repositories/placement.repository.js')>()),
  placementRepository: {
    placementsOf: async () => scn.placements ?? new Map(),
    spendByPlacement: async () => scn.placementSpend ?? new Map(),
    // The AI's Top of Search tuning (services/placement-tuner.service.ts) finds nothing to change here.
    campaignMeta: async () => new Map(), statsByPlacement: async () => new Map(), lastTopChanges: async () => new Map(),
  },
}));
vi.mock('../../repositories/sd-bid-control.repository.js', () => ({
  sdBidControlRepository: {
    controlledAdGroups: async () => scn.controlled ?? new Map(),
    markControlled: async (...a: unknown[]) => { marked.push(a); },
  },
}));

const { runRuleEvaluation } = await import('../../workers/rule-evaluation.worker.js');
const { logger } = await import('../../utils/logger.js');

// ─── fixtures ───────────────────────────────────────────────────────────────────

const pctRule = (id: number, criteria: Row[], type: string, value: number, extra: Row = {}): Row => ({
  id, rule_type: 'bid', criteria: JSON.stringify(criteria), bid_change_type: type, bid_value: value, bid_value_type: 'PERCENTAGE',
  min_bid: null, max_bid: null, max_afford_bid: null, campaign_list: '{"c1":"Camp One","c2":"Camp Two","c3":"Camp Three"}',
  filtered_by: null, time_periods: '[]', ...extra,
});

const AI_TIERS: Row[] = [
  pctRule(11, [{ attribute: 'clicks', operator: '>=', value: 20 }, { attribute: 'unit_ordered', operator: '=', value: 0 }], 'DECREASE', 20, { max_bid: 1 }),
  pctRule(12, [{ attribute: 'acos', operator: '<', value: 18.75 }, { attribute: 'unit_ordered', operator: '>=', value: 2 }], 'INCREASE', 10),
  pctRule(13, [{ attribute: 'acos', operator: '>', value: 40 }, { attribute: 'unit_ordered', operator: '>=', value: 1 }], 'DECREASE', 15),
];

function aiRows(adType: AdType): K[] {
  const rows: K[] = [
    { id: 'raise', bid: 1, clicks: 60, spend: 7.8, sales: 120, orders: 8 },
    { id: 'raiseweak', bid: 1, clicks: 10, spend: 1, sales: 20, orders: 2 },
    { id: 'cut', bid: 1, clicks: 50, spend: 30, sales: 50, orders: 3 },
    { id: 'nosale', bid: 1, clicks: 30, spend: 20 },
    { id: 'waste', bid: 2.24, clicks: 12, spend: 19.05 },
    { id: 'young', bid: 1, clicks: 2, spend: 3 },
    { id: 'rb', bid: 1.2, clicks: 25, spend: 12, sales: 40, orders: 2 },
    // A raise judged worse that now sells at the target ACoS is kept (15 Dec 2026).
    { id: 'rbpays', bid: 1.2, clicks: 25, spend: 10, sales: 40, orders: 2 },
    { id: 'meas', bid: 0.9, clicks: 40, spend: 10, sales: 100, orders: 5 },
    { id: 'mcap', bid: 1, clicks: 60, spend: 7.8, sales: 120, orders: 8 },
    { id: 'plc', campaign: 'c2', adGroup: 'ag2', bid: 1, clicks: 30, spend: 20 },
    { id: 'plcraise', campaign: 'c2', adGroup: 'ag2', bid: 1, clicks: 60, spend: 7.8, sales: 120, orders: 8 },
  ];
  if (adType !== 'SD') rows.push({ id: 'tgt', match: 'TARGETING_EXPRESSION', bid: 1, clicks: 30, spend: 20 });
  if (adType === 'SB') {
    rows.push({ id: 'theme', match: 'THEME', bid: 1, clicks: 30, spend: 20 });
    rows.push({ id: 'nobid', bid: null, clicks: 30, spend: 20 });
    // SB video campaigns can bill per thousand impressions: never touched (16 Nov 2026).
    rows.push({ id: 'vcpm', campaign: 'c3', adGroup: 'ag3', bid: 1, clicks: 30, spend: 20 });
  }
  if (adType === 'SD') {
    rows.push({ id: 'vcpm', campaign: 'c3', adGroup: 'ag3', bid: 1, clicks: 30, spend: 20 });
    rows.push({ id: 'amzset', adGroup: 'agAmz', bid: 1, clicks: 30, spend: 20 });
    rows.push({ id: 'nobid', bid: null, clicks: 30, spend: 20 });
  }
  return rows;
}

const priorRow = (id: string, d: string, oldBid: number, newBid: number): Row => ({
  keyword_id: id, keyword_text: `kw ${id}`, match_type: 'EXACT', campaign_id: 'c1', campaign_name: 'Camp One', master_rule_id: 1,
  old_bid: oldBid, new_bid: newBid, txt: 'INCREASE 10%: $1.00', d,
});

function aiScenario(adType: AdType, mode: Mode): Scenario {
  return {
    adType, ai: true, mode, holdoutPct: '0', subs: AI_TIERS, rows: aiRows(adType),
    costTypes: [{ campaign_id: 'c3', cost_type: 'vcpm' }, { campaign_id: 'c1', cost_type: 'cpc' }],
    controlled: new Map([['agAmz', 0.5]]),
    placements: new Map([['c2', { top: 50, rest: 0, product: 0 }]]),
    prior: [priorRow('rb', '2026-11-01', 1, 1.2), priorRow('rbpays', '2026-11-01', 1, 1.2), priorRow('meas', '2026-11-13', 1, 0.9)],
    windows: [
      { id: 'rb', b_clicks: 40, b_spend: 10, b_sales: 100, b_orders: 5, a_clicks: 40, a_spend: 30, a_sales: 5, a_orders: 1 },
      { id: 'rbpays', b_clicks: 40, b_spend: 10, b_sales: 100, b_orders: 5, a_clicks: 40, a_spend: 30, a_sales: 5, a_orders: 1 },
      { id: 'meas', b_clicks: 10, b_spend: 3, b_sales: 20, b_orders: 1, a_clicks: 2, a_spend: 1, a_sales: 0, a_orders: 0 },
    ],
    manual: [{ entity_id: 'mcap', old_value: '1.5', new_value: '1', source: 'outside', created_at: nowSec - 2 * 86_400 }],
  };
}

function holdoutScenario(adType: AdType): Scenario {
  const rows: K[] = Array.from({ length: 15 }, (_, i) => ({ id: `h${String(i + 1).padStart(2, '0')}`, bid: 1, clicks: 30, spend: 20 }));
  return { adType, ai: true, mode: 'live', holdoutPct: '20', subs: [AI_TIERS[0]!], rows };
}

function manualScenario(adType: AdType, mode: Mode): Scenario {
  const fixed = (id: number, criteria: Row[], type: string, value: number, valueType: string): Row =>
    ({ ...pctRule(id, criteria, type, value), bid_value_type: valueType });
  return {
    adType, ai: false, mode, holdoutPct: '0',
    subs: [
      fixed(21, [{ attribute: 'clicks', operator: '>=', value: 20 }], 'INCREASE', 0.25, 'FIXED'),
      fixed(22, [{ attribute: 'clicks', operator: '<', value: 20 }], 'DECREASE', 50, 'PERCENTAGE'),
    ],
    rows: [
      { id: 'hi', bid: 1.5, clicks: 30, spend: 5, sales: 50, orders: 3 },
      { id: 'mid', bid: 0.5, clicks: 30, spend: 5, sales: 50, orders: 3 },
      { id: 'fail', adGroup: 'agFail', bid: 0.5, clicks: 30, spend: 5, sales: 50, orders: 3 },
      { id: 'low', bid: 0.15, clicks: 5, spend: 1 },
      { id: 'tiny', bid: 0.05, clicks: 5, spend: 1 },
      ...(adType !== 'SD' ? [{ id: 'tgtm', match: 'TARGETING_EXPRESSION', bid: 0.5, clicks: 30, spend: 5, sales: 50, orders: 3 }] : []),
    ],
    maxBid: 1.2,
    learned: { SP: 0.1, SB: 0.12, SD: 0.11 },
    refuse: new Map([['fail', adType === 'SD'
      ? 'Cannot update bid for this targeting clause when the ad group has an enabled optimization rule.'
      : 'Bid is above the allowed maximum']]),
  };
}

// ─── capture ────────────────────────────────────────────────────────────────────

const LOG_COLUMNS = [
  'date', 'rule_type', 'rule_id', 'master_rule_id', 'advertising_type',
  'campaign_id', 'campaign_name', 'ad_group_id', 'ad_group_name',
  'keyword_id', 'keyword_text', 'match_type', 'target_id', 'target_text', 'asin',
  'old_bid', 'new_bid', 'old_budget', 'new_budget', 'display_change_text', 'remark', 'marketplace_id', 'status',
];

async function run(s: Scenario) {
  scn = s;
  process.env['AI_HOLDOUT_PCT'] = s.holdoutPct;
  await runRuleEvaluation({ userId: '192', dbName: 'esf_db_golden', marketplaceId: 'ATVPDKIKX0DER', mode: s.mode, masterRuleId: 1 } as never);
  const lines = (['info', 'warn', 'error'] as const).flatMap((lvl) =>
    vi.mocked(logger[lvl]).mock.calls.map((c) => `${lvl}: ${String(c[0])}`))
    .filter((l) => /rule-eval|ai-check/.test(l));
  return {
    amazon: [...amazon],
    logs: writes.filter((w) => w.sql.startsWith('INSERT INTO adv_applied_rule_logs'))
      .map((w) => Object.fromEntries(LOG_COLUMNS.map((c, i) => [c, w.params[i]]))),
    writes: writes.filter((w) => !w.sql.startsWith('INSERT INTO adv_applied_rule_logs')),
    marked: [...marked],
    lines,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  writes.length = 0;
  amazon.length = 0;
  marked.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  delete process.env['AI_HOLDOUT_PCT'];
});

const sentIds = (r: Awaited<ReturnType<typeof run>>) =>
  r.amazon.flatMap((a) => (a.payload as Array<Record<string, unknown>>).map((u) => String(u['keywordId'] ?? u['targetId'])));

describe.each(['SP', 'SB', 'SD'] as const)('%s bid executor, golden', (adType) => {
  it('AI strategy, live', async () => {
    const r = await run(aiScenario(adType, 'live'));
    const sent = sentIds(r);
    // The scenario really covers what it says (the snapshot then pins the exact values).
    expect(sent).toEqual(expect.arrayContaining(['raise', 'nosale', 'waste', 'rb']));
    expect(sent).not.toContain('meas');
    expect(sent).not.toContain('young');
    expect(sent).not.toContain('rbpays');
    expect(r.logs.find((l) => l['keyword_id'] === 'rb')?.['display_change_text']).toMatch(/^Rolled back/);
    if (adType === 'SB') { expect(sent).not.toContain('theme'); expect(sent).not.toContain('vcpm'); }
    if (adType === 'SD') { expect(sent).not.toContain('vcpm'); expect(sent).not.toContain('amzset'); }
    if (adType !== 'SD') expect(r.amazon.some((a) => /Target/.test(a.method))).toBe(true);
    expect(r).toMatchSnapshot();
  });

  it('AI strategy, dry run', async () => {
    const r = await run(aiScenario(adType, 'dry_run'));
    expect(r.amazon).toEqual([]);
    expect(r).toMatchSnapshot();
  });

  it('AI strategy with a comparison group', async () => {
    const r = await run(holdoutScenario(adType));
    expect(r.writes.some((w) => w.sql.startsWith('INSERT INTO bid_decisions'))).toBe(true);
    expect(sentIds(r).length).toBeLessThan(15);
    expect(r).toMatchSnapshot();
  });

  it('Rule Book rule, live', async () => {
    const r = await run(manualScenario(adType, 'live'));
    expect(r.logs.some((l) => l['status'] === 'failed')).toBe(true);
    // A cut never sends a bid above the live one (SB sent 0.05 -> 0.12 before 16 Nov 2026).
    for (const l of r.logs) {
      if (/DECREASE/.test(String(l['display_change_text'] ?? '')) && l['old_bid'] != null && l['new_bid'] != null) {
        expect(Number(l['new_bid'])).toBeLessThanOrEqual(Number(l['old_bid']));
      }
    }
    expect(r).toMatchSnapshot();
  });

  it('Rule Book rule, dry run', async () => {
    const r = await run(manualScenario(adType, 'dry_run'));
    expect(r.amazon).toEqual([]);
    expect(r).toMatchSnapshot();
  });
});
