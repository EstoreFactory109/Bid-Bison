/**
 * dayparting-execution.worker.ts
 *
 * Runs hourly for every ACTIVE adv_day_parting schedule and drives each in-scope keyword's bid
 * to a single target:
 *
 *     target = original_bid × multiplier(now, schedule timezone)
 *
 * `original_bid` is the keyword's pre-day-parting bid, pinned once in day_parting_bid_state and
 * never rewritten. That one invariant is the whole design: because the current live bid is
 * never an input to the next target, the bid cannot drift, and "reverting" at the end of a
 * window is not a special case — it is this same expression with multiplier 1.0.
 *
 * Flow per schedule:
 *   1. Resolve the timezone: adv_day_parting.timezone → marketplace zone → UTC
 *   2. multiplier = getCurrentMultiplier(schedule) for the current local weekday/hour
 *   3. Load day_parting_bid_state for the schedule
 *   4. Skip if every row already carries this local date+hour and this multiplier (idempotent)
 *   5. Skip if multiplier is 1.0 and nothing is currently adjusted
 *   6. Resolve the keywords in scope (explicit keywords → ad groups → whole campaign)
 *   7. Push target bids, then record history + baseline state for what Amazon accepted
 *
 * HISTORY — what this replaced and why it matters. The previous version inferred the "original"
 * bid from the trailing 70 minutes of day_parting_history_logs, which failed two ways:
 *
 *   - Compounding. With no recent history the "window start" branch multiplied the CURRENT
 *     (already-reduced) bid, so consecutive adjusted hours decayed geometrically:
 *     0.08 → 0.04 → 0.02. On one live account 45% of 687k writes landed on the $0.02 floor and
 *     the average bid fell from $0.31 to $0.02, effectively taking the ads dark.
 *   - Ping-pong. Revert rows were written old_bid=boosted / new_bid=original, so the next cycle
 *     read them back inverted and "restored" the reduced value — flipping every hour, with a
 *     real Amazon call each time.
 *
 * Both are structurally impossible now: step 4 makes a repeat run in the same hour a no-op
 * (which also defuses duplicate schedulers), and nothing is ever read back out of the log.
 *
 * Requires `adv_day_parting` and `day_parting_bid_state` (both created by the tenant migration).
 */

import { Worker }                         from 'bullmq';
import type { Pool, RowDataPacket }        from 'mysql2/promise';
import { redisConnection }                 from '../queues/redis.js';
import { getTenantPool }                   from '../lib/tenant-db.js';
import { AmazonAdvertisingClient }         from '../lib/amazon-advertising.client.js';
import { QUEUE_NAMES }                     from '../lib/queue.js';
import { normalizeSchedule, getCurrentMultiplier, applyScheduleBidLimits } from '../utils/dayparting.util.js';
import { TIMEZONE_BY_MARKETPLACE }         from '../utils/marketplace.data.js';
import { getBidLimits }                    from '../utils/bid-limits.util.js';
import { capBid }                          from '../utils/max-bid.util.js';
import { maxBidResolver }                  from '../repositories/max-bid.repository.js';
import { currencySymbolFor }               from '../utils/marketplace.data.js';
import { logger }                          from '../utils/logger.js';
import { dataFetchGate }                   from '../services/data-fetch-gate.service.js';
import {
  daypartingRestoreService, pendingRestoreKeywordIds, writeDaypartingHistory, type HistoryEntry,
} from '../services/dayparting-restore.service.js';
import { subscriptionPauseGate }           from '../services/subscription-pause-gate.service.js';

// Fallback floor only, for a marketplace whose currency we do not record. The real floor
// and precision come from getBidLimits(marketplaceId): 0.02 is a US cent, and a cent is
// not a unit of yen.
const MIN_BID     = 0.02;
// Float noise threshold. Safe for whole-unit currencies too: two whole numbers that differ
// at all differ by at least 1, so nothing real is ever mistaken for noise.
const BID_EPSILON = 0.005;

