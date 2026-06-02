import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

let _pool: mysql.Pool | null = null;

export function getMasterPool(): mysql.Pool {
  if (!_pool) {
    _pool = mysql.createPool({
      host:     process.env.DB_HOST     || '127.0.0.1',
      port:     Number(process.env.DB_PORT || 3306),
      user:     process.env.DB_USER     || '',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME     || 'esf',
      waitForConnections: true,
      connectionLimit: 5,
      connectTimeout: 30000,
    });
  }
  return _pool!;
}

export async function closeMasterPool(): Promise<void> {
  if (_pool) {
    try { await _pool.end(); } finally { _pool = null; }
  }
}
