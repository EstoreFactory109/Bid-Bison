import mysql from 'mysql2/promise';
import { getMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import { getSpCredentials, FETCH_ALLOWED_SQL, ACTIVE_CREDENTIAL_SQL } from '../db/queries';
import { syncProductImagesAfterReport } from '../savers/spApiSaver';
import { logger } from '../utils/logger';
import { closeQuietly } from '../utils/sql';

async function getActiveUsers(pool: mysql.Pool): Promise<Array<{ id: number; db_name: string; hostname: string; username: string; password: string }>> {
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT id, db_name, '' AS hostname, '' AS username, '' AS password FROM users
      WHERE user_status = 0 AND ${FETCH_ALLOWED_SQL}`,
  );
  return rows as Array<{ id: number; db_name: string; hostname: string; username: string; password: string }>;
}

async function getSpMarketplaces(conn: mysql.Connection): Promise<string[]> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT DISTINCT marketplace_id FROM user_credentials WHERE credential_type = 'SP-API' AND marketplace_id IS NOT NULL AND ${ACTIVE_CREDENTIAL_SQL}`,
  );
  return (rows as mysql.RowDataPacket[]).map(r => String(r['marketplace_id']));
}

export async function runImageSyncer(): Promise<void> {
  const masterPool = getMasterPool();
  const masterHost = process.env['DB_HOST']     ?? '';
  const masterUser = process.env['DB_USER']     ?? '';
  const masterPass = process.env['DB_PASSWORD'] ?? '';

  let users: Awaited<ReturnType<typeof getActiveUsers>>;
  try {
    users = await getActiveUsers(masterPool);
  } catch (err) {
    logger.warn('ImageSyncer: failed to fetch users', { error: String(err) });
    return;
  }

  if (!users.length) return;
  logger.info('ImageSyncer: starting cycle', { users: users.length });

  for (const user of users) {
    const dbHost = user.hostname || masterHost;
    const dbUser = user.username || masterUser;
    const dbPass = user.password || masterPass;

    let conn: mysql.Connection | null = null;
    try {
      conn = await connectUserDb(dbHost, dbUser, dbPass, user.db_name);
      const marketplaces = await getSpMarketplaces(conn);

      for (const marketplaceId of marketplaces) {
        const creds = await getSpCredentials(conn, marketplaceId);
        if (!creds) continue;

        await syncProductImagesAfterReport(conn, creds, marketplaceId);
      }
    } catch (err) {
      logger.warn('ImageSyncer: failed for user', { userId: user.id, error: String(err) });
    } finally {
      await closeQuietly(conn);
    }
  }

  logger.info('ImageSyncer: cycle complete');
}
