/**
 * The B Mate task worker with BullMQ and Redis mocked (no Redis is needed): it listens on the
 * right queue, hands the job's ids to runJob, tells runJob when this is the last attempt, and
 * lets an error through so BullMQ can retry. A real Redis round trip is not covered here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Processor = (job: { id: string; data: { taskId: number; userId: number }; attemptsMade: number; opts: { attempts?: number } }) => Promise<void>;
const captured: { name?: string; processor?: Processor; opts?: Record<string, unknown>; ran: number } = { ran: 0 };

vi.mock('bullmq', () => ({
  Worker: class {
    constructor(name: string, processor: Processor, opts: Record<string, unknown>) {
      captured.name = name; captured.processor = processor; captured.opts = opts;
    }
    on() { return this; }
    async run() { captured.ran++; }
  },
}));
vi.mock('../../queues/redis.js', () => ({ redisConnection: { fake: true } }));
vi.mock('../../lib/queue.js', () => ({ QUEUE_NAMES: { BMATE_TASK: 'bmate-task' } }));
vi.mock('../../services/bmate-analysis-task.service.js', () => ({}));
vi.mock('../../services/bmate-keyword-task.service.js', () => ({}));
const runJob = vi.fn(async (..._a: unknown[]): Promise<string> => 'done');
vi.mock('../../services/bmate-task.service.js', () => ({ bmateTaskService: { runJob: (...a: unknown[]) => runJob(...a) } }));

await import('../../workers/bmate-task.worker.js');
const job = (attemptsMade: number, attempts?: number) => ({ id: 'bmate-task-9', data: { taskId: 9, userId: 192 }, attemptsMade, opts: attempts === undefined ? {} : { attempts } });

beforeEach(() => { runJob.mockReset().mockResolvedValue('done'); });

describe('bmate-task worker', () => {
  it('listens on the bmate-task queue, does not autorun, and is started once', () => {
    expect(captured.name).toBe('bmate-task');
    expect(captured.opts).toMatchObject({ autorun: false, concurrency: 2, connection: { fake: true } });
    expect(captured.ran).toBe(1);
  });

  it('passes only the ids, and marks the last of three attempts', async () => {
    await captured.processor!(job(0, 3));
    await captured.processor!(job(1, 3));
    await captured.processor!(job(2, 3));
    expect(runJob.mock.calls).toEqual([
      [{ taskId: 9, userId: 192 }, false],
      [{ taskId: 9, userId: 192 }, false],
      [{ taskId: 9, userId: 192 }, true],
    ]);
  });

  it('a job with no attempts setting is its own last attempt', async () => {
    await captured.processor!(job(0));
    expect(runJob).toHaveBeenCalledWith({ taskId: 9, userId: 192 }, true);
  });

  it('an error reaches BullMQ, so it can retry the job', async () => {
    runJob.mockRejectedValueOnce(new Error('db gone'));
    await expect(captured.processor!(job(0, 3))).rejects.toThrow('db gone');
  });
});
