/**
 * Tests for ops-digest.service — the end-of-day list of accounts to chase.
 *
 * ONE EMAIL, TWO STANDING LISTS
 * "Has not connected Amazon" and "has no card" are states, not events, so they
 * are reported as a daily roll-up instead of a per-account drip. The digest is
 * sent even when both lists are empty: silence would be indistinguishable from
 * a dead cron, which is exactly how a follow-up list stops being trusted.
 *
 * UNKNOWN IS NOT "FINE"
 * getTenantConnectionState returns null when a tenant DB cannot be read. That
 * account is LISTED (rendered as Unknown) rather than filtered out — dropping
 * it would silently shrink the list on a partial outage, and a wasted call is
 * cheaper than a lead nobody ever sees.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { USER_TYPE } from '../../constants/user-types.js';

const findCandidates      = vi.fn();
const connectionState     = vi.fn();
const hasPaymentMethod    = vi.fn();
const sendDigest          = vi.fn();

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findOpsDigestCandidates: (...a: unknown[]) => findCandidates(...a) },
}));

vi.mock('../../lib/tenant-connection.js', () => ({
  getTenantConnectionState: (...a: unknown[]) => connectionState(...a),
}));

vi.mock('../../lib/stripe.client.js', () => ({
  stripeClient: { hasDefaultPaymentMethod: (...a: unknown[]) => hasPaymentMethod(...a) },
}));

vi.mock('../../services/mail.service.js', () => ({
  sendOpsDailyDigest: (...a: unknown[]) => sendDigest(...a),
}));

const { opsDigestService } = await import('../../services/ops-digest.service.js');

const DAY = 86_400;
const nowSec = (): number => Math.floor(Date.now() / 1000);

const row = (over: Record<string, unknown> = {}) => ({
  id: 7,
  name: 'Jane Seller',
  email: 'jane@example.com',
  contact_no: '9876543210',
  country_code: '+91',
  user_type: USER_TYPE.ROLE_SELLER,
  stripe_id: 'cus_123',
  stripe_status: 'trialing',
  db_name: 'esf_db_abc_jane',
  created_at: nowSec() - 3 * DAY,
  ...over,
});

const connected = { spApi: true, advertisingApi: true, both: true };
const halfConnected = { spApi: true, advertisingApi: false, both: false };

/** The single payload the service hands to the mail layer. */
const payload = (): Record<string, any> => sendDigest.mock.calls[0]?.[0];

beforeEach(() => {
  findCandidates.mockResolvedValue([row()]);
  connectionState.mockResolvedValue(connected);
  hasPaymentMethod.mockResolvedValue(true);
  sendDigest.mockResolvedValue(undefined);
});

describe('classification', () => {
  it('lists an account that has neither Amazon nor a card in both sections', async () => {
    connectionState.mockResolvedValue(halfConnected);
    hasPaymentMethod.mockResolvedValue(false);

    await opsDigestService.run();

    expect(payload()['noAmazon']).toHaveLength(1);
    expect(payload()['noCard']).toHaveLength(1);
    expect(payload()['reviewed']).toBe(1);
  });

  it('lists a fully set-up account in neither section but still counts it', async () => {
    await opsDigestService.run();

    expect(payload()['noAmazon']).toHaveLength(0);
    expect(payload()['noCard']).toHaveLength(0);
    expect(payload()['reviewed']).toBe(1);
  });

  it('treats SP-API alone as not connected — one API is not a working product', async () => {
    connectionState.mockResolvedValue(halfConnected);

    await opsDigestService.run();

    expect(payload()['noAmazon']).toHaveLength(1);
    expect(payload()['noAmazon'][0]['amazonConnected']).toBe(false);
  });

  it('lists an unreadable tenant as Unknown rather than dropping it', async () => {
    connectionState.mockResolvedValue(null);

    await opsDigestService.run();

    expect(payload()['noAmazon']).toHaveLength(1);
    expect(payload()['noAmazon'][0]['amazonConnected']).toBeNull();
  });

  it('counts an account with no Stripe customer as having no card, without calling Stripe', async () => {
    findCandidates.mockResolvedValue([row({ stripe_id: null })]);

    await opsDigestService.run();

    expect(hasPaymentMethod).not.toHaveBeenCalled();
    expect(payload()['noCard']).toHaveLength(1);
    expect(payload()['noCard'][0]['cardOnFile']).toBe(false);
  });
});

