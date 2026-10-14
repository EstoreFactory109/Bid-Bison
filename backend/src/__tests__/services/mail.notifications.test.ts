/**
 * Tests for the three notification templates added for the follow-up emails:
 * the daily ops digest, the one-shot no-card alert, and the user-facing
 * "integration complete" email.
 *
 * WHY TEMPLATES ARE WORTH TESTING AT ALL
 * These render from live data with holes in it — an account with no phone, a
 * summary whose queries all failed, a name a user typed themselves. A template
 * that throws on a null takes down the job that sends it, and the failure
 * surfaces days later as "we never got the digest". Each case below is a shape
 * the real callers can produce.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendMail = vi.fn();

vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: (...a: unknown[]) => sendMail(...a) }) },
}));

// Captured into module-level consts at import time, so they must be set first.
process.env['NOTIFY_EMAILS'] = 'ops@bidbison.com,sales@bidbison.com';
process.env['SUPPORT_EMAIL'] = 'no-reply@bidbison.com';
process.env['APP_URL'] = 'https://members.bidbison.com/dashboard';

const {
  sendOpsDailyDigest,
  sendCardNotConnectedNotification,
  sendIntegrationCompleteEmail,
  sendDataArrivedEmail,
} = await import('../../services/mail.service.js');

const sent = (): Record<string, any> => sendMail.mock.calls[0]?.[0];

const account = (over: Record<string, unknown> = {}) => ({
  userId: 7,
  name: 'Jane Seller',
  email: 'jane@example.com',
  phone: '+91 9876543210',
  accountType: 'Seller',
  joinedAt: 1_788_000_000,
  daysSinceSignup: 3,
  stripeStatus: 'trialing',
  amazonConnected: false,
  cardOnFile: false,
  ...over,
});

beforeEach(() => {
  sendMail.mockResolvedValue({ messageId: 'msg-1', response: '250 OK' });
});

describe('daily ops digest', () => {
  it('goes to the whole notify list with the counts in the subject', async () => {
    await sendOpsDailyDigest({
      lookbackDays: 30,
      reviewed: 12,
      noAmazon: [account()],
      noCard: [account(), account({ userId: 8, email: 'bob@example.com' })],
      omittedNoAmazon: 0,
      omittedNoCard: 0,
    });

    expect(sent()['to']).toEqual(['ops@bidbison.com', 'sales@bidbison.com']);
    expect(sent()['subject']).toContain('1 without Amazon');
    expect(sent()['subject']).toContain('2 without a card');
  });

  it('renders the phone number and email of everyone to call', async () => {
    await sendOpsDailyDigest({
      lookbackDays: 30,
      reviewed: 1,
      noAmazon: [account()],
      noCard: [],
      omittedNoAmazon: 0,
      omittedNoCard: 0,
    });

    expect(sent()['html']).toContain('jane@example.com');
    expect(sent()['html']).toContain('+91 9876543210');
    // Plain-text alternative is generated for every HTML mail (spam scoring).
    expect(sent()['text']).toContain('Jane Seller');
  });

  it('renders an empty digest without throwing', async () => {
    await sendOpsDailyDigest({
      lookbackDays: 30,
      reviewed: 0,
      noAmazon: [],
      noCard: [],
      omittedNoAmazon: 0,
      omittedNoCard: 0,
    });

    expect(sent()['html']).toContain('Nobody in this state today');
  });

  it('says how many rows the cap left out', async () => {
    await sendOpsDailyDigest({
      lookbackDays: 30,
      reviewed: 200,
      noAmazon: [account()],
      noCard: [],
      omittedNoAmazon: 40,
      omittedNoCard: 0,
    });

    expect(sent()['html']).toContain('40 more not listed');
    // The header count is the true total, not the rendered subset.
    expect(sent()['subject']).toContain('41 without Amazon');
  });

  it('escapes a name the user typed themselves', async () => {
    await sendOpsDailyDigest({
      lookbackDays: 30,
      reviewed: 1,
      noAmazon: [account({ name: '<script>alert(1)</script>' })],
      noCard: [],
      omittedNoAmazon: 0,
      omittedNoCard: 0,
    });

    expect(sent()['html']).not.toContain('<script>');
    expect(sent()['html']).toContain('&lt;script&gt;');
  });

  it('shows Unknown for an account whose tenant DB could not be read', async () => {
    await sendOpsDailyDigest({
      lookbackDays: 30,
      reviewed: 1,
      noAmazon: [account({ amazonConnected: null })],
      noCard: [],
      omittedNoAmazon: 0,
      omittedNoCard: 0,
    });

    expect(sent()['html']).toContain('Unknown');
  });
});

describe('no-card alert', () => {
  it('names the account and the age in the subject', async () => {
    await sendCardNotConnectedNotification({
      name: 'Jane Seller',
      email: 'jane@example.com',
      userId: 7,
      phone: '+91 9876543210',
      joinedAt: 1_788_000_000,
      daysSinceSignup: 2,
      stripeStatus: 'trialing',
      amazonConnected: true,
    });

    expect(sent()['subject']).toBe('No card on file after 2 days - Jane Seller (jane@example.com)');
    expect(sent()['to']).toEqual(['ops@bidbison.com', 'sales@bidbison.com']);
  });

  it('renders with no phone, no signup date and no billing status', async () => {
    await sendCardNotConnectedNotification({
      name: 'Unknown',
      email: 'nobody@example.com',
      userId: 9,
      phone: 'Not provided',
      joinedAt: null,
      daysSinceSignup: 2,
      stripeStatus: null,
      amazonConnected: null,
    });

    expect(sent()['html']).toContain('Not provided');
    expect(sent()['html']).toContain('none');
  });
});

describe('integration-complete email', () => {
  it('greets the user by first name and carries the one-click unsubscribe headers', async () => {
    await sendIntegrationCompleteEmail('jane@example.com', 'Jane Seller', 42, {
      reports: 812,
      marketplaces: 3,
      fromDate: '2026-06-01',
      toDate: '2026-09-09',
    });

    expect(sent()['to']).toBe('jane@example.com');
    expect(sent()['subject']).toContain('Jane');
    expect(sent()['html']).toContain('2026-06-01');
    expect(sent()['html']).toContain('812');
    expect(sent()['headers']['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });

  it('drops the stat strip when every summary query failed', async () => {
    await sendIntegrationCompleteEmail('jane@example.com', 'Jane', 42, null);

    expect(sent()['html']).toContain('fully integrated');
    expect(sent()['html']).not.toContain('Report Files Integrated');
  });

  it('omits the date range but keeps the counts when only the range is missing', async () => {
    await sendIntegrationCompleteEmail('jane@example.com', 'Jane', 42, {
      reports: 40,
      marketplaces: 1,
      fromDate: null,
      toDate: null,
    });

    expect(sent()['html']).toContain('Report Files Integrated');
    expect(sent()['html']).not.toContain('Data Coverage');
  });
});


describe('data-arrived email', () => {
  beforeEach(() => sendMail.mockClear());

  it('leads with setting up Autopilot when the seller can, linking to its setup dialog', async () => {
    await sendDataArrivedEmail('jane@example.com', 'Jane Seller', null, 7, true);
    const html = String(sent()['html']);
    expect(html).toContain('Your next step');
    expect(html).toContain('https://members.bidbison.com/automation/autopilot?setup=1');
    expect(html).toContain('view your dashboard');
    expect(html).not.toContain('View Your Dashboard &#8594;');
  });

  it('keeps the plain dashboard button otherwise', async () => {
    await sendDataArrivedEmail('jane@example.com', 'Jane Seller', null, 7);
    const html = String(sent()['html']);
    expect(html).not.toContain('autopilot?setup=1');
    expect(html).toContain('View Your Dashboard &#8594;');
  });
});
