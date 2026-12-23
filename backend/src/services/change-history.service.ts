/**
 * change-history.service.ts
 *
 * "Here is what the tool changed, and what it got you" — and the button that takes it back.
 *
 * Three jobs:
 *
 *   1. The weekly rollup (`rollupForTenant`), run nightly before the log purge, so the
 *      history outlives the logs it was computed from.
 *   2. The before/after read (`getPerformance`), which is the only number that answers
 *      whether any of this was worth it.
 *   3. Undo (`previewUndo` / `undo`), which restores the value an entity had BEFORE
 *      automation first touched it — not one step back.
 *
 * WHAT UNDO MEANS HERE. The seller asked for "put it back how it was", and that is taken
 * literally: `automation_baseline.original_bid`, written once on first touch and never
 * updated. Restoring the previous step would, on a campaign managed for three months, hand
 * back a bid that automation itself had written and call it the original.
 *
 * An entity with no baseline is SKIPPED and counted, never guessed at. The preview reports
 * that count so the confirmation can say "238 of 247 can be restored" rather than implying
 * a clean sweep.
 *
 * UNITS: bids and budgets are the MARKETPLACE'S currency. Nothing here converts anything.
 * ACoS is a percent.
 */

import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import {
  changeHistoryRepository,
  weekEndOf,
  weekStartOf,
  type HistoryFeature,
  type SummaryRow,
  type UndoCandidate,
} from '../repositories/change-history.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { ymd as ymdOf } from '../utils/time.util.js';

/**
 * How far back a nightly rollup rebuilds.
 *
 * Longer than one week because a rule can write a log row dated earlier than the night it
 * ran — a retry, a late sweep, a run that straddles midnight — and a rollup that only ever
 * touched last week would leave those permanently uncounted. Short enough that the nightly
 * pass stays cheap.
 */
export const ROLLUP_LOOKBACK_DAYS = 21;

/**
 * How long a current-week rollup stands before the next page view refreshes it.
 *
 * In-process and deliberately crude. It exists to stop one person clicking between tabs from
 * recomputing the same week a dozen times, not to be a cache — a miss simply recomputes, and
 * two server processes each doing it once a minute is still a hundredth of the old cost. The
 * nightly sweep remains the authority.
 */
const ROLLUP_THROTTLE_MS = 60_000;
const lastRollup = new Map<string, number>();

function claimRollup(dbName: string, marketplaceId: string, week: string): boolean {
  const key = `${dbName}|${marketplaceId}|${week}`;
  const now = Date.now();
  const prev = lastRollup.get(key) ?? 0;
  if (now - prev < ROLLUP_THROTTLE_MS) return false;
  lastRollup.set(key, now);
  // The key is per week, so yesterday's entries are dead weight. Cleared wholesale rather
  // than with a timer: the map is tiny, and a process that has served a thousand distinct
  // marketplace-weeks has been running long enough that one extra rollup each is free.
  if (lastRollup.size > 1_000) lastRollup.clear();
  return true;
}

/** Longest comparison window on each side of the automation start date. */
const MAX_COMPARE_DAYS = 90;
/** Shortest window that is worth showing at all — below this the numbers are noise. */
const MIN_COMPARE_DAYS = 7;

/** Amazon rejects oversized bulk payloads; the client chunks at 100 and so do we. */
const APPLY_CHUNK = 100;

/**
 * Whether undoing a day-parting week also switches its schedule off.
 *
 * It should, and the code below does it: restoring the bids alone lasts until the next hour,
 * when the same schedule reduces them again and the seller watches their undo come apart.
 *
 * Held at `false` on purpose until the behaviour has been exercised against a live account.
 * Turning a schedule off is not a bid change — it stops a thing the seller set up, possibly
 * months ago, and getting that wrong silently is worse than an undo that needs a second
 * step. The UI says so plainly while this is off, rather than pretending the schedule is
 * gone. Flip this one constant to release it.
 */
export const DAYPARTING_UNDO_DISABLES_SCHEDULE = false;

