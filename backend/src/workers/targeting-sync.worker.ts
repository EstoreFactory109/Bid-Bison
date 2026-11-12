import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { logger } from '../utils/logger.js';
import { dataFetchGate } from '../services/data-fetch-gate.service.js';

interface TargetingSyncJobData {
  userId: string;
  dbName: string;
}

async function syncTargetingLists(data: TargetingSyncJobData): Promise<void> {
  const pool = getTenantPool(data.dbName);
  const nowSec = Math.floor(Date.now() / 1000);
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  const cutoff = thirtyDaysAgo.toISOString().slice(0, 10);

  // ── Rebuild all_targeting_list ──────────────────────────────────────────────

  await pool.query(`DELETE FROM all_targeting_list WHERE report_date < ?`, [cutoff]).catch(() => null);

  // SP keywords + targets
  await pool.query(`
    INSERT INTO all_targeting_list
      (keyword_id, keyword, ad_keyword_status, campaign_name, campaign_id, campaign_type,
       campaign_status, impressions, clicks, cost_per_click, click_through_rate, cost,
       purchases7d, purchases14d, sales7d, sales14d,
       portfolio_id, keyword_bid, ad_group_name, ad_group_id,
       keyword_type, match_type, targeting, marketplace_id, profile_id, report_date,
       created_at, updated_at)
    SELECT
      keyword_id, MAX(keyword), MAX(ad_keyword_status),
      MAX(campaign_name), campaign_id, 'SPONSORED_PRODUCTS', MAX(campaign_status),
      SUM(impressions), SUM(clicks),
      ROUND(SUM(cost)/NULLIF(SUM(clicks),0), 2),
      ROUND((SUM(clicks)/NULLIF(SUM(impressions),0))*100, 2),
      ROUND(SUM(cost), 2),
      -- Each Amazon window into its own column. Both used to be filled from the 14-day
      -- columns, which left sales7d holding 14-day numbers; reads show SP on 7 days
      -- (the Amazon console's SP window), so the 7d column must hold the 7-day value.
      SUM(purchases7d), SUM(purchases14d),
      ROUND(SUM(sales7d), 2), ROUND(SUM(sales14d), 2),
      MAX(portfolio_id), MAX(keyword_bid),
      MAX(ad_group_name), MAX(ad_group_id),
      MAX(keyword_type), MAX(match_type), MAX(targeting),
      marketplace_id, MAX(profile_id), MAX(report_date),
      ?, ?
    FROM sp_targeting_report
    WHERE keyword_id IS NOT NULL AND keyword_id != ''
      AND report_date >= ?
    GROUP BY keyword_id, campaign_id, marketplace_id
    ON DUPLICATE KEY UPDATE
      impressions = VALUES(impressions), clicks = VALUES(clicks),
      cost_per_click = VALUES(cost_per_click), click_through_rate = VALUES(click_through_rate),
      cost = VALUES(cost), purchases7d = VALUES(purchases7d), purchases14d = VALUES(purchases14d),
      sales7d = VALUES(sales7d), sales14d = VALUES(sales14d),
      keyword = VALUES(keyword), ad_keyword_status = VALUES(ad_keyword_status),
      campaign_name = VALUES(campaign_name), campaign_status = VALUES(campaign_status),
      ad_group_name = VALUES(ad_group_name), ad_group_id = VALUES(ad_group_id),
      portfolio_id = VALUES(portfolio_id),
      -- keyword_bid deliberately NOT refreshed here. The report's keyword_bid is a
      -- snapshot taken when Amazon generated the report, and re-downloading an older
      -- report date re-stamps it with the bid current at download time, so this column
      -- is not a reliable view of the live bid. bid-sync reads the live entity from the
      -- Advertising API and owns this value; overwriting it here clobbered authoritative
      -- bids with stale ones every 4 hours (observed reverting a completed bid
      -- remediation within the hour). New rows still get their initial bid from the
      -- INSERT column list above, so a tenant that has never run bid-sync is unaffected.
      keyword_type = VALUES(keyword_type), match_type = VALUES(match_type),
      targeting = VALUES(targeting), report_date = VALUES(report_date),
      updated_at = VALUES(updated_at)
  `, [nowSec, nowSec, cutoff]).catch((err: Error) =>
    logger.warn(`targeting-sync: SP targeting insert failed userId=${data.userId}: ${err.message}`),
  );

  // SB keywords — sales/purchases (no 7d/14d split).
  //
  // The keyword's TEXT is read from targeting_expression, with keyword_text as a fallback.
  // Amazon's SB targeting report puts a keyword's text in targeting_expression and leaves
  // keyword_text empty: on a live account 3,856 of 3,856 rows had the text there and none in
  // keyword_text. Reading keyword_text alone stored every SB keyword with no text at all,
  // which made each one invisible to anything matching by text — the Keyword Harvesting
  // page's "already a keyword" check offered every SB keyword back to the seller.
  await pool.query(`
    INSERT INTO all_targeting_list
      (keyword_id, keyword, ad_keyword_status, campaign_name, campaign_id, campaign_type,
       campaign_status, impressions, clicks, cost_per_click, click_through_rate, cost,
       sales14d, keyword_bid, ad_group_name, ad_group_id, keyword_type, match_type,
       marketplace_id, profile_id, report_date, created_at, updated_at)
    SELECT
      keyword_id, MAX(COALESCE(NULLIF(keyword_text, ''), NULLIF(targeting_expression, ''))), MAX(ad_keyword_status),
      MAX(campaign_name), campaign_id, 'SPONSORED_BRANDS', MAX(campaign_status),
      SUM(impressions), SUM(clicks),
      ROUND(SUM(cost)/NULLIF(SUM(clicks),0), 2),
      ROUND((SUM(clicks)/NULLIF(SUM(impressions),0))*100, 2),
      ROUND(SUM(cost), 2), ROUND(SUM(sales), 2),
      MAX(keyword_bid), MAX(ad_group_name), MAX(ad_group_id),
      MAX(keyword_type), MAX(match_type),
      marketplace_id, MAX(profile_id), MAX(report_date),
      ?, ?
    FROM sb_targeting_report
    WHERE keyword_id IS NOT NULL AND keyword_id != ''
      AND report_date >= ?
    GROUP BY keyword_id, campaign_id, marketplace_id
    ON DUPLICATE KEY UPDATE
      impressions = VALUES(impressions), clicks = VALUES(clicks),
      cost_per_click = VALUES(cost_per_click), click_through_rate = VALUES(click_through_rate),
      cost = VALUES(cost), sales14d = VALUES(sales14d),
      keyword = VALUES(keyword), ad_keyword_status = VALUES(ad_keyword_status),
      campaign_name = VALUES(campaign_name), campaign_status = VALUES(campaign_status),
      ad_group_name = VALUES(ad_group_name), ad_group_id = VALUES(ad_group_id),
      -- keyword_bid deliberately NOT refreshed here. The report's keyword_bid is a
      -- snapshot taken when Amazon generated the report, and re-downloading an older
      -- report date re-stamps it with the bid current at download time, so this column
      -- is not a reliable view of the live bid. bid-sync reads the live entity from the
      -- Advertising API and owns this value; overwriting it here clobbered authoritative
      -- bids with stale ones every 4 hours (observed reverting a completed bid
      -- remediation within the hour). New rows still get their initial bid from the
      -- INSERT column list above, so a tenant that has never run bid-sync is unaffected.
      keyword_type = VALUES(keyword_type),
      match_type = VALUES(match_type), report_date = VALUES(report_date),
      updated_at = VALUES(updated_at)
  `, [nowSec, nowSec, cutoff]).catch((err: Error) =>
    logger.warn(`targeting-sync: SB targeting insert failed userId=${data.userId}: ${err.message}`),
  );

  // SD targeting — uses targeting_id/targeting_text (no keyword_id/keyword/match_type)
  await pool.query(`
    INSERT INTO all_targeting_list
      (keyword_id, keyword, ad_keyword_status, campaign_name, campaign_id, campaign_type,
       impressions, clicks, cost_per_click, click_through_rate, cost, sales14d, purchases14d,
       ad_group_name, ad_group_id, targeting_type, marketplace_id, profile_id, report_date,
       created_at, updated_at)
    SELECT
      -- The pipeline requests targetingExpression (not targetingText) for sdTargeting, so
      -- targeting_text is normally empty: fall back to the expression or every SD target is
      -- stored with no text and lists blank on the Keyword Report.
      MAX(targeting_id), MAX(COALESCE(NULLIF(targeting_text, ''), NULLIF(targeting_expression, ''))), MAX(ad_keyword_status),
      MAX(campaign_name), campaign_id, 'SPONSORED_DISPLAY',
      SUM(impressions), SUM(clicks),
      ROUND(SUM(cost)/NULLIF(SUM(clicks),0), 2),
      ROUND((SUM(clicks)/NULLIF(SUM(impressions),0))*100, 2),
      ROUND(SUM(cost), 2), ROUND(SUM(sales), 2), SUM(purchases),
      MAX(ad_group_name), MAX(ad_group_id), 'TARGETING_EXPRESSION',
      marketplace_id, MAX(profile_id), MAX(report_date),
      ?, ?
    FROM sd_targeting_report
    WHERE targeting_id IS NOT NULL AND targeting_id != ''
      AND report_date >= ?
    GROUP BY targeting_id, campaign_id, marketplace_id
    ON DUPLICATE KEY UPDATE
      impressions = VALUES(impressions), clicks = VALUES(clicks),
      cost_per_click = VALUES(cost_per_click), click_through_rate = VALUES(click_through_rate),
      cost = VALUES(cost), sales14d = VALUES(sales14d), purchases14d = VALUES(purchases14d),
      keyword = VALUES(keyword), ad_keyword_status = VALUES(ad_keyword_status),
      campaign_name = VALUES(campaign_name), ad_group_name = VALUES(ad_group_name),
      ad_group_id = VALUES(ad_group_id), targeting_type = VALUES(targeting_type),
      report_date = VALUES(report_date), updated_at = VALUES(updated_at)
  `, [nowSec, nowSec, cutoff]).catch((err: Error) =>
    logger.warn(`targeting-sync: SD targeting insert failed userId=${data.userId}: ${err.message}`),
  );

  // ── Rebuild all_search_term_list ────────────────────────────────────────────

  await pool.query(`DELETE FROM all_search_term_list WHERE report_date < ?`, [cutoff]).catch(() => null);

  // SP search terms — has keyword, keyword_type, portfolio_id, sales7d/14d
  await pool.query(`
    INSERT INTO all_search_term_list
      (search_term, keyword, keyword_id, keyword_type, match_type, ad_keyword_status,
       campaign_name, campaign_id, campaign_type, campaign_status,
       ad_group_name, ad_group_id, portfolio_id, impressions, clicks, cost,
       purchases7d, purchases14d, sales7d, sales14d,
       marketplace_id, profile_id, report_date, created_at, updated_at)
    SELECT
      search_term, MAX(keyword), MAX(keyword_id),
      MAX(keyword_type), MAX(match_type), MAX(ad_keyword_status),
      MAX(campaign_name), campaign_id, 'SPONSORED_PRODUCTS', MAX(campaign_status),
      MAX(ad_group_name), MAX(ad_group_id), MAX(portfolio_id),
      SUM(impressions), SUM(clicks), ROUND(SUM(cost), 2),
      -- Each window into its own column (see the SP targeting insert above).
      SUM(purchases7d), SUM(purchases14d),
      ROUND(SUM(sales7d), 2), ROUND(SUM(sales14d), 2),
      marketplace_id, MAX(profile_id), MAX(report_date),
      ?, ?
    FROM sp_search_term_report
    WHERE search_term IS NOT NULL AND search_term != ''
      AND report_date >= ?
    GROUP BY search_term, campaign_id, marketplace_id
    ON DUPLICATE KEY UPDATE
      impressions = VALUES(impressions), clicks = VALUES(clicks),
      cost = VALUES(cost), purchases7d = VALUES(purchases7d), purchases14d = VALUES(purchases14d),
      sales7d = VALUES(sales7d), sales14d = VALUES(sales14d),
      keyword = VALUES(keyword), keyword_id = VALUES(keyword_id),
      keyword_type = VALUES(keyword_type), match_type = VALUES(match_type),
      ad_keyword_status = VALUES(ad_keyword_status), portfolio_id = VALUES(portfolio_id),
      campaign_name = VALUES(campaign_name), campaign_status = VALUES(campaign_status),
      ad_group_name = VALUES(ad_group_name), ad_group_id = VALUES(ad_group_id),
      report_date = VALUES(report_date), updated_at = VALUES(updated_at)
  `, [nowSec, nowSec, cutoff]).catch((err: Error) =>
    logger.warn(`targeting-sync: SP search term insert failed userId=${data.userId}: ${err.message}`),
  );

  // SB search terms — has keyword (not keyword_text), sales/purchases (no 7d split)
  await pool.query(`
    INSERT INTO all_search_term_list
      (search_term, keyword, keyword_id, match_type, ad_keyword_status,
       campaign_name, campaign_id, campaign_type,
       ad_group_name, ad_group_id, impressions, clicks, cost, sales14d, purchases14d,
       marketplace_id, profile_id, report_date, created_at, updated_at)
    SELECT
      search_term, MAX(keyword), MAX(keyword_id), MAX(match_type), MAX(ad_keyword_status),
      MAX(campaign_name), campaign_id, 'SPONSORED_BRANDS',
      MAX(ad_group_name), MAX(ad_group_id),
      SUM(impressions), SUM(clicks), ROUND(SUM(cost), 2),
      ROUND(SUM(sales), 2), SUM(purchases),
      marketplace_id, MAX(profile_id), MAX(report_date),
      ?, ?
    FROM sb_search_term_report
    WHERE search_term IS NOT NULL AND search_term != ''
      AND report_date >= ?
    GROUP BY search_term, campaign_id, marketplace_id
    ON DUPLICATE KEY UPDATE
      impressions = VALUES(impressions), clicks = VALUES(clicks),
      cost = VALUES(cost), sales14d = VALUES(sales14d), purchases14d = VALUES(purchases14d),
      keyword = VALUES(keyword), keyword_id = VALUES(keyword_id),
      match_type = VALUES(match_type), ad_keyword_status = VALUES(ad_keyword_status),
      campaign_name = VALUES(campaign_name),
      ad_group_name = VALUES(ad_group_name), ad_group_id = VALUES(ad_group_id),
      report_date = VALUES(report_date), updated_at = VALUES(updated_at)
  `, [nowSec, nowSec, cutoff]).catch((err: Error) =>
    logger.warn(`targeting-sync: SB search term insert failed userId=${data.userId}: ${err.message}`),
  );

  // Backfill ad_keyword_status for any rows still NULL (existing data before this fix)
  await pool.query(`
    UPDATE all_search_term_list astl
    INNER JOIN all_targeting_list atl
      ON atl.keyword_id = astl.keyword_id
      AND atl.campaign_id = astl.campaign_id
      AND atl.marketplace_id = astl.marketplace_id
    SET astl.ad_keyword_status = atl.ad_keyword_status,
        astl.updated_at = UNIX_TIMESTAMP()
    WHERE astl.ad_keyword_status IS NULL AND atl.ad_keyword_status IS NOT NULL
  `).catch(() => null);

  logger.info(`targeting-sync: completed for userId=${data.userId} dbName=${data.dbName}`);
}

let lastError = '';

const targetingSyncWorker = registerWorker(new Worker<TargetingSyncJobData>(
  QUEUE_NAMES.TARGETING_SYNC,
  async (job) => {
    if (await dataFetchGate.shouldSkip(job.data.userId, 'targeting-sync')) return;
    await syncTargetingLists(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 2,
    autorun: false,
  },
));

targetingSyncWorker.on('completed', (job) => {
  logger.info(`targeting-sync completed jobId=${job.id} userId=${job.data.userId}`);
});

targetingSyncWorker.on('failed', (job, err) => {
  logger.error(`targeting-sync failed jobId=${job?.id} userId=${job?.data.userId}: ${err.message}`);
});

targetingSyncWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`targeting-sync worker error: ${text}`);
});

void targetingSyncWorker.run().catch((err) => {
  logger.error(`targeting-sync worker failed to start: ${String(err)}`);
});

export { targetingSyncWorker };
