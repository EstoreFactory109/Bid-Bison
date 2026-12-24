/**
 * ai-weekly-digest.service.ts
 *
 * The weekly email for accounts the AI is actually running.
 *
 * A seller who has handed bid management over is asking a question the ordinary weekly report
 * does not answer. That one is their own Amazon numbers — what is there, whatever caused it.
 * This is what the automation did about them, and whether it was worth it. Accounts running
 * the automation get BOTH, chosen by `isOnAiAutomation` below; everyone else gets the
 * ordinary report alone.
 *
 * Built on `automation_change_summary`, which the nightly rollup already maintains, rather
 * than on a fresh pass over the logs. Three reasons: the summaries survive the sixty-day log
 * purge, they are already grouped the way this email reads, and an email that disagreed with
 * the History screen about the same week would be worse than no email.
 *
 * WHAT IT WILL NOT CLAIM. Sales growth appears only when sales actually grew; there is no
 * "sales fell 4%" line, and no line at all in a flat week. That is not spin — the email is a
 * report of what the automation did, and a market that moved against the seller is not
 * something it did. Attributing the good weeks and staying silent on the bad ones would be;
 * so the figure, when shown, says it is the account's total against the previous week, not
 * the automation's doing.
 *
 * UNITS: money is the MARKETPLACE'S currency, never converted. ACoS is a percent.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import {
  changeHistoryRepository,
  weekEndOf,
  weekStartOf,
} from '../repositories/change-history.repository.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { currencySymbolFor, marketplaceNameOf } from '../utils/marketplace.data.js';
import { logger } from '../utils/logger.js';
import { ymd } from '../utils/time.util.js';
import { HARVEST_CAMPAIGN_CREATED_KIND } from '../utils/harvest-campaign.util.js';
import { autopilotApprovalService } from './autopilot-approval.service.js';
import { whileWaitingText } from '../utils/autopilot-approval.util.js';

/** How far back a negated term's wasted spend is counted. */
const WASTE_LOOKBACK_DAYS = 30;

/** Most negated terms named individually; the rest are counted. */
const MAX_NAMED_TERMS = 5;

export interface AiWeeklyDigest {
  marketplace_id: string;
  marketplace_name: string;
  currency: string;
  week_start: string;
  week_end: string;

  /** Headline counts — the "what changed this week" summary. */
  bid_changes: number;
  bids_raised: number;
  bids_lowered: number;
  campaigns_touched: number;
  strategies_running: number;

  keywords_added: number;
  keywords_negated: number;
  /** What the negated terms had spent, with nothing to show for it, before being blocked. */
  wasted_spend_blocked: number;
  /** A few of them by name, so the number is checkable rather than asserted. */
  blocked_terms: Array<{ term: string; spend: number; clicks: number }>;

  products_paused: number;
  products_resumed: number;

  /** Harvest campaigns Autopilot created this week (AUTOPILOT_HARVEST_CAMPAIGNS), from its diary. */
  harvest_campaigns: Array<{ name: string; budget: number; keywords: number }>;

  /** Only populated when sales actually grew. Null otherwise — see the note above. */
  sales_growth: { this_week: number; last_week: number; pct: number } | null;
  acos: { this_week: number | null; last_week: number | null } | null;

  /** An Ask me first plan waiting for the seller's OK (campaign count, null = unknown); null = none. */
  /** Ask me first: the plan waiting, and what Autopilot does meanwhile (whileWaitingText). */
  approval_waiting: { campaigns: number | null; meanwhile: string } | null;
}