/**
 * Which tabs can be undone, and why the other two cannot.
 *
 * Undo here means "restore the value this had before", which only answers a change that
 * REPLACED a value. Two features do something else entirely:
 *
 *   harvesting  created a keyword, or added a negative. There is no prior value to go back
 *               to — undoing it means removing a thing that did not exist before, and the
 *               harvester records only the keyword's TEXT, not the id Amazon assigned, so
 *               even finding it again is a lookup rather than a restore.
 *   stock       paused a product's ads and will re-enable them itself once stock recovers.
 *               The inventory guard keeps its own `paused_ads` state for exactly that, and a
 *               second mechanism reaching into the same ads would fight it.
 *
 * Stated here rather than left to fail quietly. Without it both tabs would show an Undo
 * button that reports "0 restorable, 340 with no original value" — technically accurate,
 * and indistinguishable from a bug.
 */
export const UNDO_SUPPORTED: Record<HistoryFeature, boolean> = {
  bid: true,
  dayparting: true,
  harvesting: false,
  stock: false,
};

/** Why a tab's Undo is unavailable, in the seller's terms. Null when it is available. */
export function undoUnavailableReason(feature: HistoryFeature): string | null {
  if (UNDO_SUPPORTED[feature]) return null;
  if (feature === 'harvesting') {
    return 'Harvesting adds keywords and negatives rather than changing a value, so there is nothing to restore. Pause or remove them on the Keyword Harvesting page.';
  }
  return 'Stock rules pause ads while a product is running out and bring them back on their own once it is restocked. Switch the rule off to stop that.';
}

export interface PerformanceBlock {
  available: boolean;
  reason?: string;
  automation_started_on?: string;
  days_compared?: number;
  /** When the before/after block will have enough data, while it does not yet. */
  available_on?: string;
  before?: PerfTotals;
  after?: PerfTotals;
  change?: { acos: number | null; spend: number | null; sales: number | null; roas: number | null };
}

interface PerfTotals {
  spend: number;
  sales: number;
  orders: number;
  clicks: number;
  acos: number | null;
  roas: number | null;
}

export interface UndoPreview {
  feature: HistoryFeature;
  week_start: string;
  scope_id: number;
  scope_name: string | null;
  currency: string;
  /** False for tabs where undo is not a value restore — see UNDO_SUPPORTED. */
  supported: boolean;
  unavailable_reason: string | null;
  /** Entities that have a baseline and will be restored. */
  restorable: number;
  /** Entities changed in this week with no baseline on record — these are left alone. */
  unrestorable: number;
  /** Already at their original value; included in `restorable` but nothing is sent for them. */
  already_original: number;
  /** A short, concrete sample for the confirmation dialog. Never the whole list. */
  sample: Array<{
    label: string;
    campaign_name: string | null;
    current: string;
    original: string;
  }>;
}

