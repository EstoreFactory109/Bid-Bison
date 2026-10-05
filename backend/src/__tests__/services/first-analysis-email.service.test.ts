/**
 * Pins the hand-off between the first-analysis sweep and lifecycle flow 2.
 *
 * When a new account's first data has landed, the sweep sends "your data is
 * ready" (data-arrived). Flow 2's email 01 — the audit — replaces it, but only
 * when flow 2 says its email will actually go out. In every other case the
 * sweep must queue exactly what it always has, so nobody ends up with neither.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const claimFirst = vi.fn();
const claimIntegration = vi.fn();
const candidates = vi.fn();
const query = vi.fn();
const queueAdd = vi.fn();
const auditReady = vi.fn();
const enqueueFirstPlan = vi.fn();

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: {
    findFirstAnalysisCandidates: (...a: unknown[]) => candidates(...a),
    claimFirstAnalysisEmail: (...a: unknown[]) => claimFirst(...a),
    claimIntegrationCompleteEmail: (...a: unknown[]) => claimIntegration(...a),
  },
}));
vi.mock('../../lib/tenant-db.js', () => ({
  getTenantPool: () => ({ query: (...a: unknown[]) => query(...a) }),
}));
vi.mock('../../queues/email-sequence.queue.js', () => ({
  emailSequenceQueue: { add: (...a: unknown[]) => queueAdd(...a) },
}));
vi.mock('../../services/autopilot.service.js', () => ({
  autopilotService: { enqueueFirstPlan: (...a: unknown[]) => enqueueFirstPlan(...a) },
}));
vi.mock('../../services/lifecycle-event.service.js', () => ({
  lifecycleEventService: { auditReady: (...a: unknown[]) => auditReady(...a) },
}));

const { firstAnalysisEmailService } = await import('../../services/first-analysis-email.service.js');

/** A connected tenant whose first fetch has fully settled; core data DONE unless told otherwise. */
function settledTenant(core: { done: number; failed: number }) {
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('credential_type')) return [[{ credential_type: 'SP-API' }, { credential_type: 'Advertising-API' }]];
    if (sql.includes('core_data')) return [[{ core_data: core.done, core_failed: core.failed }]];
    return [[{ inflight: 0, terminal: 5, oldest_report: null }]];
  });
}

const queued = () => queueAdd.mock.calls.map((c) => c[0] as string);

beforeEach(() => {
  candidates.mockResolvedValue([{ id: 7, db_name: 'esf_db_x', email: 'a@example.com', name: 'Asha' }]);
  claimFirst.mockResolvedValue(true);
  claimIntegration.mockResolvedValue(true);
  queueAdd.mockResolvedValue({ id: 'job' });
  enqueueFirstPlan.mockResolvedValue(undefined);
  auditReady.mockResolvedValue({ replacesDataArrived: false });
});

describe('first-analysis sweep and lifecycle flow 2', () => {
  it('queues data-arrived exactly as before when flow 2 does not take over', async () => {
    settledTenant({ done: 2, failed: 0 });
    await firstAnalysisEmailService.run();

    expect(auditReady).toHaveBeenCalledWith(7);
    expect(queued()).toEqual(['data-arrived']);
    expect(queueAdd.mock.calls[0]?.[2]).toEqual({ jobId: 'first-analysis-7' });
  });

  it('queues nothing when flow 2\'s audit email replaces it', async () => {
    settledTenant({ done: 2, failed: 0 });
    auditReady.mockResolvedValue({ replacesDataArrived: true });
    await firstAnalysisEmailService.run();

    expect(queueAdd).not.toHaveBeenCalled();
    expect(claimFirst).toHaveBeenCalledWith(7); // the latch still closes: exactly one "ready" email
  });

  it('a failed first fetch still gets the reconnect email, and never starts flow 2', async () => {
    settledTenant({ done: 0, failed: 3 });
    await firstAnalysisEmailService.run();

    expect(auditReady).not.toHaveBeenCalled();
    expect(queued()).toEqual(['first-analysis-failed']);
  });
});
