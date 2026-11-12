import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { Queue, Worker } from 'bullmq';
import { closeAllWorkers, registerWorker, trackQueue } from '../../lib/bullmq-lifecycle.js';

describe('trackQueue', () => {
  it('gives the queue an error listener, so a Redis error event cannot throw', () => {
    const q = Object.assign(new EventEmitter(), { name: 'test-q' }) as unknown as Queue;
    trackQueue(q);
    expect(() => (q as unknown as EventEmitter).emit('error', new Error('ECONNRESET'))).not.toThrow();
  });
});

describe('closeAllWorkers', () => {
  it('closes every registered worker and never rejects, even when one close fails', async () => {
    const ok = { name: 'a', close: vi.fn(async () => undefined) } as unknown as Worker;
    const bad = { name: 'b', close: vi.fn(async () => { throw new Error('boom'); }) } as unknown as Worker;
    registerWorker(ok);
    registerWorker(bad);
    await expect(closeAllWorkers()).resolves.toBeUndefined();
    expect(ok.close).toHaveBeenCalled();
    expect(bad.close).toHaveBeenCalled();
  });
});
