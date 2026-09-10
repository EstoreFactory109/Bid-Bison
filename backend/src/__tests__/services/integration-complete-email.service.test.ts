/**
 * Tests for integration-complete-email.service — the "we have finished
 * integrating everything" follow-up.
 *
 * THE CUTOFF IS THE WHOLE DESIGN
 * The nightly seeder creates fresh PENDING events every night, forever, so
 * "no events in flight" is never true for a live tenant. The sweep therefore
 * only counts events created up to the moment the data-arrived email fired
 * (users.first_analysis_email_sent_at) — the onboarding backlog. A regression
 * that drops that cutoff makes this email unsendable rather than noisy, which
 * is why the query the service issues is asserted here, not just its outcome.
 *
 * EVERY EXIT CLAIMS OR DOES NOT CLAIM, DELIBERATELY
 * The latch (claimIntegrationCompleteEmail) means "no integration email is
 * owed". A claim without an enqueue is how the service says "stop asking about
 * this account" — used for a wedged backlog. Claiming on any other early exit
 * would silently cancel an email the account is still owed, so those paths must
 * leave the latch alone.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const findCandidates   = vi.fn();
const claimIntegration = vi.fn();
const markForExisting  = vi.fn();
const connectionState  = vi.fn();
const query            = vi.fn();
const queueAdd         = vi.fn();
const getValue         = vi.fn();
const setValue         = vi.fn();

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: {
    findIntegrationCompleteCandidates: (...a: unknown[]) => findCandidates(...a),
    claimIntegrationCompleteEmail: (...a: unknown[]) => claimIntegration(...a),
    markIntegrationCompleteEmailForExisting: (...a: unknown[]) => markForExisting(...a),
  },
}));

vi.mock('../../repositories/app-settings.repository.js', () => ({
  appSettingsRepository: {
    getValue: (...a: unknown[]) => getValue(...a),
    setValue: (...a: unknown[]) => setValue(...a),
  },
}));

vi.mock('../../lib/tenant-db.js', () => ({
  getTenantPool: () => ({ query: (...a: unknown[]) => query(...a) }),
}));

vi.mock('../../lib/tenant-connection.js', () => ({
  getTenantConnectionState: (...a: unknown[]) => connectionState(...a),
}));

vi.mock('../../queues/email-sequence.queue.js', () => ({
  emailSequenceQueue: { add: (...a: unknown[]) => queueAdd(...a) },
}));

const { integrationCompleteEmailService, fetchIntegrationSummary } = await import(
  '../../services/integration-complete-email.service.js'
);

const HOUR = 3600;
const DAY = 86_400;
const nowSec = (): number => Math.floor(Date.now() / 1000);

const candidate = (over: Record<string, unknown> = {}) => ({
  id: 42,
  db_name: 'esf_db_abc_seller',
  email: 'seller@example.com',
  name: 'Big Seller',
  first_analysis_email_sent_at: nowSec() - 2 * DAY,
  ...over,
});

/** mysql2 shape: [rows, fields]. SUM() comes back as a string in practice. */
const backlog = (inflight: number | string, done: number | string) =>
  [[{ inflight, done }], []];

beforeEach(() => {
  findCandidates.mockResolvedValue([candidate()]);
  claimIntegration.mockResolvedValue(true);
  connectionState.mockResolvedValue({ spApi: true, advertisingApi: true, both: true });
  query.mockResolvedValue(backlog(0, 120));
  queueAdd.mockResolvedValue({ id: 'job-1' });
});

describe('run — the backlog has drained', () => {
  it('claims the latch and enqueues the email exactly once', async () => {
    await integrationCompleteEmailService.run();

    expect(claimIntegration).toHaveBeenCalledExactlyOnceWith(42);
    expect(queueAdd).toHaveBeenCalledTimes(1);
    const [name, data, opts] = queueAdd.mock.calls[0] as [string, Record<string, unknown>, Record<string, unknown>];
    expect(name).toBe('integration-complete');
    expect(data).toMatchObject({ type: 'integration-complete', userId: '42', email: 'seller@example.com' });
    // Deterministic jobId — a re-swept candidate cannot double-send even if the
    // latch write and the enqueue interleave badly.
    expect(opts['jobId']).toBe('integration-complete-42');
  });

  it('counts only events created up to the data-arrived cutoff', async () => {
    const sentAt = nowSec() - 5 * DAY;
    findCandidates.mockResolvedValue([candidate({ first_analysis_email_sent_at: sentAt })]);

    await integrationCompleteEmailService.run();

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('created_at <= ?');
    expect(params).toEqual([sentAt]);
  });

  it('ignores an in-flight event the pipeline will never process (status <> 1)', async () => {
    // The status filter lives in SQL, so this asserts the query keeps it:
    // without it one disabled row blocks the email forever.
    await integrationCompleteEmailService.run();
    const [sql] = query.mock.calls[0] as [string];
    expect(sql).toContain('status = 1');
  });

  it('does not enqueue when another sweep won the claim', async () => {
    claimIntegration.mockResolvedValue(false);

    await integrationCompleteEmailService.run();

    expect(queueAdd).not.toHaveBeenCalled();
  });
});

