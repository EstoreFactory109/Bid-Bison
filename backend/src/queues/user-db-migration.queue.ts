import { Queue } from 'bullmq';
import { trackQueue } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from './redis.js';

export interface UserDbMigrationJobData {
  userId: string;
  dbName: string;
}

export const userDbMigrationQueue = trackQueue(new Queue<UserDbMigrationJobData>('user-db-migration', {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 5_000 },
    // Keep last 100 completed and 100 failed — migration jobs are rare (one per user onboarding)
    // and payloads are tiny (userId + dbName), so 100 is enough for debugging without Redis bloat.
    removeOnComplete: { count: 100 },
    removeOnFail:    { count: 100 },
  },
}));