export const changeHistoryService = {
  /**
   * Rebuilds the summaries for every marketplace this tenant has settings for.
   *
   * Called from the nightly retention sweep, BEFORE the purge — the whole point of the
   * summary table is to capture what the purge is about to delete, and running it after
   * would hand it a window with the oldest week already gone.
   */
  async rollupForTenant(dbName: string, lookbackDays = ROLLUP_LOOKBACK_DAYS): Promise<number> {
    const settings = await autopilotRepository.listSettings(dbName).catch(() => []);
    // Marketplaces come from the settings rows rather than from the logs: a tenant with no
    // automation has nothing to summarise, and scanning its logs to discover that would be
    // the expensive way of finding out.
    const marketplaceIds = [...new Set(settings.map((s) => s.marketplace_id).filter(Boolean))];
    if (!marketplaceIds.length) return 0;

    let written = 0;
    for (const marketplaceId of marketplaceIds) {
      const weeks = await changeHistoryRepository
        .weeksNeedingRollup(dbName, marketplaceId, lookbackDays)
        .catch(() => []);
      for (const week of weeks) {
        written += await changeHistoryRepository.rollupWeek(dbName, marketplaceId, week).catch(() => 0);
      }
    }
    return written;
  },

  /**
   * One page of history for a tab.
   *
   * The current week is rolled up on the way in. Without it a seller who opens the page on
   * a Wednesday sees last week at the top and nothing about the changes made this morning —
   * which reads as "it has stopped working", the opposite of what the screen is for.
   */
  async getHistory(
    dbName: string,
    marketplaceId: string,
    feature: HistoryFeature,
    page: number,
  ): Promise<{ weeks: Array<{ week_start: string; week_end: string; rows: SummaryRow[] }>; total_weeks: number }> {
    // The current week is rolled up on the way in — but only WAITED FOR when there is
    // nothing stored for it yet.
    //
    // rollupWeek runs four grouped aggregates over the two largest tables a tenant owns. On a
    // busy account that is most of this page's response time, and paying it on every visit
    // made the screen feel broken for the sake of refreshing counts that move by a handful an
    // hour. Once the week has rows, the stored ones are returned immediately and the refresh
    // happens behind the response, so the next load has it.
    //
    // The first visit of a week still waits: an empty table with a spinner that has already
    // finished is worse than a short wait, and it happens once.
    if (page === 1) {
      const thisWeek = weekStartOf(new Date().toISOString().slice(0, 10));
      if (claimRollup(dbName, marketplaceId, thisWeek)) {
        const stored = await changeHistoryRepository
          .countWeeks(dbName, marketplaceId, feature)
          .catch(() => 0);
        const roll = changeHistoryRepository.rollupWeek(dbName, marketplaceId, thisWeek).catch(() => 0);
        if (stored === 0) await roll;
        else void roll;
      }
    }

    // One week per page: the screen shows a single week and pages through the rest.
    const { rows, weeks } = await changeHistoryRepository.listSummaries(
      dbName, marketplaceId, feature, 1, Math.max(0, page - 1),
    );

    const byWeek = new Map<string, SummaryRow[]>();
    for (const r of rows) {
      const list = byWeek.get(r.week_start) ?? [];
      list.push(r);
      byWeek.set(r.week_start, list);
    }

    return {
      weeks: [...byWeek.entries()].map(([week_start, list]) => ({
        week_start,
        week_end: weekEndOf(week_start),
        rows: list,
      })),
      total_weeks: weeks,
    };
  },

  /**
   * Advertising performance before automation started, against the same span after it.
   *
   * Equal-length windows on both sides, because an "after" twice as long as the "before"
   * compares a quarter with a month and calls the difference an improvement. Both are capped
   * at ninety days so a two-year-old account is not judged against its first season.
   *
   * This is correlation, not proof, and the UI says so. Seasonality, price changes and
   * competitors all land in the same numbers; claiming the credit outright would be the kind
   * of thing that is believed until the first bad month and never again.
   */
  async getPerformance(dbName: string, marketplaceId: string): Promise<PerformanceBlock> {
    const startWeek = await changeHistoryRepository.firstChangeWeek(dbName, marketplaceId).catch(() => null);
    if (!startWeek) {
      return {
        available: false,
        // Deliberately about what has HAPPENED, not about what is switched on. An account
        // that turned Autopilot on this morning is correctly described by this sentence, and
        // "automation is off" would not be.
        reason: 'Automation has not changed anything yet, so there is nothing to compare.',
      };
    }

    const start = new Date(`${startWeek}T00:00:00Z`);
    const todayMs = Date.UTC(
      new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate(),
    );
    const daysSince = Math.floor((todayMs - start.getTime()) / 86_400_000);
    const span = Math.min(MAX_COMPARE_DAYS, daysSince);

    if (span < MIN_COMPARE_DAYS) {
      // Says WHEN, not just "not yet". A seller told to wait with no date comes back the
      // next day, sees the same sentence, and concludes it is broken.
      const readyOn = ymdOf(new Date(start.getTime() + MIN_COMPARE_DAYS * 86_400_000));
      return {
        available: false,
        reason: `Autopilot has started making changes, but the comparison needs ${MIN_COMPARE_DAYS} days either side of the day it began.`,
        automation_started_on: startWeek,
        available_on: readyOn,
      };
    }

    const ymd = ymdOf;
    const shift = (base: Date, days: number): Date => new Date(base.getTime() + days * 86_400_000);

    const afterStart = ymd(start);
    const afterEnd = ymd(shift(start, span - 1));
    // The before window ends the day before automation started, so the day itself — which
    // is partly automated — lands on neither side.
    const beforeEnd = ymd(shift(start, -1));
    const beforeStart = ymd(shift(start, -span));

    const [before, after] = await Promise.all([
      totalsFor(dbName, marketplaceId, beforeStart, beforeEnd),
      totalsFor(dbName, marketplaceId, afterStart, afterEnd),
    ]);

    if (!before.clicks && !after.clicks) {
      return {
        available: false,
        reason: 'No advertising data in the comparison window.',
        automation_started_on: startWeek,
      };
    }

    const pct = (a: number | null, b: number | null): number | null =>
      a == null || b == null || a === 0 ? null : Math.round(((b - a) / a) * 1000) / 10;

    return {
      available: true,
      automation_started_on: startWeek,
      days_compared: span,
      before,
      after,
      change: {
        acos: pct(before.acos, after.acos),
        spend: pct(before.spend, after.spend),
        sales: pct(before.sales, after.sales),
        roas: pct(before.roas, after.roas),
      },
    };
  },

  /**
   * What Undo would do, phrased for the confirmation dialog.
   *
   * Read-only. The seller sees the count, a sample of actual before/after values, and how
   * many entities cannot be restored, and then decides.
   */
  async previewUndo(dbName: string, summaryId: number): Promise<UndoPreview | null> {
    const summary = await changeHistoryRepository.getSummaryById(dbName, summaryId);
    if (!summary) return null;

    const currency = currencySymbolFor(summary.marketplace_id);
    const unavailable = undoUnavailableReason(summary.feature);
    if (unavailable) {
      // Returned rather than thrown: the client asked what Undo would do, and "nothing, for
      // this reason" is the answer, not an error.
      return {
        feature: summary.feature, week_start: summary.week_start,
        scope_id: summary.scope_id, scope_name: summary.scope_name,
        currency, supported: false, unavailable_reason: unavailable,
        restorable: 0, unrestorable: 0, already_original: 0, sample: [],
      };
    }

    const candidates = await changeHistoryRepository.listUndoCandidates(
      dbName, summary.marketplace_id, summary.feature, summary.week_start, summary.scope_id,
    );

    let restorable = 0, unrestorable = 0, alreadyOriginal = 0;
    const sample: UndoPreview['sample'] = [];

    for (const c of candidates) {
      const plan = restorePlanFor(c);
      if (!plan) { unrestorable += 1; continue; }
      restorable += 1;
      if (plan.noop) alreadyOriginal += 1;
      if (sample.length < 8 && !plan.noop) {
        sample.push({
          label: c.entity_text || c.entity_id,
          campaign_name: c.campaign_name,
          current: plan.kind === 'state' ? String(plan.currentLabel) : `${currency}${plan.currentLabel}`,
          original: plan.kind === 'state' ? String(plan.originalLabel) : `${currency}${plan.originalLabel}`,
        });
      }
    }

    return {
      feature: summary.feature,
      week_start: summary.week_start,
      scope_id: summary.scope_id,
      scope_name: summary.scope_name,
      currency,
      supported: true,
      unavailable_reason: null,
      restorable,
      unrestorable,
      already_original: alreadyOriginal,
      sample,
    };
  },

  /**
   * Restores every entity this week's summary covers to its original value.
   *
   * Pushes to Amazon in chunks, routed by ad type, and reports what actually landed rather
   * than what was attempted. The summary is stamped and the week's log rows flip to
   * 'reverted' — kept, not deleted, so the history still shows that the week happened.
   */
  async undo(
    dbName: string,
    marketplaceId: string,
    summaryId: number,
  ): Promise<{ restored: number; failed: number; skipped: number; message: string }> {
    const summary = await changeHistoryRepository.getSummaryById(dbName, summaryId);
    if (!summary) throw new Error('That history entry was not found.');
    if (summary.marketplace_id !== marketplaceId) {
      throw new Error('That history entry belongs to a different marketplace.');
    }
    if (summary.undone_at) {
      return { restored: 0, failed: 0, skipped: 0, message: 'This week has already been undone.' };
    }
    // The preview hides the button, but the endpoint is the thing that must refuse — a
    // client built against an older build would otherwise mark a week undone having changed
    // nothing at all.
    const unavailable = undoUnavailableReason(summary.feature);
    if (unavailable) throw new Error(unavailable);

    const candidates = await changeHistoryRepository.listUndoCandidates(
      dbName, marketplaceId, summary.feature, summary.week_start, summary.scope_id,
    );

    const client = new AmazonAdvertisingClient(dbName, marketplaceId);
    let restored = 0, failed = 0, skipped = 0;

    // Grouped by the exact API that restores them, so one chunked call serves many entities
    // and a failure in one group cannot abort the others.
    // Which entities really ended up back at their original value. Only these are marked
    // reverted in the log, so the audit trail never claims an undo Amazon refused.
    const restoredIds: string[] = [];

    const groups = new Map<string, UndoCandidate[]>();
    for (const c of candidates) {
      const plan = restorePlanFor(c);
      if (!plan) { skipped += 1; continue; }
      // Already at its original — nothing to send, and it IS back where it belongs, so it
      // counts as restored and its log row is marked with the rest.
      if (plan.noop) { restored += 1; restoredIds.push(c.entity_id); continue; }
      const key = routeKey(c, plan.kind);
      if (!key) { skipped += 1; continue; }
      const list = groups.get(key) ?? [];
      list.push(c);
      groups.set(key, list);
    }

    for (const [key, list] of groups) {
      for (let i = 0; i < list.length; i += APPLY_CHUNK) {
        const batch = list.slice(i, i + APPLY_CHUNK);
        try {
          const resp = await sendRestore(client, key, batch);
          const ok = new Set(
            (resp ?? [])
              .filter((r) => String(r?.code ?? '').toUpperCase() === 'SUCCESS')
              .map((r) => String(r?.keywordId ?? r?.targetId ?? r?.campaignId ?? r?.adId ?? '')),
          );
          for (const c of batch) {
            if (ok.has(c.entity_id)) { restored += 1; restoredIds.push(c.entity_id); }
            else failed += 1;
          }
        } catch (err) {
          failed += batch.length;
          logger.warn(
            `change-history: undo batch failed (${key}, ${batch.length} items): ${(err as Error).message}`,
          );
        }
      }
    }

    // Day-parting rewrites the same bids every hour, so an undo that only restores them is
    // reversed by the next cycle. Stopping the schedule is what makes the undo hold.
    let scheduleStopped = false;
    if (summary.feature === 'dayparting' && DAYPARTING_UNDO_DISABLES_SCHEDULE && summary.scope_id) {
      scheduleStopped = await stopDayPartingSchedule(dbName, marketplaceId, summary.scope_id);
    }

    await changeHistoryRepository.markUndone(
      dbName, summaryId, marketplaceId, summary.feature, summary.week_start, summary.scope_id,
      restored, restoredIds,
    );

    const parts = [`${restored} restored`];
    if (failed) parts.push(`${failed} could not be changed`);
    if (skipped) parts.push(`${skipped} had no recorded original value`);
    if (scheduleStopped) parts.push('and the schedule that was changing them has been switched off');
    return { restored, failed, skipped, message: parts.join(', ') + '.' };
  },
};

