/**
 * Tests for the cancel flow's events and one-click links.
 *
 * The links are public and act on a billing matter, so what is pinned is what
 * they can and cannot do: a valid token for the current cancellation records
 * its one action, once; a forged, edited or stale one changes nothing. And
 * none of it touches Stripe — the in-app cancel already counts on its own.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateActionToken, verifyActionToken } from '../../utils/lifecycle-action-token.util.js';

const findById = vi.fn();
const recordEvent = vi.fn();
const enterFlow = vi.fn();
const endFlow = vi.fn();
const getActiveState = vi.fn();
const mergeFlowData = vi.fn();
const queueAdd = vi.fn();

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: (...a: unknown[]) => findById(...a) },
}));
vi.mock('../../repositories/lifecycle.repository.js', () => ({
  lifecycleRepository: {
    recordEvent: (...a: unknown[]) => recordEvent(...a),
    enterFlow: (...a: unknown[]) => enterFlow(...a),
    endFlow: (...a: unknown[]) => endFlow(...a),
    getActiveState: (...a: unknown[]) => getActiveState(...a),
    mergeFlowData: (...a: unknown[]) => mergeFlowData(...a),
  },
}));
vi.mock('../../services/lifecycle-account.service.js', () => ({
  isLifecycleAccount: (u: { user_type: number; parent: number }) => u.user_type === 3 && !u.parent,
}));
vi.mock('../../lib/queue.js', () => ({
  lifecycleEmailQueue: { add: (...a: unknown[]) => queueAdd(...a) },
}));

const { lifecycleCancelService } = await import('../../services/lifecycle-cancel.service.js');

const RUN = 1_760_000_000;
const CANCEL_DATE = RUN + 20 * 86_400;
const tok = (action: string, over: { userId?: number; run?: number } = {}) =>
  generateActionToken({ userId: over.userId ?? 7, run: over.run ?? RUN, action });

function cancelRun(data: Record<string, unknown> = {}) {
  return { user_id: 7, flow: 4, entry_event: 'cancel_requested', entered_at: RUN, ended_at: null, end_reason: null, data: { cancel_date: CANCEL_DATE, ...data } };
}

beforeEach(() => {
  vi.stubEnv('LIFECYCLE_FLOWS', '4');
  findById.mockResolvedValue({ id: 7, user_type: 3, parent: 0 });
  recordEvent.mockResolvedValue(undefined);
  enterFlow.mockResolvedValue(true);
  endFlow.mockResolvedValue(true);
  getActiveState.mockResolvedValue(cancelRun());
  mergeFlowData.mockResolvedValue(true);
  queueAdd.mockResolvedValue({ id: 'j' });
});

describe('action tokens', () => {
  it('round-trip, and reject any edit', () => {
    const t = tok('reason:price');
    expect(verifyActionToken(t)).toEqual({ userId: 7, run: RUN, action: 'reason:price' });

    const [payload, sig] = t.split('.');
    const edited = Buffer.from(JSON.stringify({ u: 7, r: RUN, a: 'reason:results' })).toString('base64url');
    expect(verifyActionToken(`${edited}.${sig}`)).toBeNull();
    expect(verifyActionToken(`${payload}.${'0'.repeat(64)}`)).toBeNull();
    expect(verifyActionToken('garbage')).toBeNull();
  });
});

describe('cancelRequested', () => {
  it('starts flow 4 — ending flows 1-3 — timed off the cancel date, and sends 01 now', async () => {
    await lifecycleCancelService.cancelRequested('7', CANCEL_DATE);
    expect(recordEvent).toHaveBeenCalledWith(7, 'cancel_requested', { cancel_date: CANCEL_DATE }, expect.any(Number));
    expect(enterFlow).toHaveBeenCalledWith(7, 4, 'cancel_requested', expect.any(Number), {
      replaces: [1, 2, 3], data: { cancel_date: CANCEL_DATE },
    });
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });

  it('does nothing while flow 4 is off, or for an agency-managed account', async () => {
    vi.stubEnv('LIFECYCLE_FLOWS', '1,2,3');
    await lifecycleCancelService.cancelRequested(7, CANCEL_DATE);
    vi.stubEnv('LIFECYCLE_FLOWS', '4');
    findById.mockResolvedValue({ id: 7, user_type: 3, parent: 9 });
    await lifecycleCancelService.cancelRequested(7, CANCEL_DATE);
    expect(enterFlow).not.toHaveBeenCalled();
  });

  it('never throws into the cancel request', async () => {
    enterFlow.mockRejectedValue(new Error('db down'));
    await expect(lifecycleCancelService.cancelRequested(7, CANCEL_DATE)).resolves.toBeUndefined();
  });
});

describe('reactivated', () => {
  it('ends flow 4 and records it', async () => {
    await lifecycleCancelService.reactivated('7');
    expect(endFlow).toHaveBeenCalledWith(7, 4, 'reactivated', expect.any(Number));
    expect(recordEvent).toHaveBeenCalledWith(7, 'reactivated', undefined, expect.any(Number));
  });
});

describe('confirm link', () => {
  it('finalises the cancellation early and sends email 02 now', async () => {
    const result = await lifecycleCancelService.confirm(tok('confirm'));
    expect(result).toEqual({ ok: true, cancelDate: CANCEL_DATE });
    expect(mergeFlowData).toHaveBeenCalledWith(7, 4, RUN, { finalised_at: expect.any(Number) }, expect.any(Number));
    expect(recordEvent).toHaveBeenCalledWith(7, 'cancel_finalised', { via: 'confirm_link' }, expect.any(Number));
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });

  it('is idempotent — a second click changes nothing', async () => {
    getActiveState.mockResolvedValue(cancelRun({ finalised_at: RUN + 60 }));
    expect((await lifecycleCancelService.confirm(tok('confirm'))).ok).toBe(true);
    expect(mergeFlowData).not.toHaveBeenCalled();
  });

  it('refuses a reason token, a forged token, or a link from another cancellation', async () => {
    expect(await lifecycleCancelService.confirm(tok('reason:price'))).toEqual({ ok: false, reason: 'invalid' });
    expect(await lifecycleCancelService.confirm('forged.token')).toEqual({ ok: false, reason: 'invalid' });
    expect(await lifecycleCancelService.confirm(tok('confirm', { run: RUN - 999 }))).toEqual({ ok: false, reason: 'expired' });
    getActiveState.mockResolvedValue(null); // reactivated since
    expect(await lifecycleCancelService.confirm(tok('confirm'))).toEqual({ ok: false, reason: 'expired' });
    expect(mergeFlowData).not.toHaveBeenCalled();
  });
});

describe('reason links', () => {
  it('records the reason and when, for the matching email 03', async () => {
    expect((await lifecycleCancelService.reason(tok('reason:results'))).ok).toBe(true);
    expect(mergeFlowData).toHaveBeenCalledWith(7, 4, RUN, { reason: 'results', reason_at: expect.any(Number) }, expect.any(Number));
    expect(recordEvent).toHaveBeenCalledWith(7, 'cancel_reason_submitted', { reason: 'results' }, expect.any(Number));
  });

  it('keeps the first answer — so a later click, or a scanner, cannot change it', async () => {
    getActiveState.mockResolvedValue(cancelRun({ reason: 'price', reason_at: RUN + 5 }));
    expect((await lifecycleCancelService.reason(tok('reason:complex'))).ok).toBe(true);
    expect(mergeFlowData).not.toHaveBeenCalled();
  });

  it('rejects an unknown reason and a confirm token', async () => {
    expect(await lifecycleCancelService.reason(tok('reason:bored'))).toEqual({ ok: false, reason: 'invalid' });
    expect(await lifecycleCancelService.reason(tok('confirm'))).toEqual({ ok: false, reason: 'invalid' });
  });
});
