/**
 * Tests for lifecycle event handling: which event moves a user into or out of
 * a flow, and — just as important — that nothing happens while the flows are
 * switched off, and that a failure never escapes into signup or onboarding.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const recordEvent       = vi.fn();
const enterFlowIfAbsent = vi.fn();
const endFlow           = vi.fn();
const queueAdd          = vi.fn();

vi.mock('../../repositories/lifecycle.repository.js', () => ({
  lifecycleRepository: {
    recordEvent: (...a: unknown[]) => recordEvent(...a),
    enterFlowIfAbsent: (...a: unknown[]) => enterFlowIfAbsent(...a),
    endFlow: (...a: unknown[]) => endFlow(...a),
  },
}));
vi.mock('../../lib/queue.js', () => ({
  lifecycleEmailQueue: { add: (...a: unknown[]) => queueAdd(...a) },
}));

const { lifecycleEventService } = await import('../../services/lifecycle-event.service.js');

beforeEach(() => {
  vi.stubEnv('LIFECYCLE_FLOWS', '1');
  recordEvent.mockResolvedValue(undefined);
  enterFlowIfAbsent.mockResolvedValue(true);
  endFlow.mockResolvedValue(true);
  queueAdd.mockResolvedValue({ id: 'j' });
});

describe('lifecycleEventService.emit', () => {
  it('is completely inert while no flow is enabled', async () => {
    vi.stubEnv('LIFECYCLE_FLOWS', '');
    await lifecycleEventService.emit(7, 'signed_up');
    await lifecycleEventService.emit(7, 'apis_connected');
    expect(recordEvent).not.toHaveBeenCalled();
    expect(enterFlowIfAbsent).not.toHaveBeenCalled();
    expect(endFlow).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('signed_up records the event, starts flow 1 and runs the user\'s sweep right away', async () => {
    await lifecycleEventService.emit('7', 'signed_up');

    expect(recordEvent).toHaveBeenCalledWith(7, 'signed_up', undefined, expect.any(Number));
    expect(enterFlowIfAbsent).toHaveBeenCalledWith(7, 1, 'signed_up', expect.any(Number));
    expect(queueAdd).toHaveBeenCalledWith('user', { userId: 7 }, expect.objectContaining({ jobId: expect.stringMatching(/^lifecycle-user-7-/) }));
  });

  it('a repeated signed_up keeps the first clock and queues nothing new', async () => {
    enterFlowIfAbsent.mockResolvedValue(false);
    await lifecycleEventService.emit(7, 'signed_up');
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('apis_connected ends flow 1', async () => {
    await lifecycleEventService.emit(7, 'apis_connected');
    expect(endFlow).toHaveBeenCalledWith(7, 1, 'apis_connected', expect.any(Number));
    expect(enterFlowIfAbsent).not.toHaveBeenCalled();
  });

  it('never throws, so a database failure cannot break signup', async () => {
    recordEvent.mockRejectedValue(new Error('db down'));
    await expect(lifecycleEventService.emit(7, 'signed_up')).resolves.toBeUndefined();
    expect(enterFlowIfAbsent).not.toHaveBeenCalled();
  });

  it('ignores an id that is not a user id', async () => {
    await lifecycleEventService.emit('abc', 'signed_up');
    expect(recordEvent).not.toHaveBeenCalled();
  });
});