// ─── restore planning ────────────────────────────────────────────────────────

type RestorePlan = {
  kind: 'bid' | 'budget' | 'state';
  noop: boolean;
  currentLabel: string | number;
  originalLabel: string | number;
};

/**
 * Decides what restoring one entity means, or that it cannot be restored.
 *
 * Exported for the tests: this is the function that decides which number a seller gets back,
 * and it must never invent one. Every branch returns null unless a real recorded original
 * exists.
 */
export function restorePlanFor(c: UndoCandidate): RestorePlan | null {
  if (c.original_bid != null) {
    return {
      kind: 'bid',
      // Comparing to a cent: floats from two different code paths are never exactly equal,
      // and re-sending a bid that is already right costs an API call and a rate-limit slot.
      noop: c.current_bid != null && Math.abs(c.current_bid - c.original_bid) < 0.005,
      currentLabel: c.current_bid ?? '-',
      originalLabel: c.original_bid,
    };
  }
  if (c.original_budget != null) {
    return {
      kind: 'budget',
      noop: c.current_budget != null && Math.abs(c.current_budget - c.original_budget) < 0.005,
      currentLabel: c.current_budget ?? '-',
      originalLabel: c.original_budget,
    };
  }
  if (c.original_state) {
    return { kind: 'state', noop: false, currentLabel: 'changed', originalLabel: c.original_state };
  }
  return null;
}