// ─── types ───────────────────────────────────────────────────────────────────

interface DaypartingJobData {
  userId:        string;
  dbName:        string;
  marketplaceId: string;
}

interface KeywordBid {
  keywordId:   string;
  keywordText: string;
  matchType:   string;
  adGroupId:   string;
  adGroupName: string;
  campaignId:  string;
  campaignName:string;
  currentBid:  number;
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function safeJson<T>(v: unknown, fb: T): T {
  if (!v) return fb;
  if (typeof v !== 'string') return v as T;
  try { return JSON.parse(v) as T; } catch { return fb; }
}

function nowHour(): string {
  const d = new Date();
  return `${String(d.getUTCHours()).padStart(2, '0')}:00`;
}

function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Today's date and hour AS SEEN IN `tz` — the schedule's own timezone. Used for the
 * idempotency stamp and for the Action Log's date/time columns, so both line up with the
 * window boundaries the user configured instead of with UTC.
 */
function localDateHour(tz: string): { date: string; hour: string } {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', hour12: false,
    }).formatToParts(new Date());
    const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
    const hh = get('hour') === '24' ? '00' : get('hour');
    return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: `${hh}:00` };
  } catch {
    return { date: todayDate(), hour: nowHour() };
  }
}

// ─── fetch active keywords for a campaign ────────────────────────────────────

async function getKeywordsForCampaign(
  pool: Pool,
  campaignId: string,
  marketplaceId: string,
): Promise<KeywordBid[]> {
  const floor = getBidLimits(marketplaceId).minBid ?? MIN_BID;
  // Use all_targeting_list as primary source (aggregated, has keyword_bid).
  // COALESCE(keyword, targeting) matches how the rest of the repository reads this table:
  // `keyword` is NULL for product/audience-targeting rows (in practice for every row on
  // some tenants), and selecting it bare left keyword_text blank on every history row.
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, COALESCE(keyword, targeting) AS keyword_text, match_type,
            ad_group_id, ad_group_name, campaign_id, campaign_name, keyword_bid
     FROM all_targeting_list
     WHERE campaign_id = ? AND marketplace_id = ?
       AND ad_keyword_status = 'ENABLED'
       AND keyword_id IS NOT NULL AND keyword_id != ''
       AND keyword_bid IS NOT NULL AND keyword_bid > 0
     GROUP BY keyword_id`,
    [campaignId, marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);

  return (rows as RowDataPacket[]).map(r => ({
    keywordId:   String(r['keyword_id'] ?? ''),
    keywordText: String(r['keyword_text'] ?? ''),
    matchType:   String(r['match_type'] ?? ''),
    adGroupId:   String(r['ad_group_id'] ?? ''),
    adGroupName: String(r['ad_group_name'] ?? ''),
    campaignId:  String(r['campaign_id'] ?? ''),
    campaignName:String(r['campaign_name'] ?? ''),
    currentBid:  Math.max(Number(r['keyword_bid'] ?? floor), floor),
  }));
}

/**
 * The keywords a schedule is actually allowed to touch.
 *
 * The day-parting form lets a user narrow a campaign down to specific ad groups, keyword
 * types or individual keywords; those selections are stored as JSON arrays on
 * day_parting_campaign. The executor ignored them entirely and adjusted every enabled keyword
 * in the campaign. No tenant relies on the narrower scoping today (all arrays are currently
 * empty, meaning "whole campaign"), but the UI offers it, so honour it.
 *
 * Precedence, most specific first: explicit keywords → ad groups → whole campaign.
 */
async function scopedKeywordsForSchedule(
  pool: Pool,
  dayPartingId: number,
  campaignId: string,
  marketplaceId: string,
): Promise<KeywordBid[]> {
  const all = await getKeywordsForCampaign(pool, campaignId, marketplaceId);
  if (!all.length) return all;

  // adv_day_parting carries no day_parting_data id, so the scoping row is matched on campaign.
  // The bridge keeps one row per (campaign_id, marketplace_id), so this is unambiguous.
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ad_group_id, keyword FROM day_parting_campaign
     WHERE campaign_id = ? ORDER BY id DESC LIMIT 1`,
    [campaignId],
  ).catch(() => [[] as RowDataPacket[], null]);

  const cfg = (rows as RowDataPacket[])[0];
  if (!cfg) return all;

  const keywordSel = safeJson<Array<Record<string, unknown>>>(cfg['keyword'], []);
  const keywordIds = new Set(
    keywordSel.map(k => String(k['keyword_id'] ?? '')).filter(Boolean),
  );
  if (keywordIds.size) {
    const scoped = all.filter(k => keywordIds.has(k.keywordId));
    logger.debug(`dayparting: dpId=${dayPartingId} scoped to ${scoped.length}/${all.length} keywords by keyword selection`);
    return scoped;
  }

  const adGroupSel = safeJson<Array<Record<string, unknown>>>(cfg['ad_group_id'], []);
  const adGroupIds = new Set(
    adGroupSel.map(a => String(a['ad_group_id'] ?? '')).filter(Boolean),
  );
  if (adGroupIds.size) {
    const scoped = all.filter(k => adGroupIds.has(k.adGroupId));
    logger.debug(`dayparting: dpId=${dayPartingId} scoped to ${scoped.length}/${all.length} keywords by ad-group selection`);
    return scoped;
  }

  return all;
}