describe('run — the backlog is still draining', () => {
  it('leaves the latch open so the next sweep re-checks', async () => {
    query.mockResolvedValue(backlog(37, 90));

    await integrationCompleteEmailService.run();

    expect(claimIntegration).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('gives up after 21 days — claims the latch WITHOUT sending', async () => {
    // Something is wedged. Telling a seller their integration finished when it
    // did not is worse than telling them nothing, so this exit is silent.
    findCandidates.mockResolvedValue([candidate({ first_analysis_email_sent_at: nowSec() - 22 * DAY })]);
    query.mockResolvedValue(backlog(4, 900));

    await integrationCompleteEmailService.run();

    expect(claimIntegration).toHaveBeenCalledExactlyOnceWith(42);
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('keeps waiting at 20 days', async () => {
    findCandidates.mockResolvedValue([candidate({ first_analysis_email_sent_at: nowSec() - 20 * DAY })]);
    query.mockResolvedValue(backlog(4, 900));

    await integrationCompleteEmailService.run();

    expect(claimIntegration).not.toHaveBeenCalled();
  });
});

describe('run — accounts with nothing to announce', () => {
  it('skips a half-connected account', async () => {
    connectionState.mockResolvedValue({ spApi: true, advertisingApi: false, both: false });

    await integrationCompleteEmailService.run();

    expect(query).not.toHaveBeenCalled();
    expect(claimIntegration).not.toHaveBeenCalled();
  });

  it('skips — without claiming — when the tenant DB could not be read', async () => {
    // null is "unknown", not "disconnected". Claiming here would cancel an
    // email the account may well still be owed once the DB comes back.
    connectionState.mockResolvedValue(null);

    await integrationCompleteEmailService.run();

    expect(claimIntegration).not.toHaveBeenCalled();
  });

  it('skips when the backlog settled but produced no data at all', async () => {
    query.mockResolvedValue(backlog(0, 0));

    await integrationCompleteEmailService.run();

    expect(claimIntegration).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('skips when the backlog query itself fails', async () => {
    query.mockRejectedValue(new Error('tenant DB gone'));

    await integrationCompleteEmailService.run();

    expect(claimIntegration).not.toHaveBeenCalled();
  });

  it('does nothing when there are no candidates', async () => {
    findCandidates.mockResolvedValue([]);

    await integrationCompleteEmailService.run();

    expect(connectionState).not.toHaveBeenCalled();
  });

  it('survives a candidate-query failure', async () => {
    findCandidates.mockRejectedValue(new Error('main DB gone'));

    await expect(integrationCompleteEmailService.run()).resolves.toBeUndefined();
  });
});

describe('run — one bad tenant does not stop the sweep', () => {
  it('keeps processing after a per-candidate failure', async () => {
    findCandidates.mockResolvedValue([
      candidate({ id: 1, db_name: 'db_one' }),
      candidate({ id: 2, db_name: 'db_two' }),
    ]);
    connectionState
      .mockRejectedValueOnce(new Error('pool exhausted'))
      .mockResolvedValue({ spApi: true, advertisingApi: true, both: true });

    await integrationCompleteEmailService.run();

    expect(claimIntegration).toHaveBeenCalledExactlyOnceWith(2);
  });
});

describe('fetchIntegrationSummary', () => {
  it('reads the report count, marketplace count and date range', async () => {
    query
      .mockResolvedValueOnce([[{ c: 812 }], []])
      .mockResolvedValueOnce([[{ c: 3 }], []])
      .mockResolvedValueOnce([[{ from_date: '2026-06-01', to_date: '2026-09-09' }], []]);

    const summary = await fetchIntegrationSummary('esf_db_abc_seller', 1_788_000_000);

    expect(summary).toEqual({
      reports: 812,
      marketplaces: 3,
      fromDate: '2026-06-01',
      toDate: '2026-09-09',
    });
  });

  it('degrades to nulls/zeros rather than failing the email', async () => {
    // The email is worth sending without its stat strip.
    query.mockRejectedValue(new Error('no such table'));

    const summary = await fetchIntegrationSummary('esf_db_abc_seller', null);

    expect(summary).toEqual({ reports: 0, marketplaces: 0, fromDate: null, toDate: null });
  });
});

describe('backfillExistingUsers — the rollout latch', () => {
  it('closes the latch for pre-existing users on the first run', async () => {
    getValue.mockResolvedValue(null);
    markForExisting.mockResolvedValue(1_284);

    await integrationCompleteEmailService.backfillExistingUsers();

    expect(markForExisting).toHaveBeenCalledTimes(1);
    expect(setValue).toHaveBeenCalledWith('integration_complete_email_backfill_done', 'true');
  });

  it('never runs twice — a restart must not disqualify a live candidate', async () => {
    // An account mid-backfill right now has first_analysis set and the latch
    // open; re-running the backfill would mark it handled and eat its email.
    getValue.mockResolvedValue('true');

    await integrationCompleteEmailService.backfillExistingUsers();

    expect(markForExisting).not.toHaveBeenCalled();
    expect(setValue).not.toHaveBeenCalled();
  });
});

describe('timing guard', () => {
  it('treats a candidate emailed an hour ago as still draining', async () => {
    findCandidates.mockResolvedValue([candidate({ first_analysis_email_sent_at: nowSec() - HOUR })]);
    query.mockResolvedValue(backlog(1, 5));

    await integrationCompleteEmailService.run();

    expect(queueAdd).not.toHaveBeenCalled();
  });
});