/**
 * The Amazon endpoint that restores this entity, as a stable key.
 *
 * Ad type decides the API family and the entity kind decides the endpoint within it. An
 * entity whose ad type was never recorded is routed as Sponsored Products, which is what
 * every pre-SB/SD log row is — and if that guess is wrong the call simply fails and is
 * counted as failed rather than silently changing the wrong thing.
 */
export function routeKey(c: UndoCandidate, kind: RestorePlan['kind']): string | null {
  const ad = (c.advertising_type ?? 'SPONSORED_PRODUCTS').toUpperCase();
  const family = ad.includes('BRAND') ? 'SB' : ad.includes('DISPLAY') ? 'SD' : 'SP';
  const isTarget = /TARGETING_EXPRESSION/i.test(c.match_type ?? '')
    || c.entity_type === 'target'
    || c.entity_type === 'target_state';

  if (kind === 'bid') {
    if (family === 'SB') return isTarget ? 'SB_TARGET_BID' : 'SB_KEYWORD_BID';
    if (family === 'SD') return 'SD_TARGET_BID';
    return isTarget ? 'SP_TARGET_BID' : 'SP_KEYWORD_BID';
  }
  if (kind === 'budget') {
    // Portfolio budgets are restored one at a time through a different endpoint entirely.
    if (c.entity_type === 'portfolio_budget') return 'PORTFOLIO_BUDGET';
    return `${family}_CAMPAIGN_BUDGET`;
  }
  // state
  if (c.entity_type === 'campaign_state') return `${family}_CAMPAIGN_STATE`;
  if (family === 'SB') return 'SB_KEYWORD_STATE';
  if (family === 'SD') return 'SD_TARGET_STATE';
  return isTarget ? 'SP_TARGET_STATE' : 'SP_KEYWORD_STATE';
}