export const aiWeeklyDigestService = {
  /**
   * Whether this account should get the AI email instead of the ordinary one.
   *
   * "On AI automation" means Autopilot is switched on AND not paused for at least one
   * marketplace. Deliberately NOT "has an AI strategy": a seller can apply one by hand from
   * the AI Strategies page without ever handing over bid management, and sending them a
   * report about automation they did not switch on would be the product talking about itself.
   */
  async isOnAiAutomation(dbName: string): Promise<boolean> {
    const settings = await autopilotRepository.listSettings(dbName).catch(() => []);
    return settings.some((s) => s.mode !== 'off' && !s.paused_at);
  },

  /** The marketplaces to report on — the ones actually running. */
  async activeMarketplaces(dbName: string): Promise<string[]> {
    const settings = await autopilotRepository.listSettings(dbName).catch(() => []);
    return settings.filter((s) => s.mode !== 'off' && !s.paused_at).map((s) => s.marketplace_id);
  },

  /**
   * Builds one marketplace's digest for the week that just ended.
   *
   * Returns null when the week holds nothing worth sending. A weekly email that arrives every
   * week saying "0 changes" trains the seller to delete it unopened, and then the one that
   * matters goes with it.
   */
  async build(dbName: string, marketplaceId: string, now = new Date()): Promise<AiWeeklyDigest | null> {
    // The week that ENDED, not the one in progress: a digest of three days reads as the tool
    // having gone quiet.
    const lastWeekStart = shiftWeek(weekStartOf(ymd(now)), -1);
    const lastWeekEnd = weekEndOf(lastWeekStart);

    // Rolled up first, so a week whose nightly pass has not run yet is still reported rather
    // than arriving empty.
    await changeHistoryRepository.rollupWeek(dbName, marketplaceId, lastWeekStart).catch(() => 0);

    /**
     * Only rules Autopilot wrote itself are counted.
     *
     * The History screen deliberately shows everything — every rule is named there, and the
     * seller's own "Summer push" sits beside ours with its own line. This email has no such
     * breakdown: it gives one total under the heading "what your automation did". Summing a
     * seller's hand-made rules into that would credit us for their work, which is the kind of
     * claim that is believed until the day they check it.
     *
     * `applied_master_ids` is the ownership record, written when a plan stages its strategies
     * and its harvesting rule. `rule_mode = 'AI_STRATEGY'` cannot serve: the manual AI
     * Strategies page writes the same marker for a strategy a seller applied by hand.
     */
    const owned = await autopilotRepository.listOwnMasterIds(dbName, marketplaceId).catch(() => new Set<number>());
    const automationEarly = await autopilotRepository.getAutomationSummary(dbName, marketplaceId).catch(() => null);
    // The stock rule predates any plan — it is written at onboarding — so it is not in
    // applied_master_ids. It is still ours: nothing else creates a rule by that name.
    // Only Autopilot's own stock rule is its work; a seller's rule shown on the card is theirs.
    if (automationEarly?.stock?.id && automationEarly.stock.owned) owned.add(automationEarly.stock.id);

    const features = await Promise.all(
      (['bid', 'harvesting', 'stock'] as const).map(async (feature) => {
        const { rows } = await changeHistoryRepository
          .listSummaries(dbName, marketplaceId, feature, 60, 0)
          .catch(() => ({ rows: [], weeks: 0 }));
        return {
          feature,
          rows: rows.filter((r) => r.week_start === lastWeekStart && owned.has(r.scope_id)),
        };
      }),
    );

    const bid = features.find((f) => f.feature === 'bid')!.rows;
    const harvest = features.find((f) => f.feature === 'harvesting')!.rows;
    const stock = features.find((f) => f.feature === 'stock')!.rows;

    const sum = (rows: typeof bid, key: keyof (typeof bid)[number]): number =>
      rows.reduce((a, r) => a + Number(r[key] ?? 0), 0);

    const bidChanges = sum(bid, 'changes_applied');
    const keywordsAdded = sum(harvest, 'keywords_added');
    const keywordsNegated = sum(harvest, 'keywords_negated');
    const productsPaused = sum(stock, 'entities_paused');
    const productsResumed = sum(stock, 'entities_enabled');

    const harvestCampaigns = await harvestCampaignsCreated(dbName, marketplaceId, lastWeekStart, lastWeekEnd);

    // A plan waiting for an Ask me first seller's OK. With it, a quiet week still gets an email:
    // nothing happened BECAUSE the plan was not approved, and that is the news.
    const waitingPlan = await autopilotApprovalService.planWaiting(dbName, marketplaceId).catch(() => null);

    // Nothing happened at all. Said once here rather than by sending an empty page.
    if (!bidChanges && !keywordsAdded && !keywordsNegated && !productsPaused && !productsResumed && !harvestCampaigns.length && !waitingPlan) {
      return null;
    }

    const [waste, sales] = await Promise.all([
      blockedTermWaste(dbName, marketplaceId, lastWeekStart, lastWeekEnd, owned),
      weekOnWeekSales(dbName, marketplaceId, lastWeekStart, lastWeekEnd),
    ]);
    const automation = automationEarly;

    return {
      marketplace_id: marketplaceId,
      marketplace_name: marketplaceNameOf(marketplaceId),
      currency: currencySymbolFor(marketplaceId),
      week_start: lastWeekStart,
      week_end: lastWeekEnd,

      bid_changes: bidChanges,
      bids_raised: sum(bid, 'bid_increases'),
      bids_lowered: sum(bid, 'bid_decreases'),
      campaigns_touched: sum(bid, 'entities_touched'),
      strategies_running: automation?.strategies.active ?? 0,

      keywords_added: keywordsAdded,
      keywords_negated: keywordsNegated,
      wasted_spend_blocked: waste.total,
      blocked_terms: waste.terms,

      products_paused: productsPaused,
      products_resumed: productsResumed,
      harvest_campaigns: harvestCampaigns,

      // Growth only. See the note at the top of this file.
      sales_growth: sales && sales.pct > 0 ? sales : null,
      acos: sales ? { this_week: sales.acos_this, last_week: sales.acos_last } : null,
      approval_waiting: waitingPlan
        ? { campaigns: waitingPlan.campaigns, meanwhile: whileWaitingText(await autopilotApprovalService.whileWaiting(dbName, marketplaceId).catch(() => null)) }
        : null,
    };
  },
};