describe('row content — what the caller needs on screen', () => {
  it('carries name, email, phone, account type and age', async () => {
    connectionState.mockResolvedValue(halfConnected);

    await opsDigestService.run();

    expect(payload()['noAmazon'][0]).toMatchObject({
      userId: 7,
      name: 'Jane Seller',
      email: 'jane@example.com',
      phone: '+91 9876543210',
      accountType: 'Seller',
      stripeStatus: 'trialing',
      daysSinceSignup: 3,
    });
  });

  it('says "Not provided" when there is no phone number to call', async () => {
    findCandidates.mockResolvedValue([row({ contact_no: null, country_code: null })]);
    connectionState.mockResolvedValue(halfConnected);

    await opsDigestService.run();

    expect(payload()['noAmazon'][0]['phone']).toBe('Not provided');
  });

  it('labels an agency row as an agency', async () => {
    findCandidates.mockResolvedValue([row({ user_type: USER_TYPE.ROLE_USER })]);
    connectionState.mockResolvedValue(halfConnected);

    await opsDigestService.run();

    expect(payload()['noAmazon'][0]['accountType']).toBe('Agency');
  });

  it('leaves the age blank rather than inventing one when created_at is missing', async () => {
    findCandidates.mockResolvedValue([row({ created_at: null })]);
    connectionState.mockResolvedValue(halfConnected);

    await opsDigestService.run();

    expect(payload()['noAmazon'][0]['daysSinceSignup']).toBeNull();
    expect(payload()['noAmazon'][0]['joinedAt']).toBeNull();
  });
});

describe('ordering and size', () => {
  it('puts the newest signups first — those are the warm leads', async () => {
    findCandidates.mockResolvedValue([
      row({ id: 1, created_at: nowSec() - 20 * DAY }),
      row({ id: 2, created_at: nowSec() - 1 * DAY }),
      row({ id: 3, created_at: nowSec() - 9 * DAY }),
    ]);
    connectionState.mockResolvedValue(halfConnected);
    hasPaymentMethod.mockResolvedValue(false);

    await opsDigestService.run();

    expect(payload()['noAmazon'].map((a: { userId: number }) => a.userId)).toEqual([2, 3, 1]);
    expect(payload()['noCard'].map((a: { userId: number }) => a.userId)).toEqual([2, 3, 1]);
  });

  it('caps each section and reports how many were left out', async () => {
    vi.stubEnv('OPS_DIGEST_MAX_ROWS', '2');
    findCandidates.mockResolvedValue([
      row({ id: 1, created_at: nowSec() - 3 * DAY }),
      row({ id: 2, created_at: nowSec() - 2 * DAY }),
      row({ id: 3, created_at: nowSec() - 1 * DAY }),
    ]);
    connectionState.mockResolvedValue(halfConnected);

    await opsDigestService.run();

    expect(payload()['noAmazon']).toHaveLength(2);
    expect(payload()['omittedNoAmazon']).toBe(1);
    expect(payload()['omittedNoCard']).toBe(0);
  });
});

describe('the lookback window', () => {
  it('asks for signups from the last 30 days by default', async () => {
    await opsDigestService.run();

    const cutoff = findCandidates.mock.calls[0]?.[0] as number;
    expect(Math.round((nowSec() - cutoff) / DAY)).toBe(30);
    expect(payload()['lookbackDays']).toBe(30);
  });

  it('honours OPS_DIGEST_LOOKBACK_DAYS', async () => {
    vi.stubEnv('OPS_DIGEST_LOOKBACK_DAYS', '7');

    await opsDigestService.run();

    const cutoff = findCandidates.mock.calls[0]?.[0] as number;
    expect(Math.round((nowSec() - cutoff) / DAY)).toBe(7);
    expect(payload()['lookbackDays']).toBe(7);
  });

  it('falls back to the default on a junk override', async () => {
    vi.stubEnv('OPS_DIGEST_LOOKBACK_DAYS', 'soon');

    await opsDigestService.run();

    expect(payload()['lookbackDays']).toBe(30);
  });
});

describe('resilience', () => {
  it('sends an empty digest rather than nothing when there is nobody to chase', async () => {
    findCandidates.mockResolvedValue([]);

    await opsDigestService.run();

    expect(sendDigest).toHaveBeenCalledTimes(1);
    expect(payload()['reviewed']).toBe(0);
    expect(payload()['noAmazon']).toEqual([]);
  });

  it('still sends the digest when the candidate query fails', async () => {
    findCandidates.mockRejectedValue(new Error('main DB gone'));

    await opsDigestService.run();

    expect(sendDigest).toHaveBeenCalledTimes(1);
    expect(payload()['reviewed']).toBe(0);
  });
});