export type UpdateResp = Array<{ code?: string; campaignId?: string; keywordId?: string; targetId?: string; adId?: string }>;

export async function sendRestore(
  client: AmazonAdvertisingClient,
  key: string,
  batch: UndoCandidate[],
): Promise<UpdateResp> {
  const bid = (c: UndoCandidate): number => Number(c.original_bid);
  const budget = (c: UndoCandidate): number => Number(c.original_budget);

  switch (key) {
    case 'SP_KEYWORD_BID':
      return client.bulkUpdateKeywordBids(batch.map((c) => ({ keywordId: c.entity_id, bid: bid(c) })));
    case 'SP_TARGET_BID':
      return client.bulkUpdateSpTargetBids(batch.map((c) => ({ targetId: c.entity_id, bid: bid(c) })));
    case 'SB_KEYWORD_BID':
      // adGroupId is required by the SB keyword endpoint and ignored by SP.
      return client.bulkUpdateSbKeywordBids(
        batch.map((c) => ({ keywordId: c.entity_id, bid: bid(c), adGroupId: c.ad_group_id ?? undefined })),
      );
    case 'SB_TARGET_BID':
      return client.bulkUpdateSbTargetBids(batch.map((c) => ({ targetId: c.entity_id, bid: bid(c) })));
    case 'SD_TARGET_BID':
      return client.bulkUpdateSdTargetBids(batch.map((c) => ({ targetId: c.entity_id, bid: bid(c) })));

    case 'SP_CAMPAIGN_BUDGET':
      return client.bulkUpdateSPCampaigns(
        batch.map((c) => ({ campaignId: c.entity_id, budget: { budgetType: 'DAILY', budget: budget(c) } })),
      );
    case 'SB_CAMPAIGN_BUDGET':
      return client.bulkUpdateSBCampaigns(
        batch.map((c) => ({ campaignId: c.entity_id, budget: { budgetType: 'DAILY', budget: budget(c) } })),
      );
    case 'SD_CAMPAIGN_BUDGET':
      return client.bulkUpdateSDCampaigns(
        batch.map((c) => ({ campaignId: c.entity_id, budget: { budgetType: 'DAILY', budget: budget(c) } })),
      );
    case 'PORTFOLIO_BUDGET': {
      // No bulk endpoint exists for portfolios, and there are never many of them.
      const out: UpdateResp = [];
      for (const c of batch) {
        try {
          // Policy, dates and currency are read from the portfolio on Amazon: only the amount is put back.
          const res = await client.updatePortfolioBudget(c.entity_id, { amount: budget(c) });
          out.push({ code: res.ok ? 'SUCCESS' : 'FAILED', campaignId: c.entity_id });
        } catch {
          out.push({ code: 'FAILED', campaignId: c.entity_id });
        }
      }
      return out;
    }

    case 'SP_KEYWORD_STATE':
      return client.bulkUpdateKeywordStates(
        batch.map((c) => ({ keywordId: c.entity_id, state: String(c.original_state) })),
      );
    case 'SP_TARGET_STATE':
      return client.bulkUpdateSpTargetStates(
        batch.map((c) => ({ targetId: c.entity_id, state: String(c.original_state) })),
      );
    case 'SB_KEYWORD_STATE':
      return client.bulkUpdateSbKeywordStates(
        batch.map((c) => ({ keywordId: c.entity_id, state: String(c.original_state), adGroupId: c.ad_group_id ?? undefined })),
      );
    case 'SD_TARGET_STATE':
      return client.bulkUpdateSdTargetStates(
        batch.map((c) => ({ targetId: c.entity_id, state: String(c.original_state) })),
      );
    case 'SP_CAMPAIGN_STATE':
      return client.bulkUpdateSPCampaigns(
        batch.map((c) => ({ campaignId: c.entity_id, state: String(c.original_state) as 'ENABLED' | 'PAUSED' })),
      );
    case 'SB_CAMPAIGN_STATE':
      return client.bulkUpdateSBCampaigns(
        batch.map((c) => ({ campaignId: c.entity_id, state: String(c.original_state) as 'ENABLED' | 'PAUSED' })),
      );
    case 'SD_CAMPAIGN_STATE':
      return client.bulkUpdateSDCampaigns(
        batch.map((c) => ({ campaignId: c.entity_id, state: String(c.original_state) as 'ENABLED' | 'PAUSED' })),
      );
    default:
      throw new Error(`No restore route for ${key}`);
  }
}

