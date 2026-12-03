/**
 * Today's budgets (Aakaar list #33-35): which enabled campaigns are out of budget, will run out
 * before the marketplace's day ends, or are near it, from Amazon's live budget usage; and which
 * portfolios with a budget cap are near it (report spend so far this month or date range, plus
 * today's live spend). A read: nothing is changed on Amazon.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { flattenBuckets } from './autopilot.service.js';
import { TIMEZONE_BY_MARKETPLACE } from '../utils/marketplace.data.js';
import { ymdInZone, zoneMidnightMs } from '../utils/zone-time.util.js';
import { addDays } from '../utils/time.util.js';
import { round2 } from '../utils/number.util.js';
import { budgetPace, NEAR_BUDGET_PCT, type Pace, type PaceLevel } from '../utils/budget-pace.util.js';
import { logger } from '../utils/logger.js';

export type BudgetAdType = 'SP' | 'SB' | 'SD';

const AD_TYPE_NAME: Record<BudgetAdType, string> = { SP: 'SPONSORED_PRODUCTS', SB: 'SPONSORED_BRANDS', SD: 'SPONSORED_DISPLAY' };
const LEVEL_ORDER: Record<PaceLevel, number> = { out: 0, will_run_out: 1, near: 2, ok: 3, idle: 4 };

export interface CampaignBudgetToday extends Pace {
  campaign_id: string;
  campaign_name: string;
  ad_type: BudgetAdType;
  budget: number;
  portfolio_id: string | null;
}

export interface PortfolioBudget {
  portfolio_id: string;
  name: string;
  policy: 'MONTHLY_RECURRING' | 'DATE_RANGE';
  cap: number;
  period_from: string;
  /** Report spend from period_from through the newest report day, plus today's live spend. */
  spent: number;
  used_pct: number;
  level: 'out' | 'near' | 'ok';
}

export interface BudgetTodayResult {
  local_date: string;
  time_zone: string;
  day_gone_pct: number;
  counts: Record<PaceLevel, number>;
  campaigns: CampaignBudgetToday[];
  total_matching: number;
  portfolios: PortfolioBudget[];
  /** Ad types Amazon could not answer for (the whole type) and campaigns it skipped. */
  unavailable: Array<{ ad_type: BudgetAdType; reason: string }>;
  not_answered: number;
}

/** A portfolio date as YYYY-MM-DD (stored as YYYY-MM-DD or YYYYMMDD), else null. */
function portfolioDate(v: unknown): string | null {
  const s = String(v ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return null;
}

/** Report spend per campaign from `from` through `to` (YYYY-MM-DD), or an empty map when `from` > `to`. */
async function spendByCampaign(dbName: string, marketplaceId: string, from: string, to: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (from > to) return out;
  const snap = await advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, from, to);
  for (const [id, e] of flattenBuckets(snap as never)) out.set(id, e.kpi.spend);
  return out;
}

/** Portfolios with a monthly or date-range cap, measured against their own campaigns' spend. */
async function portfolioBudgets(
  dbName: string, marketplaceId: string, today: string, todaySpend: Map<string, number>,
): Promise<PortfolioBudget[]> {
  const pool = getTenantPool(dbName);
  const [pRows] = await pool.query<RowDataPacket[]>(
    // One row per portfolio: some tenants hold the same portfolio twice.
    `SELECT portfolio_id, MAX(name) AS name, MAX(policy) AS policy, MAX(amount) AS amount, MAX(start_date) AS start_date, MAX(end_date) AS end_date
       FROM campaign_portfolios
      WHERE marketplace_id = ? AND UPPER(state) = 'ENABLED' AND amount > 0 AND policy IN ('MONTHLY_RECURRING', 'DATE_RANGE')
      GROUP BY portfolio_id`,
    [marketplaceId],
  );
  if (!pRows.length) return [];
  const [cRows] = await pool.query<RowDataPacket[]>(
    `SELECT campaign_id, portfolio_id FROM all_campaign_list WHERE marketplace_id = ? AND portfolio_id IS NOT NULL AND portfolio_id <> ''`,
    [marketplaceId],
  );
  const byPortfolio = new Map<string, string[]>();
  for (const r of cRows) {
    const k = String(r['portfolio_id']);
    byPortfolio.set(k, [...(byPortfolio.get(k) ?? []), String(r['campaign_id'])]);
  }

  const yesterday = addDays(today, -1);
  const spendCache = new Map<string, Promise<Map<string, number>>>();
  const spendFrom = (from: string) => {
    if (!spendCache.has(from)) spendCache.set(from, spendByCampaign(dbName, marketplaceId, from, yesterday));
    return spendCache.get(from)!;
  };

  const out: PortfolioBudget[] = [];
  for (const p of pRows) {
    const policy = String(p['policy']) as PortfolioBudget['policy'];
    const start = policy === 'MONTHLY_RECURRING' ? `${today.slice(0, 8)}01` : portfolioDate(p['start_date']);
    const end = portfolioDate(p['end_date']);
    if (!start || start > today || (end && end < today)) continue; // a date range not running today
    const ids = byPortfolio.get(String(p['portfolio_id'])) ?? [];
    const reported = await spendFrom(start);
    const spent = ids.reduce((t, id) => t + (reported.get(id) ?? 0) + (todaySpend.get(id) ?? 0), 0);
    const cap = Number(p['amount']);
    const used = cap > 0 ? (spent / cap) * 100 : 0;
    out.push({
      portfolio_id: String(p['portfolio_id']), name: String(p['name'] ?? p['portfolio_id']), policy, cap: round2(cap),
      period_from: start, spent: round2(spent), used_pct: round2(used),
      level: used >= 100 ? 'out' : used >= NEAR_BUDGET_PCT ? 'near' : 'ok',
    });
  }
  return out.sort((a, b) => b.used_pct - a.used_pct);
}

