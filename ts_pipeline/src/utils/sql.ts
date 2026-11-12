import mysql from 'mysql2/promise';

export type SqlValue = string | number | boolean | null | Date | Buffer;

/** A value mysql2 can bind: undefined becomes NULL, anything exotic becomes its string. */
export function toSql(v: unknown): SqlValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string')  return v;
  if (typeof v === 'number')  return v;
  if (typeof v === 'boolean') return v;
  if (v instanceof Date)   return v;
  if (v instanceof Buffer) return v;
  return String(v);
}

/**
 * The column names that exist in a tenant table. `onError: 'throw'` lets a
 * failed lookup abort the caller (the ADV saver); `'empty'` answers an empty set
 * instead (the SP saver, which then skips the insert with a warning).
 */
export async function getTableColumns(
  conn: mysql.Connection,
  table: string,
  onError: 'throw' | 'empty' = 'throw',
): Promise<Set<string>> {
  let rows: mysql.RowDataPacket[];
  try {
    [rows] = await conn.execute<mysql.RowDataPacket[]>(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [table],
    );
  } catch (err) {
    if (onError === 'throw') throw err;
    rows = [];
  }
  return new Set((rows ?? []).map(r => String(r['COLUMN_NAME'])));
}

/**
 * Roll back, but never let a failed ROLLBACK (e.g. the connection already died)
 * replace the error that caused it: the caller rethrows the original.
 */
export async function safeRollback(conn: mysql.Connection): Promise<void> {
  try { await conn.rollback(); } catch { /* the original error is the one that matters */ }
}

/** Close a per-user connection without letting a close error mask the run's own result. */
export async function closeQuietly(conn: mysql.Connection | null): Promise<void> {
  if (conn) await conn.end().catch(() => {});
}