// ─── performance totals ──────────────────────────────────────────────────────

/**
 * Marketplace-wide totals for a date range, summed across SP, SB and SD.
 *
 * Built from `getCampaignMetricsSnapshot` rather than from a fourth aggregate of its own:
 * the planner and the Autopilot screen already read those numbers, and a second query over
 * the same tables would eventually disagree with them about the same week.
 */
async function totalsFor(
  dbName: string,
  marketplaceId: string,
  start: string,
  end: string,
): Promise<PerfTotals> {
  const empty: PerfTotals = { spend: 0, sales: 0, orders: 0, clicks: 0, acos: null, roas: null };
  const snap = await advertisingRepository
    .getCampaignMetricsSnapshot(dbName, marketplaceId, start, end)
    .catch(() => null);
  if (!snap) return empty;

  let spend = 0, sales = 0, orders = 0, clicks = 0;
  for (const bucket of [snap.sp, snap.sb, snap.sd]) {
    for (const r of bucket ?? []) {
      spend += Number(r['spend'] ?? 0);
      sales += Number(r['sales'] ?? 0);
      orders += Number(r['orders'] ?? 0);
      clicks += Number(r['clicks'] ?? 0);
    }
  }

  const round = (n: number): number => Math.round(n * 100) / 100;
  return {
    spend: round(spend),
    sales: round(sales),
    orders,
    clicks,
    // Recomputed from the totals, not averaged from the per-campaign values — an average of
    // ratios weights a campaign that spent four pounds the same as one that spent four
    // thousand.
    acos: sales > 0 ? round((spend / sales) * 100) : null,
    roas: spend > 0 ? round(sales / spend) : null,
  };
}

/**
 * Whether a day-parting schedule is still running — shown beside its undo so a seller knows
 * that restoring the bids without stopping the schedule would last until the next hour.
 */
export async function dayPartingScheduleStatus(
  dbName: string,
  marketplaceId: string,
  dayPartingId: number,
): Promise<string | null> {
  const pool = getTenantPool(dbName);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT status FROM adv_day_parting WHERE id = ? AND marketplace_id = ? LIMIT 1`,
    [dayPartingId, marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
  const s = rows?.[0]?.['status'];
  return s == null ? null : String(s);
}

/**
 * Switches a day-parting schedule off, so the hour after an undo does not reinstate it.
 *
 * PAUSED rather than deleted: the seller configured this and may want it back, and the
 * executor skips anything that is not ACTIVE. Returns whether a row actually changed, so
 * the message to the seller never claims something that did not happen.
 */
async function stopDayPartingSchedule(
  dbName: string,
  marketplaceId: string,
  dayPartingId: number,
): Promise<boolean> {
  const pool = getTenantPool(dbName);
  try {
    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE adv_day_parting SET status = 'PAUSED', updated_at = NOW()
        WHERE id = ? AND marketplace_id = ? AND status = 'ACTIVE'`,
      [dayPartingId, marketplaceId],
    );
    return Number(res?.affectedRows ?? 0) > 0;
  } catch (err) {
    logger.warn(`change-history: could not pause day-parting schedule ${dayPartingId}: ${(err as Error).message}`);
    return false;
  }
}
