/**
 * Puts keyword bids back to their pre-day-parting value when the schedule that changed them is
 * no longer running.
 *
 * The hourly executor only reads ACTIVE adv_day_parting rows, and every bid it moves is pinned in
 * day_parting_bid_state against that row's id. So when a schedule is switched off, deleted, or
 * re-saved (which re-inserts its adv_day_parting row under a new id), its state rows become
 * ORPHANS: still recording a multiplied bid, with nothing left that would ever restore it. The
 * keyword then sits at e.g. ×0.6 indefinitely — and a re-saved schedule would capture that
 * reduced bid as its new "original".
 *
 * This sweep restores orphans to `original_bid` and deletes them. It runs at the start of every
 * hourly execution job, and best-effort immediately after any status change, delete or re-save.
 */
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { getBidLimits, roundBidForMarketplace } from '../utils/bid-limits.util.js';
import { capBid } from '../utils/max-bid.util.js';
import { maxBidResolver } from '../repositories/max-bid.repository.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { logger } from '../utils/logger.js';

export interface HistoryEntry {
  campaignId: string; campaignName: string;
  adGroupId: string; adGroupName: string;
  keywordId: string; keywordText: string; matchType: string;
  oldBid: number; newBid: number;
  remark: string;
}

export async function writeDaypartingHistory(
  pool: Pool,
  dayPartingId: number,
  marketplaceId: string,
  entries: HistoryEntry[],
  runDate: string,
  runHour: string,
): Promise<void> {
  if (!entries.length) return;
  const now = Math.floor(Date.now() / 1000);
  const CHUNK = 500;

  for (let i = 0; i < entries.length; i += CHUNK) {
    const batch = entries.slice(i, i + CHUNK);
    await pool.query(
      `INSERT INTO day_parting_history_logs
         (date, day_parting_id, campaign_id, campaign_name,
          ad_group_id, ad_group_name, keyword_id, keyword_text, match_type,
          old_bid, new_bid, remark, marketplace_id, time, status, created_at, updated_at)
       VALUES ${batch.map(() => '(?,?,?,?, ?,?,?,?,?, ?,?,?,?,?,?, ?,?)').join(',')}`,
      batch.flatMap(e => [
        runDate, dayPartingId,
        e.campaignId, e.campaignName,
        e.adGroupId, e.adGroupName,
        e.keywordId, e.keywordText, e.matchType,
        e.oldBid, e.newBid, e.remark,
        marketplaceId, runHour, 1,
        now, now,
      ]),
    ).catch(err => logger.warn(`dayparting: history insert failed: ${err.message}`));
  }
}

/**
 * Keyword ids in this marketplace whose bid is still held by an orphaned state row. The executor
 * must not baseline these yet — the live bid is still multiplied.
 */