/**
 * Live budget pace of the enabled campaigns (Amazon's usage %, against the share of the local day
 * gone) and the capped portfolios. `levels` keeps only those levels; paging is on the sorted list.
 */
export async function budgetToday(
  dbName: string, marketplaceId: string,
  opts: { adTypes?: BudgetAdType[]; levels?: PaceLevel[]; limit: number; offset: number; nowMs?: number },
): Promise<BudgetTodayResult> {
  const now = opts.nowMs ?? Date.now();
  const tz = TIMEZONE_BY_MARKETPLACE[marketplaceId] ?? 'UTC';
  const today = ymdInZone(now, tz);
  const dayStart = zoneMidnightMs(today, tz);
  const dayEnd = zoneMidnightMs(addDays(today, 1), tz);
  const adTypes = opts.adTypes?.length ? opts.adTypes : (['SP', 'SB', 'SD'] as BudgetAdType[]);

  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT campaign_id, MAX(campaign_name) AS campaign_name, MAX(ad_type) AS ad_type, MAX(budget_amount) AS budget_amount, MAX(portfolio_id) AS portfolio_id
       FROM all_campaign_list
      WHERE marketplace_id = ? AND UPPER(state) = 'ENABLED' AND ad_type IN (?)
      GROUP BY campaign_id`,
    [marketplaceId, adTypes.map((t) => AD_TYPE_NAME[t])],
  );
  const meta = new Map(rows.map((r) => [String(r['campaign_id']), r]));
  const client = new AmazonAdvertisingClient(dbName, marketplaceId);
  const unavailable: BudgetTodayResult['unavailable'] = [];
  let notAnswered = 0;
  const campaigns: CampaignBudgetToday[] = [];

  await Promise.all(adTypes.map(async (t) => {
    const ids = rows.filter((r) => r['ad_type'] === AD_TYPE_NAME[t]).map((r) => String(r['campaign_id']));
    if (!ids.length) return;
    try {
      const { usage, errors } = await client.getBudgetUsage(t, ids);
      notAnswered += errors.length;
      for (const u of usage) {
        const m = meta.get(u.campaignId);
        const budget = u.budget > 0 ? u.budget : Number(m?.['budget_amount'] ?? 0);
        campaigns.push({
          campaign_id: u.campaignId, campaign_name: String(m?.['campaign_name'] ?? u.campaignId), ad_type: t, budget: round2(budget),
          portfolio_id: m?.['portfolio_id'] ? String(m['portfolio_id']) : null,
          ...budgetPace(budget, u.usedPct, now, dayStart, dayEnd),
        });
      }
    } catch (err) {
      logger.warn('budget-today: budget usage read failed', { dbName, marketplaceId, adType: t, error: (err as Error).message });
      unavailable.push({ ad_type: t, reason: 'Amazon did not answer the budget usage request' });
    }
  }));

  const todaySpend = new Map(campaigns.map((c) => [c.campaign_id, c.spent]));
  const portfolios = await portfolioBudgets(dbName, marketplaceId, today, todaySpend).catch((err: Error) => {
    logger.warn('budget-today: portfolio budgets failed', { dbName, marketplaceId, error: err.message });
    return [] as PortfolioBudget[];
  });

  const counts: Record<PaceLevel, number> = { out: 0, will_run_out: 0, near: 0, ok: 0, idle: 0 };
  for (const c of campaigns) counts[c.level] += 1;
  const shown = (opts.levels?.length ? campaigns.filter((c) => opts.levels!.includes(c.level)) : campaigns)
    .sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || b.used_pct - a.used_pct || a.campaign_id.localeCompare(b.campaign_id));

  return {
    local_date: today, time_zone: tz, day_gone_pct: round2(Math.min(100, Math.max(0, ((now - dayStart) / (dayEnd - dayStart)) * 100))),
    counts, campaigns: shown.slice(opts.offset, opts.offset + opts.limit), total_matching: shown.length,
    portfolios, unavailable, not_answered: notAnswered,
  };
}
