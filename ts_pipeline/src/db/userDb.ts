import mysql from 'mysql2/promise';
import { logger } from '../utils/logger';

export async function connectUserDb(
  host: string,
  user: string,
  password: string,
  database: string,
): Promise<mysql.Connection> {
  try {
    const conn = await mysql.createConnection({
      host,
      user,
      password,
      database,
      // Same port setting as the master pool (db/masterDb.ts).
      port:               Number(process.env.DB_PORT || 3306),
      connectTimeout:     30000,
      multipleStatements: false,
      timezone:           'Z',
      dateStrings:        true,
    });
    // A connection error emitted while no query is waiting (server restart, idle
    // timeout) has no listener otherwise, and an unheard 'error' event crashes
    // the process. The next query on this connection still rejects normally.
    conn.on('error', (err: Error) => {
      logger.warn('Tenant DB connection error', { db: database, error: err?.message ?? String(err) });
    });
    await conn.connect();
    return conn;
  } catch (err) {
    throw new Error(`connectUserDb failed (host=${host} db=${database}): ${err instanceof Error ? err.message : String(err)}`);
  }
}