// ─── baseline state ───────────────────────────────────────────────────────────

interface BidState {
  keywordId:         string;
  originalBid:       number;   // pre-day-parting bid; written once, never updated
  appliedMultiplier: number;   // multiplier currently in effect (1.0 = neutral)
  lastRunDate:       string;
  lastRunHour:       string;
}

/**
 * The keyword baselines for one schedule. Replaces the old getRecentHistory(), which inferred
 * the "original" bid from the trailing 70 minutes of log rows — the root cause of both the
 * compounding decay and the hourly revert ping-pong. See day_parting_bid_state.ts.
 */
async function getBidState(
  pool: Pool,
  dayPartingId: number,
  marketplaceId: string,
): Promise<Map<string, BidState>> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, original_bid, applied_multiplier,
            DATE_FORMAT(last_run_date, '%Y-%m-%d') AS last_run_date, last_run_hour
     FROM day_parting_bid_state
     WHERE day_parting_id = ? AND marketplace_id = ?`,
    [dayPartingId, marketplaceId],
  );
  return new Map(rows.map(r => [String(r['keyword_id']), {
    keywordId:         String(r['keyword_id']),
    originalBid:       Number(r['original_bid'] ?? 0),
    appliedMultiplier: Number(r['applied_multiplier'] ?? 1),
    lastRunDate:       String(r['last_run_date'] ?? ''),
    lastRunHour:       String(r['last_run_hour'] ?? ''),
  }]));
}

/**
 * Upserts baselines after a successful push. `original_bid` is deliberately excluded from the
 * ON DUPLICATE KEY UPDATE list — once captured it must never move, or compounding returns.
 */
async function saveBidState(
  pool: Pool,
  dayPartingId: number,
  marketplaceId: string,
  runDate: string,
  runHour: string,
  entries: Array<{ keywordId: string; campaignId: string; originalBid: number; appliedBid: number; multiplier: number }>,
): Promise<void> {
  if (!entries.length) return;
  const now = Math.floor(Date.now() / 1000);
  const CHUNK = 500;

  for (let i = 0; i < entries.length; i += CHUNK) {
    const batch = entries.slice(i, i + CHUNK);
    await pool.query(
      `INSERT INTO day_parting_bid_state
         (day_parting_id, marketplace_id, campaign_id, keyword_id, original_bid,
          applied_bid, applied_multiplier, last_run_date, last_run_hour, created_at, updated_at)
       VALUES ${batch.map(() => '(?,?,?,?,?, ?,?,?,?,?,?)').join(',')}
       ON DUPLICATE KEY UPDATE
         applied_bid        = VALUES(applied_bid),
         applied_multiplier = VALUES(applied_multiplier),
         last_run_date      = VALUES(last_run_date),
         last_run_hour      = VALUES(last_run_hour),
         updated_at         = VALUES(updated_at)`,
      batch.flatMap(e => [
        dayPartingId, marketplaceId, e.campaignId, e.keywordId, e.originalBid,
        e.appliedBid, e.multiplier, runDate, runHour, now, now,
      ]),
    );
  }
}

// ─── apply target bids ────────────────────────────────────────────────────────

/**
 * Pushes `target = originalBid * multiplier` for every keyword that isn't already there.
 *
 * This single function replaces the old applyMultiplier() / revertBids() pair. Reverting is no
 * longer a distinct operation — it is just this function called with multiplier 1.0, which
 * yields target === originalBid. Collapsing the two paths is what removes the ping-pong: there
 * is no longer a "revert" record whose old/new columns can be read back inverted, because
 * nothing is ever read back. `originalBid` comes from day_parting_bid_state, never from the
 * live bid, so a repeat run cannot compound.
 */
async function applyTargetBids(
  pool: Pool,
  client: AmazonAdvertisingClient,
  dayPartingId: number,
  marketplaceId: string,
  keywords: KeywordBid[],
  state: Map<string, BidState>,
  multiplier: number,
  runDate: string,
  runHour: string,
  bidCeiling: number | null = null,
  remarkNote = '',
  bidFloor: number | null = null,
  accountMaxBid: number | null = null,
): Promise<{ changed: number; skipped: number }> {
  // Day-parting multiplies live bids every hour, so it is the single biggest writer of
  // bids in the product. Rounding in the wrong precision here would misstate more bids
  // than anywhere else in the codebase.
  const { minBid, decimals } = getBidLimits(marketplaceId);
  const floor  = minBid ?? MIN_BID;
  const cur    = currencySymbolFor(marketplaceId);
  const factor = 10 ** decimals;

  const updates: Array<{ keywordId: string; bid: number }> = [];
  const histEntries: HistoryEntry[] = [];
  const stateEntries: Parameters<typeof saveBidState>[5] = [];
  let skipped = 0;

  for (const kw of keywords) {
    const prior = state.get(kw.keywordId);
    // First touch: today's live bid IS the baseline. Every later cycle reuses it.
    const originalBid = prior?.originalBid && prior.originalBid > 0
      ? prior.originalBid
      : kw.currentBid;

    let targetBid = Math.max(Math.round(originalBid * multiplier * factor) / factor, floor);
    // Autopilot schedules carry a ceiling. It caps boosts only — never pulls a keyword below
    // the bid the seller set, which may itself be above the ceiling.
    // Autopilot schedules also carry the floor: cuts stop there. See applyScheduleBidLimits.
    const limited = applyScheduleBidLimits(targetBid, originalBid, bidFloor, bidCeiling);
    targetBid = limited.bid;
    // The seller's max bid for Sponsored Products (account_max_bids) wins over every boost,
    // and over a restore to an original bid that was above it.
    const heldAtMax = capBid(targetBid, accountMaxBid, decimals);
    const maxNote = heldAtMax !== targetBid ? ` (held at your max bid ${cur}${heldAtMax.toFixed(decimals)})` : '';
    targetBid = heldAtMax;
    const capNote = maxNote || (limited.limitedBy === 'ceiling'
      ? ` (capped at bid ceiling ${cur}${targetBid.toFixed(decimals)})`
      : limited.limitedBy === 'floor'
        ? ` (held at bid floor ${cur}${targetBid.toFixed(decimals)})`
        : '');

    // Already where it should be. Still record the baseline on first touch so the next cycle
    // has something to multiply, otherwise a keyword whose window multiplier happens to leave
    // the bid unchanged would never get a baseline at all.
    if (Math.abs(targetBid - kw.currentBid) < BID_EPSILON) {
      skipped++;
      if (!prior) {
        stateEntries.push({
          keywordId: kw.keywordId, campaignId: kw.campaignId,
          originalBid, appliedBid: kw.currentBid, multiplier,
        });
      }
      continue;
    }

    updates.push({ keywordId: kw.keywordId, bid: targetBid });
    histEntries.push({
      campaignId: kw.campaignId, campaignName: kw.campaignName,
      adGroupId: kw.adGroupId,  adGroupName: kw.adGroupName,
      keywordId: kw.keywordId,  keywordText: kw.keywordText, matchType: kw.matchType,
      oldBid: kw.currentBid, newBid: targetBid,
      remark: (multiplier === 1.0
        ? `window end, restored to original bid ${cur}${originalBid.toFixed(2)}`
        : `window × ${multiplier} of original ${cur}${originalBid.toFixed(2)}`) + capNote + remarkNote,
    });
    stateEntries.push({
      keywordId: kw.keywordId, campaignId: kw.campaignId,
      originalBid, appliedBid: targetBid, multiplier,
    });
  }

  if (!updates.length) {
    // Persist first-touch baselines even when no bid moved.
    await saveBidState(pool, dayPartingId, marketplaceId, runDate, runHour, stateEntries);
    return { changed: 0, skipped };
  }

  const results = await client.bulkUpdateKeywordBids(updates);
  // normalizeUpdateResponse folds the entity id into `campaignId` for every entity type, so a
  // keyword id can arrive under either key. Read both or every row looks like a failure.
  const failedIds = new Set(
    results
      .filter(r => String(r.code ?? '').toUpperCase() !== 'SUCCESS')
      .map(r => String(r.keywordId ?? r.campaignId ?? '')),
  );
  if (failedIds.size) {
    logger.warn(
      `dayparting: Amazon rejected ${failedIds.size}/${updates.length} bid updates dpId=${dayPartingId}`,
    );
  }

  // Only record state and history for bids Amazon actually accepted — otherwise the baseline
  // would claim a bid is applied when the live value never changed.
  const accepted = new Set(updates.map(u => u.keywordId).filter(id => !failedIds.has(id)));
  const appliedBids = new Map(updates.map(u => [u.keywordId, u.bid]));

  await writeDaypartingHistory(
    pool, dayPartingId, marketplaceId,
    histEntries.filter(h => accepted.has(h.keywordId)),
    runDate, runHour,
  );
  await saveBidState(
    pool, dayPartingId, marketplaceId, runDate, runHour,
    stateEntries.filter(s => accepted.has(s.keywordId) || !appliedBids.has(s.keywordId)),
  );

  // Keep all_targeting_list in sync, batched — one CASE update per 500 rather than one query
  // per keyword.
  const synced = [...accepted];
  const CHUNK = 500;
  for (let i = 0; i < synced.length; i += CHUNK) {
    const batch = synced.slice(i, i + CHUNK);
    await pool.query(
      `UPDATE all_targeting_list
       SET keyword_bid = CASE keyword_id ${batch.map(() => 'WHEN ? THEN ?').join(' ')} END,
           updated_at = UNIX_TIMESTAMP()
       WHERE marketplace_id = ? AND keyword_id IN (${batch.map(() => '?').join(',')})`,
      [
        ...batch.flatMap(id => [id, appliedBids.get(id) ?? floor]),
        marketplaceId,
        ...batch,
      ],
    ).catch(err => logger.warn(`dayparting: all_targeting_list sync failed: ${err.message}`));
  }

  logger.info(
    `dayparting: set ${accepted.size} bids to ×${multiplier} of original dpId=${dayPartingId}` +
    (skipped ? ` (${skipped} already correct)` : ''),
  );
  return { changed: accepted.size, skipped };
}

// ─── budget pacing ────────────────────────────────────────────────────────────

/**
 * Once this share of a campaign's daily budget is gone, boosts stop for the rest of the day:
 * a raised bid buys fewer clicks with what is left, and the campaign runs dry sooner. Pacing
 * only ever holds a multiplier at 1.0 — it never pushes a bid below what the schedule says.
 */
export const PACING_HOLD_PCT = 80;

/**
 * Today's budget usage (percent) from Marketing Stream, or null when there is no reading from
 * TODAY in the schedule's timezone — usage resets at local midnight, so yesterday's 95% must
 * not hold this morning's boosts.
 */
async function todaysBudgetUsage(pool: Pool, campaignId: string, tz: string, runDate: string): Promise<number | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT budget_usage_percentage, DATE_FORMAT(usage_updated_at, '%Y-%m-%dT%H:%i:%sZ') AS at
     FROM ams_budget_usage WHERE budget_scope_type = 'CAMPAIGN' AND budget_scope_id = ? LIMIT 1`,
    [campaignId],
  ).catch(() => [[] as RowDataPacket[], null]);
  const r = (rows as RowDataPacket[])[0];
  if (!r) return null;
  try {
    const readingDate = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(String(r['at'])));
    return readingDate === runDate ? Number(r['budget_usage_percentage'] ?? 0) : null;
  } catch {
    return null;
  }
}

