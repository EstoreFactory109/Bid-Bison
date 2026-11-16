/**
 * Golden record of every queue call the scheduler makes, for a fixed set of tenants.
 *
 * start() (boot, every tenant) and registerForUser() (one tenant, connected after boot) must
 * create byte-identical repeatables, or a tenant ends up with two schedulers in Redis (BullMQ
 * keys a scheduler on name + jobId + pattern). This pins EVERYTHING both paths enqueue today,
 * name, data (with key order), jobId, pattern and every other option, so a refactor of how the
 * job list is built cannot move a single field without failing here.
 *
 * The expectations live in __fixtures__/scheduler-golden.json, captured from the code before
 * the job list was given one definition. Never regenerate it to make a change pass: a diff here
 * is a change to production schedules.
 *
 * Boot calls are compared per queue (start() fans the queues out concurrently, so only the order
 * within one queue is meaningful); registerForUser calls are compared in global call order.
 * Purges and the bloat check's count reads are recorded too, so a purge that moves after the
 * adds it guards, or disappears, also fails.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
import { schedulerService } from '../../services/scheduler.service.js';

const golden = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__/scheduler-golden.json'), 'utf8'),
) as Record<string, unknown>;

// A tenant with two marketplaces, and one with none (still gets its per-user jobs, and has
// active rules, so the boot reconcile pass reads its DB).
const ANN = { id: 42, db_name: 'esf_db_abcdef0123_ann', email: 'ann@example.com', name: 'Ann' };
const BOB = { id: 7, db_name: 'esf_db_0123abcdef_bob', email: 'bob@example.com', name: 'Bob' };
const MARKETPLACES: Record<string, string[]> = {
  [ANN.db_name]: ['ATVPDKIKX0DER', 'A1F83G8C2ARO7P'],
  [BOB.db_name]: [],
};

type QueueLike = {
  add: (...a: unknown[]) => unknown;
  getJobSchedulers: (...a: unknown[]) => unknown;
  removeJobScheduler: (...a: unknown[]) => unknown;
  getJobSchedulersCount?: (...a: unknown[]) => unknown;
};

const namedQueues: Array<[string, QueueLike]> = [
  ...(Object.entries(queues) as Array<[string, unknown]>).filter(
    (e): e is [string, QueueLike] =>
      !!e[1] && typeof e[1] === 'object' && typeof (e[1] as { add?: unknown }).add === 'function',
  ),
  ['emailSequenceQueue', emailSequenceQueue as unknown as QueueLike],
];

type Event = [string, ...unknown[]];
let events: Array<{ queue: string; event: Event }> = [];

function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function byQueue(list: typeof events): Record<string, Event[]> {
  const out: Record<string, Event[]> = {};
  for (const { queue, event } of list) (out[queue] ??= []).push(event);
  return out;
}

function adds(list: typeof events): Array<[string, ...unknown[]]> {
  return list.filter((e) => e.event[0] === 'add').map((e) => [e.queue, ...e.event.slice(1)]);
}

beforeEach(() => {
  events = [];
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2026-11-16T10:00:00.000Z'));

  for (const [label, q] of namedQueues) {
    const rec = (event: Event) => events.push({ queue: label, event: plain(event) });
    vi.mocked(q.add).mockImplementation(async (name: unknown, data: unknown, opts: unknown) => {
      rec(['add', name, data, opts]);
      return { id: 'job-mock' };
    });
    vi.mocked(q.getJobSchedulers).mockImplementation(async () => {
      rec(['getJobSchedulers']);
      return [{ key: `stale-${label}` }];
    });
    vi.mocked(q.removeJobScheduler).mockImplementation(async (key: unknown) => {
      rec(['removeJobScheduler', key]);
      return true;
    });
    (q as { getJobSchedulersCount?: unknown }).getJobSchedulersCount = vi.fn(async () => {
      rec(['getJobSchedulersCount']);
      return 0;
    });
  }

  vi.mocked(getTenantPool).mockImplementation(((dbName: string) => ({
    query: vi.fn(async (sql: string) => {
      if (sql.includes('master_rule_data')) return [[{ c: 3 }], null];
      return [(MARKETPLACES[dbName] ?? []).map((m) => ({ marketplace_id: m })), null];
    }),
  })) as never);
  vi.mocked(userRepository.findActiveWithDb).mockResolvedValue([ANN, BOB] as never);
  vi.mocked(userRepository.findById).mockImplementation((async (id: string) =>
    [ANN, BOB].find((u) => String(u.id) === String(id)) ?? null) as never);
  vi.mocked(eventSeederService.seedForUser).mockResolvedValue(undefined as never);
  vi.mocked(salesSnapshotService.syncAutopilotFlags).mockResolvedValue(undefined as never);
  vi.mocked(salesSnapshotService.hasAnySnapshot).mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('scheduler golden record', () => {
  it('start() makes exactly the recorded calls on every queue', async () => {
    await schedulerService.start();
    expect(byQueue(events)).toEqual(golden['boot']);
  });

  it('the hourly self-heal tick re-adds exactly the recorded rule-evaluation repeatables', async () => {
    await schedulerService.start();
    events = [];
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(byQueue(events)).toEqual(golden['selfHeal']);
  });

  it('registerForUser makes exactly the recorded calls, in order, for a two-marketplace tenant', async () => {
    await schedulerService.registerForUser(String(ANN.id), ANN.db_name);
    expect(adds(events)).toEqual(golden['registerAnn']);
    expect(events.every((e) => e.event[0] === 'add')).toBe(true); // registration never purges
    expect(vi.mocked(eventSeederService.seedForUser).mock.calls).toEqual([[String(ANN.id), ANN.db_name]]);
  });

  it('registerForUser for a tenant whose user row is missing', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue(null as never);
    await schedulerService.registerForUser(String(ANN.id), ANN.db_name);
    expect(adds(events)).toEqual(golden['registerAnnNoContact']);
  });

  it('registerForUser when the user lookup fails', async () => {
    vi.mocked(userRepository.findById).mockRejectedValue(new Error('db down'));
    await schedulerService.registerForUser(String(ANN.id), ANN.db_name);
    expect(adds(events)).toEqual(golden['registerAnnNoContact']);
  });

  it('registerForUser for a tenant with no active marketplace', async () => {
    await schedulerService.registerForUser(String(BOB.id), BOB.db_name);
    expect(adds(events)).toEqual(golden['registerBob']);
    expect(vi.mocked(eventSeederService.seedForUser).mock.calls).toEqual([[String(BOB.id), BOB.db_name]]);
  });
});
