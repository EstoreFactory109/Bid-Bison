import { randomBytes } from 'node:crypto';
import { pool } from '../config/db.js';
import { userRepository } from '../repositories/user.repository.js';
import { userDbMigrationQueue } from '../queues/user-db-migration.queue.js';
import { userDbMigrationService } from './user-db-migration.service.js';
import { logger } from '../utils/logger.js';

export function buildDbName(userName: string): string {
  const random = randomBytes(5).toString('hex'); // 10 hex chars
  const slug = userName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 30) || 'user';
  return `esf_db_${random}_${slug}`;
}

// Guard: name must be purely lowercase alphanumeric + underscores before embedding in raw SQL
function assertSafeDbName(name: string): void {
  if (!/^[a-z0-9_]+$/.test(name)) {
    throw new Error(`Unsafe database name generated: ${name}`);
  }
}

export const dbProvisionerService = {
  async provisionUserDb(userId: string | number, userName: string): Promise<void> {
    const user = await userRepository.findById(userId);
    if (!user) throw new Error('User not found');

    // Idempotent: skip if already provisioned
    if (user.migration_status === 1) return;

    const dbName = buildDbName(userName);
    assertSafeDbName(dbName);

    const conn = await pool.getConnection();
    try {
      // Raw SQL is required here — DDL statements like CREATE DATABASE cannot use
      // parameterized values, and no ORM supports dynamic database creation.
      // Safety is guaranteed by assertSafeDbName() above (hex + controlled slug).
      await conn.query(
        `CREATE DATABASE IF NOT EXISTS \`${dbName}\` DEFAULT CHARACTER SET utf8mb4 DEFAULT COLLATE utf8mb4_unicode_ci`
      );
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === 'ER_DBACCESS_DENIED_ERROR') {
        throw new Error('MySQL user lacks CREATE DATABASE permission');
      }
      throw err;
    } finally {
      conn.release();
    }

    await userRepository.saveUserDb(userId, dbName);
    await userRepository.updateMigrationStatus(userId, 0);

    try {
      await userDbMigrationQueue.add(
        'provision-user-db-migration',
        { userId: String(userId), dbName },
        {
          jobId: `user-db-migration-${String(userId)}`,
          attempts: 5,
          backoff: { type: 'exponential', delay: 5_000 },
        }
      );
    } catch (err) {
      logger.error(
        `Unable to enqueue DB migration for userId=${userId}. Running inline fallback migration. Error: ${(err as Error).message}`
      );
      try {
        await userDbMigrationService.migrateDatabase(dbName);
        await userRepository.updateMigrationStatus(userId, 1);
        logger.info(`Inline user DB migration completed for userId=${userId}`);
      } catch (fallbackErr) {
        await userRepository.updateMigrationStatus(userId, 2).catch(() => {});
        throw new Error(
          `User DB created but schema migration failed for userId=${userId}: ${(fallbackErr as Error).message}`
        );
      }
      return;
    }

    logger.info(`Queued user DB migration for userId=${userId}`);
  },
};