// ─── per-schedule execution ───────────────────────────────────────────────────

async function processSchedule(
  pool: Pool,
  data: DaypartingJobData,
  dp: RowDataPacket,
  neutral: boolean,
): Promise<void> {
  const dpId       = Number(dp['id']);
  const campaignId = String(dp['campaign_id'] ?? '');

  // Timezone precedence: the adv_day_parting column, then the marketplace's zone, then UTC.
  // The old code read it only from schedule_data — which the write path hardcodes to 'UTC' —
  // so every schedule ran on UTC hours regardless of where the marketplace actually is.
  const rawSchedule = safeJson<Record<string, unknown>>(dp['schedule_data'], {});
  const timezone    = String(dp['timezone'] ?? '').trim()
    || TIMEZONE_BY_MARKETPLACE[data.marketplaceId]
    || 'UTC';
  const schedule    = { ...normalizeSchedule(rawSchedule), timezone };
  // A paused subscription runs at 1.0: the first run puts every keyword back on its
  // original bid, and later runs are no-ops — rather than freezing whatever boost or
  // cut happened to be live when the pause began.
  let multiplier    = neutral ? 1.0 : getCurrentMultiplier(schedule);

  // Hour key is in the SCHEDULE's timezone, so the idempotency stamp lines up with the window
  // boundaries rather than with UTC midnight.
  const { date: runDate, hour: runHour } = localDateHour(timezone);

  // Budget pacing — Autopilot schedules only (the ones carrying a bid ceiling).
  let remarkNote = '';
  const isAutopilot = dp['bid_ceiling'] != null;
  if (isAutopilot && multiplier > 1) {
    const usage = await todaysBudgetUsage(pool, campaignId, timezone, runDate);
    if (usage != null && usage >= PACING_HOLD_PCT) {
      multiplier = 1.0;
      remarkNote = ` (budget pacing: ${usage.toFixed(0)}% of today's budget spent, boost held)`;
    }
  }

  const state = await getBidState(pool, dpId, data.marketplaceId);

  // ── Idempotency ──
  // A second run in the same local hour at the same multiplier is a no-op. This is what makes
  // a duplicate scheduler harmless: the stale `0 * * * *` entry and the jittered one can both
  // fire and only the first does any work.
  const alreadyRan = state.size > 0 && [...state.values()].every(
    s => s.lastRunDate === runDate && s.lastRunHour === runHour && s.appliedMultiplier === multiplier,
  );
  if (alreadyRan) {
    logger.debug(`dayparting: dpId=${dpId} already ran for ${runDate} ${runHour} ×${multiplier}, skipping`);
    return;
  }

  // Nothing to do: neutral multiplier and nothing was ever adjusted away from its baseline.
  const anythingAdjusted = [...state.values()].some(s => s.appliedMultiplier !== 1.0);
  if (multiplier === 1.0 && !anythingAdjusted) return;

  // A keyword still held by a stopped schedule's state is mid-restore: its live bid is
  // multiplied, so baselining it now would pin the wrong "original". Picked up next hour.
  const pending = await pendingRestoreKeywordIds(pool, data.marketplaceId);
  const keywords = (await scopedKeywordsForSchedule(pool, dpId, campaignId, data.marketplaceId))
    .filter(k => state.has(k.keywordId) || !pending.has(k.keywordId));
  if (!keywords.length) {
    logger.debug(`dayparting: no enabled keywords in scope for campaign=${campaignId} dpId=${dpId}`);
    return;
  }

  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  await applyTargetBids(
    pool, client, dpId, data.marketplaceId, keywords, state, multiplier, runDate, runHour,
    dp['bid_ceiling'] != null ? Number(dp['bid_ceiling']) : null,
    remarkNote,
    dp['bid_floor'] != null ? Number(dp['bid_floor']) : null,
    (await maxBidResolver(data.dbName, data.marketplaceId))('SP'),
  );
}

