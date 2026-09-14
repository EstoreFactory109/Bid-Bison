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

    // Reuse the tenant DB if one was already created for this user — a retried
    // signup, or a previous run that got as far as CREATE DATABASE and then failed.
    // Minting a fresh name would point the user at an empty database and orphan the
    // old one, which nothing would ever clean up. Everything below is idempotent
    // (CREATE TABLE IF NOT EXISTS, a deterministic jobId), so re-running against the
    // existing database is the repair.
    const dbName = user.db_name || buildDbName(userName);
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
    await userRepository.updateCoreMigrationStatus(userId, 0);

    // Both halves of the schema start now, deliberately in parallel: the queue job
    // builds the ~87 report tables while this request builds the four onboarding
    // needs. They touch disjoint tables (the job passes skipCore), so there is no
    // DDL to race over, and the user is released the moment the short half lands —
    // typically well before the long half is anywhere near done.
    const enqueueRest = userDbMigrationQueue
      .add(
        'provision-user-db-migration',
        { userId: String(userId), dbName },
        {
          jobId: `user-db-migration-${String(userId)}`,
          attempts: 5,
          backoff: { type: 'exponential', delay: 5_000 },
        }
      )
      .then(() => true)
      .catch((err: unknown) => {
        logger.error(
          `Unable to enqueue DB migration for userId=${userId}: ${(err as Error).message}`
        );
        return false;
      });

    try {
      await userDbMigrationService.migrateCoreTables(dbName);
      await userRepository.updateCoreMigrationStatus(userId, 1);
      logger.info(`Core tenant tables ready for userId=${userId} — onboarding unblocked`);
    } catch (coreErr) {
      await userRepository.updateCoreMigrationStatus(userId, 2).catch(() => {});
      throw new Error(
        `User DB created but core schema failed for userId=${userId}: ${(coreErr as Error).message}`
      );
    }

    // Redis being unavailable must not cost the user their report tables — but it
    // must not make them wait for those tables either. Deliberately not awaited:
    // this settles after the signup response has gone out, and the user is in the
    // Amazon OAuth flow by then. The startup sweep is the backstop if it also fails.
    void enqueueRest.then(async (queued) => {
      if (queued) {
        logger.info(`Queued background schema migration for userId=${userId}`);
        return;
      }
      logger.error(`Queue unavailable — running inline fallback migration for userId=${userId}`);
      try {
        await userDbMigrationService.migrateDatabase(dbName, { fresh: true, skipCore: true });
        await userRepository.updateMigrationStatus(userId, 1);
        logger.info(`Inline user DB migration completed for userId=${userId}`);
      } catch (fallbackErr) {
        await userRepository.updateMigrationStatus(userId, 2).catch(() => {});
        logger.error(
          `Inline fallback migration failed for userId=${userId}: ${(fallbackErr as Error).message} ` +
          `— onboarding still works; the startup sweep will retry the report tables.`
        );
      }
    });
  },
};
