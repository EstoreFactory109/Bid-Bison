import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { logger } from '../utils/logger.js';
import { dataFetchGate } from '../services/data-fetch-gate.service.js';
import type { RowDataPacket } from 'mysql2/promise';
import type { ReportSyncJobData, NormalisedReportRow } from '../types/advertising.types.js';

const REPORT_TABLE: Record<string, string> = {
  SP: 'sp_targeting_report',
  SB: 'sb_campaigns_report',
  SD: 'sd_campaigns_report',
  ST: 'st_campaigns_report',
};

// Column maps: normalised field → source column name
const COLUMN_MAP: Record<string, Record<string, string>> = {
  SP: {
    campaign_id:  'campaign_id',
    ad_group_id:  'ad_group_id',
    keyword_id:   'keyword_id',
    impressions:  'impressions',
    clicks:       'clicks',
    spend:        'cost',
    sales:        'sales14d',
    orders:       'purchases14d',
  },
  SB: {
    campaign_id:  'campaign_id',
    ad_group_id:  'ad_group_id',
    impressions:  'impressions',
    clicks:       'clicks',
    spend:        'cost',
    sales:        'sales',
    orders:       'purchases',
  },
  SD: {
    campaign_id:  'campaign_id',
    ad_group_id:  'ad_group_id',
    impressions:  'impressions',
    clicks:       'clicks',
    spend:        'cost',
    sales:        'sales',
    orders:       'purchases',
  },
  ST: {
    campaign_id:  'campaign_id',
    impressions:  'impressions',
    clicks:       'clicks',
    spend:        'cost',
    sales:        'sales',
    orders:       'purchases',
  },
};

function normaliseRow(r: RowDataPacket, adType: 'SP' | 'SB' | 'SD' | 'ST', reportDate: string): NormalisedReportRow {
  const m = COLUMN_MAP[adType]!;
  return {
    campaign_id:  String(r[m['campaign_id'] ?? 'campaign_id'] ?? ''),
    ad_group_id:  r[m['ad_group_id'] ?? 'ad_group_id'] ? String(r[m['ad_group_id']!]) : undefined,
    keyword_id:   r[m['keyword_id'] ?? 'keyword_id']   ? String(r[m['keyword_id']!])   : undefined,
    impressions:  Number(r[m['impressions']!] ?? 0),
    clicks:       Number(r[m['clicks']!]      ?? 0),
    spend:        Number(r[m['spend']!]       ?? 0),
    sales:        Number(r[m['sales']!]       ?? 0),
    orders:       Number(r[m['orders']!]      ?? 0),
    report_date:  reportDate,
    ad_type:      adType,
  };
}

/** Returns 'YYYY-MM-DD' for yesterday in the server's local timezone. */
function yesterday(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d.toISOString().slice(0, 10);
}

async function syncReport(data: ReportSyncJobData): Promise<void> {
  const pool = getTenantPool(data.dbName);
  // Table name is resolved from a static hardcoded map keyed by adType ('SP'|'SB'|'SD').
  // adType comes from the BullMQ job payload written by the server scheduler — never from
  // user input — so no SQL injection risk. Throw on unknown adType as a safety net.
  const table = REPORT_TABLE[data.adType];
  if (!table) throw new Error(`Unknown adType: ${data.adType}`);

  // If no date was baked into the job (scheduled jobs pass ''), resolve to
  // yesterday — the Lambda pipeline downloads the previous day's data and
  // typically finishes by 9 AM; this worker runs at 11 AM.
  const effectiveDate = data.reportDate || yesterday();

  // Mark event as IN_PROGRESS if an eventId was provided
  if (data.eventId) {
    await pool.query(
      `UPDATE system_event_processes SET event_status = 'IN_PROGRESS', updated_at = NOW() WHERE id = ?`,
      [data.eventId],
    ).catch((err: Error) => logger.warn(`report-sync: failed to mark IN_PROGRESS eventId=${data.eventId}: ${err.message}`));
  }

  // Count the raw report rows for the given date, marketplace, and optional profile.
  // profile_id filter lets admin trigger re-process data for one specific ad account.
  const profileFilter = data.profile_id ? ' AND profile_id = ?' : '';
  const queryParams: unknown[] = [data.marketplaceId, effectiveDate];
  if (data.profile_id) queryParams.push(data.profile_id);

  // MEMORY: this was `SELECT *`, which buffered the entire report-day into the heap and then
  // mapped it into a second full-sized array whose only use was `.length` in the log line
  // below. At concurrency 4 across multiple tenants that was ~2x the report-day per job, with
  // no upper bound. COUNT(*) over the identical predicate yields the same integer with
  // constant heap. The row data itself has never been consumed by anything — see the
  // "source table already authoritative" note below.
  // normaliseRow()/COLUMN_MAP/NormalisedReportRow are intentionally left in place for now and
  // are removed in a follow-up PR once this change is verified in production.
  const [countRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS row_count FROM ${table} WHERE marketplace_id = ? AND report_date = ?${profileFilter}`,
    queryParams,
  ).catch((err: Error) => {
    logger.warn(`report-sync: failed to fetch rows for ${data.adType} userId=${data.userId}: ${err.message}`);
    return [[] as RowDataPacket[], null] as const;
  });

  // Unchanged failure semantics: a failed query warns and yields 0 rows, and the job still
  // completes (marking the event DONE) rather than throwing.
  const rowCount = Number((countRows as RowDataPacket[])[0]?.['row_count'] ?? 0);

  logger.info(
    `report-sync: ${data.adType} ${effectiveDate} → ${rowCount} rows ` +
    `userId=${data.userId} marketplace=${data.marketplaceId}` +
    (data.profile_id ? ` profile=${data.profile_id}` : ''),
  );

  // Deduplication: we rely on the source table already being authoritative.
  // Future extension point: upsert into a unified normalised reporting table.

  // Mark event as DONE
  if (data.eventId) {
    await pool.query(
      `UPDATE system_event_processes SET event_status = 'DONE', updated_at = NOW() WHERE id = ?`,
      [data.eventId],
    ).catch((err: Error) => logger.warn(`report-sync: failed to mark DONE eventId=${data.eventId}: ${err.message}`));
  }
}

let lastError = '';

const reportSyncWorker = registerWorker(new Worker<ReportSyncJobData>(
  QUEUE_NAMES.REPORT_SYNC,
  async (job) => {
    if (await dataFetchGate.shouldSkip(job.data.userId, 'report-sync')) return;
    await syncReport(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 4,
    autorun: false,
  },
));

reportSyncWorker.on('completed', (job) => {
  logger.info(`report-sync completed jobId=${job.id} adType=${job.data.adType} date=${job.data.reportDate}`);
});

reportSyncWorker.on('failed', (job, err) => {
  const d = job?.data;
  if (d?.eventId) {
    getTenantPool(d.dbName)
      .query(
        `UPDATE system_event_processes SET event_status = 'FAILED', retry_count = retry_count + 1, updated_at = NOW() WHERE id = ?`,
        [d.eventId],
      )
      .catch(() => null);
  }
  logger.error(`report-sync failed jobId=${job?.id} attempt=${job?.attemptsMade}: ${err.message}`);
});

reportSyncWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`report-sync worker error: ${text}`);
});

void reportSyncWorker.run().catch((err) => {
  logger.error(`report-sync worker failed to start: ${String(err)}`);
});

export { reportSyncWorker };
