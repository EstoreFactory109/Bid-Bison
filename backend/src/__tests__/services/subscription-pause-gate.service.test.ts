import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = 1_800_000_000;
const limit = vi.fn();

vi.mock('../../config/db.js', () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit }) }) }) },
}));

const { subscriptionPauseGate } = await import('../../services/subscription-pause-gate.service.js');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW * 1000);
  limit.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('subscriptionPauseGate', () => {
  it('is paused while the pause end is ahead', async () => {
    limit.mockResolvedValue([{ paused_until: NOW + 60 }]);
    expect(await subscriptionPauseGate.isPaused(1)).toBe(true);
    expect(await subscriptionPauseGate.shouldSkip(1, 'rule-evaluation')).toBe(true);
  });

  it('is not paused once the end has passed, a missed webhook cannot pause anyone forever', async () => {
    limit.mockResolvedValue([{ paused_until: NOW - 1 }]);
    expect(await subscriptionPauseGate.isPaused(1)).toBe(false);
  });

  it('is not paused with no pause recorded', async () => {
    limit.mockResolvedValue([{ paused_until: null }]);
    expect(await subscriptionPauseGate.isPaused(1)).toBe(false);
  });

  it('always skips Amazon-changing work for a data-only account (central fetch)', async () => {
    limit.mockResolvedValue([{ paused_until: null, data_only: 1 }]);
    expect(await subscriptionPauseGate.shouldSkip(1, 'rule-evaluation')).toBe(true);
  });

  it('fails open on a lookup error', async () => {
    limit.mockRejectedValue(new Error('db down'));
    expect(await subscriptionPauseGate.shouldSkip(1, 'rule-evaluation')).toBe(false);
  });
});