export async function pendingRestoreKeywordIds(pool: Pool, marketplaceId: string): Promise<Set<string>> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT s.keyword_id FROM day_parting_bid_state s
     WHERE s.marketplace_id = ? AND s.applied_multiplier <> 1
       AND s.day_parting_id NOT IN (
         SELECT id FROM adv_day_parting
         WHERE marketplace_id = ? AND status = 'ACTIVE' AND deleted_at IS NULL)`,
    [marketplaceId, marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);
  return new Set((rows as RowDataPacket[]).map(r => String(r['keyword_id'])));
}

const running = new Set<string>();

async function restoreMarketplace(dbName: string, marketplaceId: string): Promise<number> {
  const pool = getTenantPool(dbName);

  const [orphans] = await pool.query<RowDataPacket[]>(
    `SELECT s.id, s.day_parting_id, s.keyword_id, s.campaign_id, s.original_bid,
            s.applied_bid, s.applied_multiplier
     FROM day_parting_bid_state s
     WHERE s.marketplace_id = ?
       AND s.day_parting_id NOT IN (
         SELECT id FROM adv_day_parting
         WHERE marketplace_id = ? AND status = 'ACTIVE' AND deleted_at IS NULL)`,
    [marketplaceId, marketplaceId],
  );
  if (!orphans.length) return 0;

  // Neutral orphans hold nothing back from the live bid — just tidy them away.
  const neutralIds = orphans.filter(o => Number(o['applied_multiplier']) === 1).map(o => Number(o['id']));
  let adjusted = orphans.filter(o => Number(o['applied_multiplier']) !== 1 && Number(o['original_bid']) > 0);
  if (neutralIds.length) {
    await pool.query(`DELETE FROM day_parting_bid_state WHERE id IN (?)`, [neutralIds]);
  }
  if (!adjusted.length) return 0;

  // A keyword an ACTIVE schedule already tracks (the schedule was re-saved) is not restored —
  // that would undo the live schedule for an hour. Its true baseline is merged instead: the
  // oldest orphan's original_bid replaces the active row's, which may have been captured from
  // an already-multiplied bid before this sweep existed.
  const [activeRows] = await pool.query<RowDataPacket[]>(
    `SELECT s.id, s.keyword_id FROM day_parting_bid_state s
     WHERE s.marketplace_id = ? AND s.keyword_id IN (?)
       AND s.day_parting_id IN (
         SELECT id FROM adv_day_parting
         WHERE marketplace_id = ? AND status = 'ACTIVE' AND deleted_at IS NULL)`,
    [marketplaceId, [...new Set(adjusted.map(o => String(o['keyword_id'])))], marketplaceId],
  );
  const managed = new Map((activeRows as RowDataPacket[]).map(r => [String(r['keyword_id']), Number(r['id'])]));
  if (managed.size) {
    const oldestFirst = [...adjusted].sort((a, b) => Number(a['id']) - Number(b['id']));
    const merged = new Set<string>();
    for (const o of oldestFirst) {
      const kw = String(o['keyword_id']);
      const activeId = managed.get(kw);
      if (activeId === undefined || merged.has(kw)) continue;
      merged.add(kw);
      await pool.query(`UPDATE day_parting_bid_state SET original_bid = ? WHERE id = ?`, [Number(o['original_bid']), activeId]);
    }
    const mergedOrphanIds = adjusted.filter(o => managed.has(String(o['keyword_id']))).map(o => Number(o['id']));
    await pool.query(`DELETE FROM day_parting_bid_state WHERE id IN (?)`, [mergedOrphanIds]);
    adjusted = adjusted.filter(o => !managed.has(String(o['keyword_id'])));
    if (!adjusted.length) return 0;
  }

  const keywordIds = [...new Set(adjusted.map(o => String(o['keyword_id'])))];
  const [meta] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, COALESCE(keyword, targeting) AS keyword_text, match_type,
            ad_group_id, ad_group_name, campaign_id, campaign_name, keyword_bid
     FROM all_targeting_list
     WHERE marketplace_id = ? AND keyword_id IN (?)
     GROUP BY keyword_id`,
    [marketplaceId, keywordIds],
  ).catch(() => [[] as RowDataPacket[], null]);
  const byKeyword = new Map((meta as RowDataPacket[]).map(r => [String(r['keyword_id']), r]));

  // One keyword can have several orphans (re-saved more than once). The OLDEST row carries the
  // true pre-day-parting bid; later ones may have captured an already-multiplied value.
  // Never back above the seller's max bid (account_max_bids).
  const maxSp = (await maxBidResolver(dbName, marketplaceId))('SP');
  const restoreTo = new Map<string, { orphan: RowDataPacket; bid: number }>();
  for (const o of [...adjusted].sort((a, b) => Number(a['id']) - Number(b['id']))) {
    const kw = String(o['keyword_id']);
    if (!restoreTo.has(kw)) restoreTo.set(kw, { orphan: o, bid: capBid(roundBidForMarketplace(Number(o['original_bid']), marketplaceId), maxSp, getBidLimits(marketplaceId).decimals) });
  }

  const updates = [...restoreTo.entries()].map(([keywordId, v]) => ({ keywordId, bid: v.bid }));
  const client = new AmazonAdvertisingClient(dbName, marketplaceId);
  const results = await client.bulkUpdateKeywordBids(updates);
  const failed = new Set(
    results
      .filter(r => String(r.code ?? '').toUpperCase() !== 'SUCCESS')
      .map(r => String(r.keywordId ?? r.campaignId ?? '')),
  );
  const accepted = updates.filter(u => !failed.has(u.keywordId));

  const now = new Date();
  const runDate = now.toISOString().slice(0, 10);
  const runHour = `${String(now.getUTCHours()).padStart(2, '0')}:00`;
  const byDp = new Map<number, HistoryEntry[]>();
  for (const u of accepted) {
    const { orphan } = restoreTo.get(u.keywordId)!;
    const m = byKeyword.get(u.keywordId);
    const dpId = Number(orphan['day_parting_id']);
    const list = byDp.get(dpId) ?? [];
    list.push({
      campaignId: String(m?.['campaign_id'] ?? orphan['campaign_id'] ?? ''),
      campaignName: String(m?.['campaign_name'] ?? ''),
      adGroupId: String(m?.['ad_group_id'] ?? ''),
      adGroupName: String(m?.['ad_group_name'] ?? ''),
      keywordId: u.keywordId,
      keywordText: String(m?.['keyword_text'] ?? ''),
      matchType: String(m?.['match_type'] ?? ''),
      oldBid: Number(m?.['keyword_bid'] ?? orphan['applied_bid'] ?? 0),
      newBid: u.bid,
      remark: `schedule stopped, restored to original bid ${currencySymbolFor(marketplaceId)}${u.bid.toFixed(2)}`,
    });
    byDp.set(dpId, list);
  }
  for (const [dpId, entries] of byDp) {
    await writeDaypartingHistory(pool, dpId, marketplaceId, entries, runDate, runHour);
  }

  if (accepted.length) {
    const acceptedIds = accepted.map(u => u.keywordId);
    await pool.query(
      `UPDATE all_targeting_list
       SET keyword_bid = CASE keyword_id ${accepted.map(() => 'WHEN ? THEN ?').join(' ')} END,
           updated_at = UNIX_TIMESTAMP()
       WHERE marketplace_id = ? AND keyword_id IN (?)`,
      [...accepted.flatMap(u => [u.keywordId, u.bid]), marketplaceId, acceptedIds],
    ).catch(err => logger.warn(`dayparting-restore: all_targeting_list sync failed: ${err.message}`));

    // Every orphan of an accepted keyword goes — rejected ones stay for the next sweep.
    const orphanIds = adjusted.filter(o => acceptedIds.includes(String(o['keyword_id']))).map(o => Number(o['id']));
    await pool.query(`DELETE FROM day_parting_bid_state WHERE id IN (?)`, [orphanIds]);
  }

  if (failed.size) {
    logger.warn(`dayparting-restore: Amazon rejected ${failed.size}/${updates.length} restores mkt=${marketplaceId} db=${dbName}, will retry next hour`);
  }
  logger.info(`dayparting-restore: restored ${accepted.length} keyword bid(s) mkt=${marketplaceId} db=${dbName}`);
  return accepted.length;
}

export const daypartingRestoreService = {
  /** Restores orphaned bids for one marketplace, or every marketplace when omitted. Never throws. */
  async restoreOrphanedBids(dbName: string, marketplaceId?: string): Promise<number> {
    let marketplaces: string[];
    if (marketplaceId) {
      marketplaces = [marketplaceId];
    } else {
      const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
        `SELECT DISTINCT marketplace_id FROM day_parting_bid_state`,
      ).catch(() => [[] as RowDataPacket[], null]);
      marketplaces = (rows as RowDataPacket[]).map(r => String(r['marketplace_id']));
    }

    let restored = 0;
    for (const mkt of marketplaces) {
      const key = `${dbName}|${mkt}`;
      if (running.has(key)) continue;
      running.add(key);
      try {
        restored += await restoreMarketplace(dbName, mkt);
      } catch (err) {
        logger.warn(`dayparting-restore: failed mkt=${mkt} db=${dbName}: ${(err as Error).message}`);
      } finally {
        running.delete(key);
      }
    }
    return restored;
  },
};