// ─── main job ─────────────────────────────────────────────────────────────────

async function runDaypartingExecution(data: DaypartingJobData, neutral: boolean): Promise<void> {
  const pool = getTenantPool(data.dbName);

  // Restore bids held by schedules that are no longer running — before anything else, so an
  // active schedule never baselines a keyword whose bid is still multiplied.
  await daypartingRestoreService.restoreOrphanedBids(data.dbName, data.marketplaceId);

  const [dpRows] = await pool.query<RowDataPacket[]>(
    // SELECT * rather than naming bid_ceiling: a tenant the column backfill has not reached
    // must keep executing, and this query's error handler would otherwise silently stop it.
    `SELECT *
     FROM adv_day_parting
     WHERE marketplace_id = ? AND status = 'ACTIVE' AND deleted_at IS NULL`,
    [data.marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);

  const schedules = dpRows as RowDataPacket[];
  if (!schedules.length) return;

  logger.info(
    `dayparting: processing ${schedules.length} schedule(s) ` +
    `userId=${data.userId} marketplace=${data.marketplaceId}`,
  );

  for (const dp of schedules) {
    try {
      await processSchedule(pool, data, dp, neutral);
    } catch (err) {
      logger.error(
        `dayparting: schedule ${dp['id']} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

// ─── worker ───────────────────────────────────────────────────────────────────

let lastError = '';

const daypartingWorker = new Worker<DaypartingJobData>(
  QUEUE_NAMES.DAYPARTING_EXECUTION,
  async (job) => {
    if (await dataFetchGate.shouldSkip(job.data.userId, 'dayparting-execution')) return;
    await runDaypartingExecution(job.data, await subscriptionPauseGate.isPaused(job.data.userId));
  },
  { connection: redisConnection, concurrency: 2, autorun: false },
);

daypartingWorker.on('completed', (job) => {
  logger.info(`dayparting-execution completed jobId=${job.id} userId=${job.data.userId}`);
});

daypartingWorker.on('failed', (job, err) => {
  logger.error(`dayparting-execution failed jobId=${job?.id}: ${err.message}`);
});

daypartingWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`dayparting-execution worker error: ${text}`);
});

void daypartingWorker.run().catch((err) => {
  logger.error(`dayparting-execution worker failed to start: ${String(err)}`);
});

export { daypartingWorker };
