/**
 * dayparting-execution.worker.ts
 *
 * Runs at the start of every hour for every active adv_day_parting schedule.
 * Applies bid multipliers when a window starts, reverts them when it ends.
 *
 * Flow per schedule:
 *   1. Parse schedule_data → DaypartingSchedule
 *   2. Compute current bid multiplier for the campaign's timezone + current time
 *   3. Check day_parting_history_logs for entries from last ~70 minutes
 *      → wasActive  = history exists (we applied a multiplier last cycle)
 *      → lastMultiplier = the multiplier we applied last time
 *   4. Entering window  (multiplier != 1.0 && !wasActive)
 *        → fetch keywords, store original bids, apply multiplier, call Amazon API
 *   5. Window ongoing   (multiplier != 1.0 && wasActive && same multiplier)
 *        → nothing to do (bids already adjusted)
 *   6. Multiplier changed (multiplier != 1.0 && wasActive && different multiplier)
 *        → apply new multiplier on top of ORIGINAL bids (from history), call Amazon API
 *   7. Leaving window   (multiplier == 1.0 && wasActive)
 *        → restore original bids from history, call Amazon API
 *
 * Requires `adv_day_parting` table (see CREATE TABLE in deploy notes).
 */

import { Worker }                         from 'bullmq';
import type { Pool, RowDataPacket }        from 'mysql2/promise';
import { redisConnection }                 from '../queues/redis.js';
import { getTenantPool }                   from '../lib/tenant-db.js';
import { AmazonAdvertisingClient }         from '../lib/amazon-advertising.client.js';
import { QUEUE_NAMES }                     from '../lib/queue.js';
import { normalizeSchedule, getCurrentMultiplier } from '../utils/dayparting.util.js';
import { logger }                          from '../utils/logger.js';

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

// ─── fetch active keywords for a campaign ────────────────────────────────────

async function getKeywordsForCampaign(
  pool: Pool,
  campaignId: string,
  marketplaceId: string,
): Promise<KeywordBid[]> {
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
    currentBid:  Math.max(Number(r['keyword_bid'] ?? 0.02), 0.02),
  }));
}

/**
 * keywordId → descriptive columns, so the "window change" and revert paths can log the same
 * campaign / ad-group / keyword detail as the "window start" path instead of blank strings.
 * The Action Log renders these columns directly; without them every revert row showed up as
 * a pair of bare numbers.
 */
function indexKeywordMeta(keywords: KeywordBid[]): Map<string, KeywordBid> {
  return new Map(keywords.map(k => [k.keywordId, k]));
}

// ─── history helpers ──────────────────────────────────────────────────────────

interface HistoryEntry {
  keywordId:    string;
  originalBid:  number;           // old_bid stored when window started
  appliedBid:   number;           // new_bid stored when window started
  multiplier:   number;           // inferred from old/new
}

