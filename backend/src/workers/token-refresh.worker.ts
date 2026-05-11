import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { isRetryable } from '../utils/retry.util.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket } from 'mysql2/promise';
import type { TokenRefreshJobData } from '../types/advertising.types.js';

const LWA_TOKEN_URL = 'https://api.amazon.com/auth/o2/token';

async function refreshToken(data: TokenRefreshJobData): Promise<void> {
  const pool = getTenantPool(data.dbName);

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, credential_details FROM user_credentials
     WHERE status = 1 AND credential_type = ? AND marketplace_id = ? LIMIT 1`,
    [data.credentialType, data.marketplaceId],
  );

  if (!rows.length) {
    logger.debug(
      `token-refresh: no ${data.credentialType} credential for userId=${data.userId} marketplace=${data.marketplaceId}`,
    );
    return;
  }

  const row = rows[0]!;
  const cred = JSON.parse(row['credential_details'] as string) as Record<string, unknown>;

  const now = Math.floor(Date.now() / 1000);
  const expiry = Number(cred['access_token_expiry'] ?? 0);
  if (expiry > now + 1800) {
    // Token still valid for > 30 min — nothing to do
    return;
  }

  const body = new URLSearchParams({
    grant_type:    'refresh_token',
    refresh_token: String(cred['refresh_token'] ?? ''),
    client_id:     String(cred['client_id']     ?? ''),
    client_secret: String(cred['client_secret'] ?? ''),
  });

  const resp = await fetch(LWA_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Token refresh HTTP ${resp.status}: ${text}`);
  }

  const token = await resp.json() as { access_token: string; expires_in?: number };
  const newExpiry = now + (token.expires_in ?? 3600);

  const updated = JSON.stringify({ ...cred, access_token: token.access_token, access_token_expiry: newExpiry });
  await pool.query(
    `UPDATE user_credentials SET credential_details = ?, updated_at = NOW()
     WHERE id = ?`,
    [updated, row['id'] as number],
  );

  logger.debug(`token-refresh: refreshed ${data.credentialType} for userId=${data.userId} marketplace=${data.marketplaceId}`);
}

let lastError = '';

function isBenignTokenRefreshFailure(message: string): boolean {
  return (
    message.includes('invalid_client')
    || message.includes('Client authentication failed')
    || message.includes('invalid_grant')
    || /Token refresh HTTP 401/.test(message)
  );
}

const tokenRefreshWorker = new Worker<TokenRefreshJobData>(
  QUEUE_NAMES.TOKEN_REFRESH,
  async (job) => {
    await refreshToken(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 8,
    autorun: false,
  },
);

tokenRefreshWorker.on('completed', (job) => {
  logger.debug(`token-refresh completed jobId=${job.id} userId=${job.data.userId}`);
});

tokenRefreshWorker.on('failed', (job, err) => {
  const msg = err.message;
  if (!isRetryable(err)) {
    if (isBenignTokenRefreshFailure(msg)) {
      logger.debug(`token-refresh skipped userId=${job?.data.userId}: ${msg}`);
      return;
    }
    logger.error(`token-refresh non-retryable failure userId=${job?.data.userId}: ${msg}`);
    return;
  }
  logger.error(`token-refresh failed jobId=${job?.id} attempt=${job?.attemptsMade}: ${msg}`);
});

tokenRefreshWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`token-refresh worker error: ${text}`);
});

void tokenRefreshWorker.run().catch((err) => {
  logger.error(`token-refresh worker failed to start: ${String(err)}`);
});

export { tokenRefreshWorker };
