import https from 'node:https';
import { Worker, UnrecoverableError } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool, evictTenantPool } from '../lib/tenant-db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { isRetryable } from '../utils/retry.util.js';
import { logger } from '../utils/logger.js';
import { dataFetchGate } from '../services/data-fetch-gate.service.js';
import { userRepository } from '../repositories/user.repository.js';
import { emailSequenceQueue } from '../queues/email-sequence.queue.js';
import { sendAccessRevokedNotification } from '../services/mail.service.js';
import type { Pool, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import type { TokenRefreshJobData } from '../types/advertising.types.js';

const LWA_HOST = 'api.amazon.com';
const LWA_PATH = '/auth/o2/token';

// Uses node:https with agent:false so each request gets a fresh TCP connection.
// The global fetch() pools connections via undici; after ~60s idle Amazon's server (or
// any NAT in between) closes the connection silently. When the next hourly refresh fires
// Node.js reuses the dead connection and surfaces it as ECONNRESET. agent:false disables
// that pooling entirely.
function lwaPost(body: URLSearchParams): Promise<{ access_token: string; expires_in?: number }> {
  return new Promise((resolve, reject) => {
    const postData = body.toString();
    const req = https.request(
      {
        hostname: LWA_HOST,
        path: LWA_PATH,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(postData),
        },
        agent: false,   // new TCP connection each time, no stale-connection pool
        timeout: 15_000,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => { text += chunk; });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            reject(new Error(`Token refresh HTTP ${status}: ${text}`));
            return;
          }
          try {
            resolve(JSON.parse(text) as { access_token: string; expires_in?: number });
          } catch {
            reject(new Error('Token refresh: invalid JSON in LWA response'));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('Token refresh request timed out')));
    req.on('error', reject);
    req.write(postData);
    req.end();
  });
}

async function refreshToken(data: TokenRefreshJobData): Promise<void> {
  const pool = getTenantPool(data.dbName);

  // Fetch ALL credentials for this marketplace+type — not just one.
  // A marketplace can have multiple Advertising-API profiles (one per ad account).
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, credential_details FROM user_credentials
     WHERE status = 1 AND credential_type = ? AND marketplace_id = ?`,
    [data.credentialType, data.marketplaceId],
  );

  if (!rows.length) {
    logger.debug(
      `token-refresh: no ${data.credentialType} credential for userId=${data.userId} marketplace=${data.marketplaceId}`,
    );
    return;
  }

  const now = Math.floor(Date.now() / 1000);

  for (const row of rows) {
    const cred = JSON.parse(row['credential_details'] as string) as Record<string, unknown>;

    // Python Lambda historically stored the expiry as 'access_token_exprity' (typo).
    const expiry = Number(cred['access_token_expiry'] ?? cred['access_token_exprity'] ?? 0);

    // LWA tokens always start with 'Atza|' and are 200+ chars.
    const tokenLooksValid = typeof cred['access_token'] === 'string'
      && String(cred['access_token']).startsWith('Atza|')
      && String(cred['access_token']).length > 100;

    if (expiry > now + 1800 && tokenLooksValid) {
      continue; // still valid for > 30 min, skip
    }

    const profileId = String(cred['profile_id'] ?? row['id']);
    if (!tokenLooksValid) {
      logger.warn(`token-refresh: malformed access_token for ${data.credentialType} userId=${data.userId} marketplace=${data.marketplaceId} profile=${profileId}, forcing refresh`);
    }

    const body = new URLSearchParams({
      grant_type:    'refresh_token',
      refresh_token: String(cred['refresh_token'] ?? ''),
      client_id:     String(cred['client_id']     ?? ''),
      client_secret: String(cred['client_secret'] ?? ''),
    });

    let token;
    try {
      token = await lwaPost(body);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // A revoked grant is not a transient failure and never recovers on its own: the
      // seller has to re-authorise. Record it against THIS credential and tell them,
      // because until this existed the account simply stopped working in silence — no
      // flag, no email, and a debug log nobody sees at the default level.
      if (isRevokedGrant(message)) {
        await markReconnectRequired(pool, Number(row['id']), data, String(cred['profile_id'] ?? ''));
      }
      throw err;
    }
    const newExpiry = now + (token.expires_in ?? 3600);

    const updated = JSON.stringify({ ...cred, access_token: token.access_token, access_token_expiry: newExpiry });
    // Clearing the flag here, not only on re-authorisation: a grant that starts working
    // again — Amazon glitch, a seller who re-granted elsewhere — should stop nagging.
    // A profile-access flag (ts_pipeline: the login lost access to the ad profile) is NOT
    // lifted here: the token refreshing proves nothing about that, and lifting it every hour
    // hid the problem from the seller for weeks (audit, Nov 2026).
    await pool.query(
      `UPDATE user_credentials SET credential_details = ?,
              reconnect_required_at = IF(reconnect_reason = 'profile_access', reconnect_required_at, NULL),
              reconnect_reason = IF(reconnect_reason = 'profile_access', reconnect_reason, NULL),
              updated_at = NOW()
       WHERE id = ?`,
      [updated, row['id'] as number],
    ).catch(() => pool.query(
      // A tenant that has not got the reason column yet.
      `UPDATE user_credentials SET credential_details = ?, reconnect_required_at = NULL, updated_at = NOW() WHERE id = ?`,
      [updated, row['id'] as number],
    ));

    logger.debug(`token-refresh: refreshed ${data.credentialType} profile=${profileId} userId=${data.userId} marketplace=${data.marketplaceId}`);
  }
}

/** Amazon's wording for "this refresh token is dead; the user must authorise again". */
export function isRevokedGrant(message: string): boolean {
  return message.includes('invalid_grant');
}

/**
 * Flags one credential as needing re-authorisation and tells the seller once.
 *
 * Latched on the column itself: the hourly refresh would otherwise send the same email
 * every hour for as long as the grant stays revoked, which is how a useful alert becomes
 * one people filter out.
 */
async function markReconnectRequired(
  pool: Pool,
  credentialId: number,
  data: TokenRefreshJobData,
  profileId: string,
): Promise<void> {
  try {
    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE user_credentials SET reconnect_required_at = UNIX_TIMESTAMP(), updated_at = NOW()
        WHERE id = ? AND reconnect_required_at IS NULL`,
      [credentialId],
    );
    await pool.query(`UPDATE user_credentials SET reconnect_reason = 'invalid_grant' WHERE id = ?`, [credentialId]).catch(() => undefined);
    if (!res.affectedRows) return;   // already flagged, say nothing

    logger.warn(
      `token-refresh: ACCESS REVOKED userId=${data.userId} ${data.credentialType} ` +
      `marketplace=${data.marketplaceId} profile=${profileId}, seller must reconnect`,
    );

    const user = await userRepository.findById(data.userId).catch(() => undefined);
    if (user?.email) {
      await emailSequenceQueue.add(
        'reconnect-required',
        { type: 'first-analysis-failed', userId: String(data.userId), email: user.email, name: user.name ?? '' },
        { jobId: `reconnect_${data.userId}_${credentialId}` },
      ).catch((err: Error) => logger.warn(`token-refresh: reconnect email enqueue failed: ${err.message}`));
    }

    await sendAccessRevokedNotification(
      user?.name ?? '', user?.email ?? String(data.userId), data.credentialType, data.marketplaceId,
    ).catch((err: Error) => logger.warn(`token-refresh: team notice failed: ${err.message}`));
  } catch (err) {
    // Never let the bookkeeping mask the original failure the caller is about to rethrow.
    logger.warn(`token-refresh: could not flag credential ${credentialId}: ${err instanceof Error ? err.message : String(err)}`);
  }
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

