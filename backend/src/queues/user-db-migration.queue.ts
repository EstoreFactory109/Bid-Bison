import { Queue } from 'bullmq';
import { redisConnection } from './redis.js';

export interface UserDbMigrationJobData {
  userId: string;
  dbName: string;
}

export const userDbMigrationQueue = new Queue<UserDbMigrationJobData>('user-db-migration', {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 5_000 },
    removeOnComplete: { count: 200 },
    removeOnFail:    { count: 200 },
  },
});
