import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { pool as masterPool } from '../config/db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { logger } from '../utils/logger.js';
import { dataFetchGate } from '../services/data-fetch-gate.service.js';
import type { RowDataPacket } from 'mysql2/promise';

interface OrderSyncJobData {
  userId: string;
  dbName: string;
  marketplaceId: string;
}

const REPORT_NAME = 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL';
const EVENT_TYPE  = 'SP API Report';
// 3 chunks of 30 days covering the last 90 days
const DAYS_BACK   = 90;
const CHUNK_DAYS  = 30;

function toIsoDate(d: Date): string {
  return d.toISOString().replace('.000Z', 'Z');
}

async function syncOrders(data: OrderSyncJobData): Promise<void> {
  const tenantPool = getTenantPool(data.dbName);

  // Get SP-API credentials to retrieve marketplace name and region
  const [credRows] = await tenantPool.query<RowDataPacket[]>(
    `SELECT marketplace, region FROM user_credentials
     WHERE credential_type = 'SP-API' AND marketplace_id = ? AND status = 1 LIMIT 1`,
    [data.marketplaceId],
  );

  if (!credRows.length) {
    throw new Error(`No active SP-API credentials for marketplace_id=${data.marketplaceId}`);
  }

  const { marketplace, region } = credRows[0] as { marketplace: string; region: string };
  const now = Math.floor(Date.now() / 1000);

  // Build 30-day chunks going back DAYS_BACK days
  const chunks: Array<{ start: string; end: string; eventDate: string }> = [];
  const today = new Date();
  today.setHours(23, 59, 59, 999);

  for (let i = 0; i < DAYS_BACK; i += CHUNK_DAYS) {
    const endDate   = new Date(today);
    endDate.setDate(endDate.getDate() - i);
    endDate.setHours(23, 59, 59, 999);

    const startDate = new Date(endDate);
    startDate.setDate(startDate.getDate() - (CHUNK_DAYS - 1));
    startDate.setHours(0, 0, 0, 0);

    chunks.push({
      start:     toIsoDate(startDate),
      end:       toIsoDate(endDate),
      eventDate: startDate.toISOString().slice(0, 10),
    });
  }

  // Insert one PENDING event per chunk
  const placeholders = chunks.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',');
  const flat = chunks.flatMap((c) => [
    null,                                                              // user_data_scheduler_id
    c.eventDate,                                                       // event_date
    REPORT_NAME,                                                       // event_name
    EVENT_TYPE,                                                        // event_type
    'PENDING',                                                         // event_status
    JSON.stringify({                                                    // event_details
      report_name:     REPORT_NAME,
      data_start_time: c.start,
      data_end_time:   c.end,
    }),
    1,                                                                 // priority
    0,                                                                 // retry_count
    marketplace,                                                       // marketplace
    data.marketplaceId,                                                // marketplace_id
    region,                                                            // region
    null,                                                              // profile_id (SP API, not needed)
    1,                                                                 // status
    now,                                                               // created_at
    now,                                                               // updated_at
  ]);

  await tenantPool.query(
    `INSERT INTO system_event_processes
       (user_data_scheduler_id, event_date, event_name, event_type,
        event_status, event_details, priority, retry_count,
        marketplace, marketplace_id, region, profile_id,
        status, created_at, updated_at)
     VALUES ${placeholders}`,
    flat,
  );

  // Increment pending_reports in master DB so the ts_pipeline picks this user up
  await masterPool.query(
    `UPDATE users SET pending_reports = pending_reports + ? WHERE id = ?`,
    [chunks.length, data.userId],
  );

  logger.info(`order-sync: inserted ${chunks.length} PENDING events for userId=${data.userId} marketplace=${data.marketplaceId}`);
}

let lastError = '';

const orderSyncWorker = registerWorker(new Worker<OrderSyncJobData>(
  QUEUE_NAMES.ORDER_SYNC,
  async (job) => {
    if (await dataFetchGate.shouldSkip(job.data.userId, 'order-sync')) return;
    await syncOrders(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 2,
    autorun: false,
  },
));

orderSyncWorker.on('completed', (job) => {
  logger.info(`order-sync completed jobId=${job.id} userId=${job.data.userId}`);
});

orderSyncWorker.on('failed', (job, err) => {
  logger.error(`order-sync failed jobId=${job?.id} userId=${job?.data.userId}: ${err.message}`);
});

orderSyncWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`order-sync worker error: ${text}`);
});

void orderSyncWorker.run().catch((err) => {
  logger.error(`order-sync worker failed to start: ${String(err)}`);
});

export { orderSyncWorker };
