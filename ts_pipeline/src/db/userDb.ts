import mysql from 'mysql2/promise';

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
      port:               3306,
      connectTimeout:     30000,
      multipleStatements: false,
      timezone:           'Z',
      dateStrings:        true,
    });
    await conn.connect();
    return conn;
  } catch (err) {
    throw new Error(`connectUserDb failed (host=${host} db=${database}): ${err instanceof Error ? err.message : String(err)}`);
  }
}