/** Read the most-recent day-parting entries from the last 70 minutes. */
async function getRecentHistory(
  pool: Pool,
  dayPartingId: number,
  marketplaceId: string,
): Promise<HistoryEntry[]> {
  const cutoff = Math.floor(Date.now() / 1000) - 70 * 60; // 70 min ago (unix)
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, old_bid, new_bid
     FROM day_parting_history_logs
     WHERE day_parting_id = ? AND marketplace_id = ? AND created_at >= ?
     ORDER BY id DESC`,
    [dayPartingId, marketplaceId, cutoff],
  ).catch(() => [[] as RowDataPacket[], null]);

  // Deduplicate — keep only the most recent entry per keyword
  const seen = new Set<string>();
  const out: HistoryEntry[] = [];
  for (const r of rows as RowDataPacket[]) {
    const kid = String(r['keyword_id'] ?? '');
    if (!kid || seen.has(kid)) continue;
    seen.add(kid);
    const old = Number(r['old_bid'] ?? 0);
    const nw  = Number(r['new_bid'] ?? 0);
    out.push({
      keywordId:   kid,
      originalBid: old,
      appliedBid:  nw,
      multiplier:  old > 0 ? Math.round((nw / old) * 100) / 100 : 1.0,
    });
  }
  return out;
}

async function writeHistory(
  pool: Pool,
  dayPartingId: number,
  marketplaceId: string,
  entries: Array<{
    campaignId: string; campaignName: string;
    adGroupId: string; adGroupName: string;
    keywordId: string; keywordText: string; matchType: string;
    oldBid: number; newBid: number;
    remark: string;
  }>,
): Promise<void> {
  if (!entries.length) return;
  const now = Math.floor(Date.now() / 1000);
  const td  = todayDate();
  const hr  = nowHour();

  for (const e of entries) {
    await pool.query(
      `INSERT INTO day_parting_history_logs
         (date, day_parting_id, campaign_id, campaign_name,
          ad_group_id, ad_group_name, keyword_id, keyword_text, match_type,
          old_bid, new_bid, remark, marketplace_id, time, status, created_at, updated_at)
       VALUES (?,?,?,?, ?,?,?,?,?, ?,?,?,?,?,?, ?,?)`,
      [
        td, dayPartingId,
        e.campaignId, e.campaignName,
        e.adGroupId, e.adGroupName,
        e.keywordId, e.keywordText, e.matchType,
        e.oldBid, e.newBid, e.remark,
        marketplaceId, hr, 1,
        now, now,
      ],
    ).catch(err => logger.warn(`dayparting: history insert failed: ${err.message}`));
  }
}

// ─── apply / revert bids ──────────────────────────────────────────────────────

async function applyMultiplier(
  pool: Pool,
  client: AmazonAdvertisingClient,
  dayPartingId: number,
  marketplaceId: string,
  keywords: KeywordBid[],
  multiplier: number,
  label: string,
): Promise<void> {
  const updates: Array<{ keywordId: string; bid: number }> = [];
  const histEntries: Parameters<typeof writeHistory>[3] = [];

  for (const kw of keywords) {
    const newBid = Math.max(
      Math.round(kw.currentBid * multiplier * 100) / 100,
      0.02,
    );
    if (newBid === kw.currentBid) continue;

    updates.push({ keywordId: kw.keywordId, bid: newBid });
    histEntries.push({
      campaignId: kw.campaignId, campaignName: kw.campaignName,
      adGroupId: kw.adGroupId,  adGroupName: kw.adGroupName,
      keywordId: kw.keywordId,  keywordText: kw.keywordText, matchType: kw.matchType,
      oldBid: kw.currentBid, newBid,
      remark: `${label} × ${multiplier}`,
    });
  }

  if (!updates.length) return;

  await client.bulkUpdateKeywordBids(updates);
  await writeHistory(pool, dayPartingId, marketplaceId, histEntries);

  // Keep all_targeting_list in sync
  for (const u of updates) {
    await pool.query(
      `UPDATE all_targeting_list SET keyword_bid = ?, updated_at = UNIX_TIMESTAMP()
       WHERE keyword_id = ? AND marketplace_id = ?`,
      [u.bid, u.keywordId, marketplaceId],
    ).catch(() => null);
  }

  logger.info(
    `dayparting: applied ${label} multiplier=${multiplier} to ${updates.length} keywords dpId=${dayPartingId}`,
  );
}

async function revertBids(
  pool: Pool,
  client: AmazonAdvertisingClient,
  dayPartingId: number,
  marketplaceId: string,
  history: HistoryEntry[],
  campaignId: string,
  meta: Map<string, KeywordBid>,
): Promise<void> {
  if (!history.length) return;

  const updates = history
    .filter(h => h.originalBid > 0)
    .map(h => ({ keywordId: h.keywordId, bid: h.originalBid }));

  if (!updates.length) return;

  await client.bulkUpdateKeywordBids(updates);

  // Keep all_targeting_list in sync
  for (const u of updates) {
    await pool.query(
      `UPDATE all_targeting_list SET keyword_bid = ?, updated_at = UNIX_TIMESTAMP()
       WHERE keyword_id = ? AND marketplace_id = ?`,
      [u.bid, u.keywordId, marketplaceId],
    ).catch(() => null);
  }

  // Log the revert. Goes through writeHistory so revert rows carry the same campaign /
  // ad-group / keyword columns as apply rows — the Action Log renders those directly, and
  // omitting them here is what left every revert row showing only a pair of bids.
  await writeHistory(
    pool,
    dayPartingId,
    marketplaceId,
    history.filter(x => x.originalBid > 0).map(h => {
      const m = meta.get(h.keywordId);
      return {
        campaignId:  m?.campaignId   ?? campaignId,
        campaignName:m?.campaignName ?? '',
        adGroupId:   m?.adGroupId    ?? '',
        adGroupName: m?.adGroupName  ?? '',
        keywordId:   h.keywordId,
        keywordText: m?.keywordText  ?? '',
        matchType:   m?.matchType    ?? '',
        oldBid: h.appliedBid,
        newBid: h.originalBid,
        remark: 'window ended — reverted to original bid',
      };
    }),
  );

  logger.info(
    `dayparting: reverted ${updates.length} bids to original dpId=${dayPartingId}`,
  );
}

// ─── per-schedule execution ───────────────────────────────────────────────────

async function processSchedule(
  pool: Pool,
  data: DaypartingJobData,
  dp: RowDataPacket,
): Promise<void> {
  const dpId = Number(dp['id']);

  const rawSchedule = safeJson<Record<string, unknown>>(dp['schedule_data'], {});
  const schedule    = normalizeSchedule(rawSchedule);
  const multiplier  = getCurrentMultiplier(schedule);
  const campaignId  = String(dp['campaign_id'] ?? '');
  const campaignName= String(dp['campaign_name'] ?? '');

  const history = await getRecentHistory(pool, dpId, data.marketplaceId);
  const wasActive   = history.length > 0;
  const lastMultiplier = wasActive
    ? (history[0]?.multiplier ?? 1.0)
    : 1.0;

  // Nothing to do if both sides are neutral
  if (multiplier === 1.0 && !wasActive) return;
  // Window ongoing at an unchanged multiplier — bids are already where they should be.
  // Returning here keeps the keyword fetch below off the common no-op path.
  if (multiplier !== 1.0 && wasActive && multiplier === lastMultiplier) return;

  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);

  // Fetched once and shared by the three acting branches: the "window start" path needs the
  // live bids, and the other two need the descriptive columns (campaign / ad-group / keyword /
  // match type) so their log rows are readable in the Action Log rather than blank.
  const keywords = await getKeywordsForCampaign(pool, campaignId, data.marketplaceId);
  const meta     = indexKeywordMeta(keywords);

  if (multiplier !== 1.0 && !wasActive) {
    // ── Window starting — apply multiplier to the live bids ──
    if (!keywords.length) {
      logger.debug(`dayparting: no enabled keywords for campaign=${campaignId} dpId=${dpId}`);
      return;
    }
    await applyMultiplier(pool, client, dpId, data.marketplaceId, keywords, multiplier, 'window start');

  } else if (multiplier !== 1.0 && wasActive && multiplier !== lastMultiplier) {
    // ── Multiplier changed (new window slot) — re-apply from ORIGINAL bids ──
    // Bids come from history (the pre-window value); everything else comes from `meta` so the
    // row is self-describing.
    const originalKeywords: KeywordBid[] = history.map(h => {
      const m = meta.get(h.keywordId);
      return {
        keywordId:   h.keywordId,
        keywordText: m?.keywordText  ?? '',
        matchType:   m?.matchType    ?? '',
        adGroupId:   m?.adGroupId    ?? '',
        adGroupName: m?.adGroupName  ?? '',
        campaignId,
        campaignName: m?.campaignName ?? campaignName,
        currentBid:  h.originalBid,   // apply multiplier against the original bid
      };
    });
    await applyMultiplier(pool, client, dpId, data.marketplaceId, originalKeywords, multiplier, 'window change');

  } else if (multiplier === 1.0 && wasActive) {
    // ── Window ended — revert to original bids ──
    await revertBids(pool, client, dpId, data.marketplaceId, history, campaignId, meta);

  }
  // else: multiplier unchanged and was already active → nothing to do
}

// ─── main job ─────────────────────────────────────────────────────────────────

async function runDaypartingExecution(data: DaypartingJobData): Promise<void> {
  const pool = getTenantPool(data.dbName);

  const [dpRows] = await pool.query<RowDataPacket[]>(
    `SELECT id, campaign_id, campaign_name, timezone, schedule_data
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
      await processSchedule(pool, data, dp);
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
  async (job) => { await runDaypartingExecution(job.data); },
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
