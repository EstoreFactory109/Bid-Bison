import mysql from 'mysql2/promise';
import { drizzle } from 'drizzle-orm/mysql2';
import * as schema from '../db/schema.js';

export const pool = mysql.createPool({
  host:               process.env['DB_HOST'] ?? 'localhost',
  port:               Number(process.env['DB_PORT'] ?? '3306'),
  user:               process.env['DB_USER'] ?? 'root',
  password:           process.env['DB_PASSWORD'] ?? '',
  database:           process.env['DB_NAME'] ?? 'bidbison',
  waitForConnections: true,
  connectionLimit:    10,
  // Explicitly cast tinyint(1) → JS boolean so is_verified reads back as true/false
  typeCast(field, next) {
    if (field.type === 'TINY' && field.length === 1) {
      return field.string() === '1';
    }
    return next();
  },
});

export const db = drizzle(pool, { schema, mode: 'default' });
