/**
 * start() and registerForUser() must build the SAME repeatable for a user+marketplace.
 *
 * Two gaps this pins:
 *  - recommendation: registerForUser used to add the daily repeatable without userEmail /
 *    userName, and the worker sends no alert email without userEmail, so an account
 *    connected after boot got no alert emails until the next restart.
 *  - targeting-sync: registerForUser added only the one-shot onboarding jobs, never the
 *    4-hourly repeatable, so a new account's targeting list was not refreshed until the
 *    next restart.
 *
 * The jobId, name and pattern must match byte for byte, or the tenant ends up with two
 * schedulers (BullMQ keys a scheduler on name + jobId + pattern).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findActiveWithDb: vi.fn(), findById: vi.fn() },
}));
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../services/event-seeder.service.js', () => ({
  eventSeederService: { seedForUser: vi.fn() },
}));
vi.mock('../../services/sales-snapshot.service.js', () => ({
  salesSnapshotService: { syncAutopilotFlags: vi.fn(), hasAnySnapshot: vi.fn() },
}));

import * as queues from '../../lib/queue.js';
import { emailSequenceQueue } from '../../queues/email-sequence.queue.js';
import { userRepository } from '../../repositories/user.repository.js';
import { getTenantPool } from '../../lib/tenant-db.js';
import { eventSeederService } from '../../services/event-seeder.service.js';
import { salesSnapshotService } from '../../services/sales-snapshot.service.js';
import { logger } from '../../utils/logger.js';
import { schedulerService } from '../../services/scheduler.service.js';

type AddCall = [string, Record<string, unknown>, { jobId?: string; repeat?: { pattern?: string } }];

const USER_ID = '42';
const DB = 'esf_db_abcdef0123_ann';
const MP = 'ATVPDKIKX0DER';

const allQueues = [
  ...Object.values(queues).filter(
    (q): q is typeof queues.recommendationQueue =>
      !!q && typeof q === 'object' && typeof (q as { add?: unknown }).add === 'function',
  ),
  emailSequenceQueue,
];

function repeatCalls(queue: { add: unknown }): AddCall[] {
  return (vi.mocked(queue.add as (...a: unknown[]) => unknown).mock.calls as unknown as AddCall[])
    .filter((c) => c[2]?.repeat);
}

/** Name, jobId, pattern and data (with its key order) of the one repeatable on a queue. */
function spec(queue: { add: unknown }) {
  const calls = repeatCalls(queue);
  expect(calls).toHaveLength(1);
  const [name, data, opts] = calls[0]!;
  return { name, jobId: opts.jobId, pattern: opts.repeat?.pattern, data, keys: Object.keys(data) };
}

function clearAddCalls(): void {
  for (const q of allQueues) vi.mocked(q.add).mockClear();
}

beforeEach(() => {
  // mockReset wipes the stub's resolved values, and the scheduler calls .catch on them.
  for (const q of allQueues) {
    vi.mocked(q.add).mockResolvedValue({ id: 'job-mock' } as never);
    vi.mocked(q.getJobSchedulers).mockResolvedValue([]);
    vi.mocked(q.removeJobScheduler).mockResolvedValue(true);
  }
  vi.mocked(getTenantPool).mockReturnValue({
    query: vi.fn().mockResolvedValue([[{ marketplace_id: MP }], null]),
  } as never);
  vi.mocked(userRepository.findActiveWithDb).mockResolvedValue([
    { id: Number(USER_ID), db_name: DB, email: 'ann@example.com', name: 'Ann' },
  ]);
  vi.mocked(userRepository.findById).mockResolvedValue(
    { id: Number(USER_ID), email: 'ann@example.com', name: 'Ann' } as never,
  );
  vi.mocked(eventSeederService.seedForUser).mockResolvedValue(undefined as never);
  vi.mocked(salesSnapshotService.syncAutopilotFlags).mockResolvedValue(undefined as never);
  vi.mocked(salesSnapshotService.hasAnySnapshot).mockResolvedValue(true);
});

describe('registerForUser builds the same repeatables as start()', () => {
  it('recommendation and targeting-sync repeatables are identical in both paths', async () => {
    await schedulerService.start();
    const bootRec = spec(queues.recommendationQueue);
    const bootTgt = spec(queues.targetingSyncQueue);

    clearAddCalls();
    await schedulerService.registerForUser(USER_ID, DB);
    const regRec = spec(queues.recommendationQueue);
    const regTgt = spec(queues.targetingSyncQueue);

    expect(regRec).toEqual(bootRec);
    expect(regTgt).toEqual(bootTgt);

    // The fields the recommendation worker needs to send its alert email.
    expect(regRec.data).toEqual({
      userId: USER_ID, dbName: DB, marketplaceId: MP, userEmail: 'ann@example.com', userName: 'Ann',
    });
    expect(regRec.keys).toEqual(['userId', 'dbName', 'marketplaceId', 'userEmail', 'userName']);
    expect(regRec.jobId).toBe(`recommendation-generation_${USER_ID}_${MP}_daily`);
    expect(regRec.pattern).toMatch(/^\d{1,2} 4 \* \* \*$/);

    expect(regTgt.name).toBe('sync-targeting');
    expect(regTgt.data).toEqual({ userId: USER_ID, dbName: DB });
    expect(regTgt.pattern).toMatch(/^\d{1,2} \*\/4 \* \* \*$/);
  });

  it('still registers the recommendation job, without email, when the user lookup fails', async () => {
    vi.mocked(userRepository.findById).mockRejectedValue(new Error('db down'));

    await schedulerService.registerForUser(USER_ID, DB);

    const rec = spec(queues.recommendationQueue);
    expect(rec.data).toEqual({ userId: USER_ID, dbName: DB, marketplaceId: MP });
    expect(rec.jobId).toBe(`recommendation-generation_${USER_ID}_${MP}_daily`);
    expect(vi.mocked(logger.warn).mock.calls.some(([m]) => String(m).includes('user lookup failed'))).toBe(true);
    // The rest of the registration carried on.
    expect(repeatCalls(queues.targetingSyncQueue)).toHaveLength(1);
    expect(eventSeederService.seedForUser).toHaveBeenCalledWith(USER_ID, DB);
  });

  it('logs a warning for each job of the first batch that fails to add', async () => {
    vi.mocked(queues.ruleEvaluationQueue.add).mockRejectedValue(new Error('redis gone'));

    await schedulerService.registerForUser(USER_ID, DB);

    const warnings = vi.mocked(logger.warn).mock.calls.map(([m]) => String(m));
    expect(warnings).toContain(
      `scheduler: failed to add rule-evaluation job for userId=${USER_ID} marketplace=${MP}: redis gone`,
    );
    // Only the failed entry is reported.
    expect(warnings.filter((m) => m.startsWith('scheduler: failed to add'))).toHaveLength(1);
  });
});