// ── harvest campaigns ────────────────────────────────────────────────────────

/**
 * The harvest campaigns Autopilot created in the week, read from its diary
 * (HARVEST_CAMPAIGN_CREATED_KIND, written by services/harvest-campaign.service.ts). Best-effort:
 * an unreadable diary reads as none.
 */
async function harvestCampaignsCreated(
  dbName: string, marketplaceId: string, weekStart: string, weekEnd: string,
): Promise<Array<{ name: string; budget: number; keywords: number }>> {
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT detail FROM autopilot_events
      WHERE marketplace_id = ? AND kind = ?
        AND created_at >= UNIX_TIMESTAMP(?) AND created_at < UNIX_TIMESTAMP(DATE_ADD(?, INTERVAL 1 DAY))
      ORDER BY created_at LIMIT 50`,
    [marketplaceId, HARVEST_CAMPAIGN_CREATED_KIND, weekStart, weekEnd],
  ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
  const out: Array<{ name: string; budget: number; keywords: number }> = [];
  for (const r of (rows ?? []) as RowDataPacket[]) {
    try {
      const d = JSON.parse(String(r['detail'] ?? '{}')) as Record<string, unknown>;
      if (d['campaign_name']) out.push({ name: String(d['campaign_name']), budget: Number(d['budget']) || 0, keywords: Number(d['keywords']) || 0 });
    } catch { /* a malformed diary row is left out */ }
  }
  return out;
}

// ── the money a negation stopped ─────────────────────────────────────────────

/**
 * What the terms blocked this week had already spent, with no sales, in the month before.
 *
 * Measured backwards on purpose. The forward-looking version — "this will save you $40 a
 * month" — is a projection dressed as a fact, and the first seller whose blocked term would
 * have converted next week is owed a better claim than that. What this says instead is
 * checkable: these exact terms took this much money and returned nothing.
 *
 * Terms are matched by TEXT because that is all the harvester records — Amazon assigns the
 * negative keyword its own id, which never comes back to us. Lower-cased on both sides, since
 * the report and the log disagree about case often enough to matter.
 */
async function blockedTermWaste(
  dbName: string,
  marketplaceId: string,
  weekStart: string,
  weekEnd: string,
  /** Masters Autopilot wrote. A term a seller negated by hand is not our saving to claim. */
  owned: Set<number>,
): Promise<{ total: number; terms: Array<{ term: string; spend: number; clicks: number }> }> {
  const pool = getTenantPool(dbName);
  const empty = { total: 0, terms: [] };
  if (!owned.size) return empty;

  const ownedIds = [...owned];
  const [negRows] = await pool.query<RowDataPacket[]>(
    `SELECT DISTINCT LOWER(keyword_text) AS term
       FROM adv_applied_rule_logs
      WHERE marketplace_id = ? AND rule_type = 'search_term'
        AND master_rule_id IN (${ownedIds.map(() => '?').join(',')})
        AND date BETWEEN ? AND ?
        AND status IN ('success','reverted')
        AND display_change_text LIKE 'Negate %'
        AND keyword_text IS NOT NULL AND keyword_text <> ''
      LIMIT 2000`,
    [marketplaceId, ...ownedIds, weekStart, weekEnd],
  ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);

  const terms = (negRows as RowDataPacket[]).map((r) => String(r['term'])).filter(Boolean);
  if (!terms.length) return empty;

  const [spendRows] = await pool.query<RowDataPacket[]>(
    `SELECT LOWER(search_term) AS term,
            ROUND(SUM(cost), 2)  AS spend,
            SUM(clicks)          AS clicks
       FROM sp_search_term_report
      WHERE marketplace_id = ?
        AND report_date >= DATE_SUB(?, INTERVAL ? DAY)
        AND report_date <= ?
        AND LOWER(search_term) IN (${terms.map(() => '?').join(',')})
      GROUP BY LOWER(search_term)
      -- Only the ones that genuinely returned nothing. A term with a sale was blocked for
      -- some other reason, and counting its spend as waste would be a false claim.
      HAVING SUM(sales14d) = 0 AND SUM(cost) > 0
      ORDER BY spend DESC`,
    [marketplaceId, weekEnd, WASTE_LOOKBACK_DAYS, weekEnd, ...terms],
  ).catch((err) => {
    logger.warn(`ai-weekly-digest: blocked-term spend lookup failed: ${(err as Error).message}`);
    return [[] as RowDataPacket[], null] as [RowDataPacket[], null];
  });

  const rows = (spendRows as RowDataPacket[]).map((r) => ({
    term: String(r['term'] ?? ''),
    spend: Number(r['spend'] ?? 0),
    clicks: Number(r['clicks'] ?? 0),
  }));

  return {
    total: Math.round(rows.reduce((a, r) => a + r.spend, 0) * 100) / 100,
    terms: rows.slice(0, MAX_NAMED_TERMS),
  };
}

// ── week on week ─────────────────────────────────────────────────────────────

/**
 * Sales and ACoS for the reported week against the one before it.
 *
 * Equal windows by construction — two calendar weeks — so there is no way for this to flatter
 * itself with a longer "after". Returns null when the earlier week has no sales at all: a
 * percentage against zero is either infinite or meaningless, and neither belongs in an email.
 */
async function weekOnWeekSales(
  dbName: string,
  marketplaceId: string,
  weekStart: string,
  weekEnd: string,
): Promise<{ this_week: number; last_week: number; pct: number; acos_this: number | null; acos_last: number | null } | null> {
  const priorStart = shiftWeek(weekStart, -1);
  const priorEnd = weekEndOf(priorStart);

  const totals = async (from: string, to: string) => {
    const snap = await advertisingRepository
      .getCampaignMetricsSnapshot(dbName, marketplaceId, from, to)
      .catch(() => null);
    if (!snap) return null;
    let spend = 0, sales = 0;
    for (const bucket of [snap.sp, snap.sb, snap.sd]) {
      for (const r of bucket ?? []) {
        spend += Number(r['spend'] ?? 0);
        sales += Number(r['sales'] ?? 0);
      }
    }
    return {
      spend: Math.round(spend * 100) / 100,
      sales: Math.round(sales * 100) / 100,
      // Recomputed from the totals, not averaged from the per-campaign values — an average of
      // ratios weights a campaign that spent four pounds the same as one that spent four
      // thousand.
      acos: sales > 0 ? Math.round((spend / sales) * 1000) / 10 : null,
    };
  };

  const [now, prior] = await Promise.all([totals(weekStart, weekEnd), totals(priorStart, priorEnd)]);
  if (!now || !prior || prior.sales <= 0) return null;

  return {
    this_week: now.sales,
    last_week: prior.sales,
    pct: Math.round(((now.sales - prior.sales) / prior.sales) * 1000) / 10,
    acos_this: now.acos,
    acos_last: prior.acos,
  };
}

// ── small helpers ────────────────────────────────────────────────────────────

function shiftWeek(weekStart: string, weeks: number): string {
  const d = new Date(`${weekStart}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + weeks * 7);
  return ymd(d);
}