function isInfraFailure(message: string): boolean {
  // DB or network host unreachable — infra problem, not an app bug
  return message.includes('ENOTFOUND');
}

function isUnknownDatabase(message: string): boolean {
  // Tenant DB doesn't exist on this MySQL server (deleted, wrong server, never provisioned).
  // Not retryable — retrying burns 3× connection attempts and can cascade into
  // MySQL max_connections exhaustion for other tenants.
  return message.includes('Unknown database') || message.includes('ER_BAD_DB_ERROR');
}

const tokenRefreshWorker = new Worker<TokenRefreshJobData>(
  QUEUE_NAMES.TOKEN_REFRESH,
  async (job) => {
    // Safe to pause: AmazonAdvertisingClient and ts_pipeline both refresh an
    // expired access token themselves on first use, so resuming needs no warm-up.
    if (await dataFetchGate.shouldSkip(job.data.userId, 'token-refresh')) return;
    try {
      await refreshToken(job.data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isUnknownDatabase(msg)) {
        // Evict the broken pool so stale connections are released immediately.
        // Throw UnrecoverableError so BullMQ moves this job straight to failed
        // without retrying — the DB won't suddenly appear, and 3 retries would
        // cascade into MySQL max_connections exhaustion for all other tenants.
        await evictTenantPool(job.data.dbName);
        throw new UnrecoverableError(msg);
      }
      throw err;
    }
  },
  {
    connection: redisConnection,
    concurrency: 3,
    autorun: false,
  },
);

tokenRefreshWorker.on('completed', (job) => {
  logger.debug(`token-refresh completed jobId=${job.id} userId=${job.data.userId}`);
});

tokenRefreshWorker.on('failed', (job, err) => {
  const msg  = err.message;
  const maxAttempts = job?.opts.attempts ?? 1;

  if (!isRetryable(err)) {
    if (isBenignTokenRefreshFailure(msg)) {
      logger.debug(`token-refresh skipped userId=${job?.data.userId}: ${msg}`);
      return;
    }
    if (isInfraFailure(msg)) {
      logger.debug(`token-refresh skipped (DB unreachable) userId=${job?.data.userId}: ${msg}`);
      return;
    }
    if (isUnknownDatabase(msg)) {
      // Log at WARN not ERROR — this is a data/provisioning issue, not a code bug.
      // The tenant DB needs to be created or the user record needs db_name corrected.
      logger.warn(`token-refresh skipped (DB not found) userId=${job?.data.userId} dbName=${job?.data.dbName}: ${msg}`);
      return;
    }
    logger.error(`token-refresh non-retryable failure userId=${job?.data.userId}: ${msg}`);
    return;
  }

  const attempts = job?.attemptsMade ?? 0;
  if (attempts < maxAttempts) {
    // Still has retries left — transient error, log at WARN so it doesn't look fatal
    logger.warn(`token-refresh transient error jobId=${job?.id} attempt=${attempts}/${maxAttempts}: ${msg}`);
  } else {
    // Final attempt also failed — now it's worth an ERROR
    logger.error(`token-refresh exhausted retries jobId=${job?.id} userId=${job?.data.userId}: ${msg}`);
  }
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
