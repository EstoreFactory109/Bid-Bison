/**
 * Tests for unsubscribe, both ways a user can reach it.
 *
 * Every marketing email advertises RFC 8058 one-click unsubscribe
 * (List-Unsubscribe-Post: List-Unsubscribe=One-Click). Gmail and Yahoo act on
 * that by POSTing to the List-Unsubscribe URL from their own Unsubscribe button,
 * so a missing POST handler means that button silently does nothing — which
 * bulk-sender rules treat as non-compliance. The footer link (GET) must keep
 * working exactly as it did.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateUnsubscribeToken } from '../../utils/unsubscribe-token.util.js';

const setEmailSubscribed = vi.fn();
const setWeekly = vi.fn();
const findById = vi.fn();

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: {
    setEmailSubscribed: (...a: unknown[]) => setEmailSubscribed(...a),
    setWeeklyReportSubscribed: (...a: unknown[]) => setWeekly(...a),
    findById: (...a: unknown[]) => findById(...a),
  },
}));

const { emailPreferenceController } = await import('../../controllers/email-preference.controller.js');

function mockRes() {
  const res = {
    statusCode: 0,
    body: '' as unknown,
    status(code: number) { this.statusCode = code; return this; },
    type() { return this; },
    send(payload: unknown) { this.body = payload; return this; },
  };
  return res;
}

beforeEach(() => {
  setEmailSubscribed.mockResolvedValue(undefined);
  setWeekly.mockResolvedValue(undefined);
  findById.mockResolvedValue({ id: 7, email: 'asha@example.com', email_subscribed: 1, weekly_report_subscribed: 1 });
});

describe('POST /unsubscribe — one-click from the mailbox provider', () => {
  it('unsubscribes the token\'s user and answers 200', async () => {
    const res = mockRes();
    await emailPreferenceController.oneClickUnsubscribe(
      { query: { token: generateUnsubscribeToken(7) }, body: { 'List-Unsubscribe': 'One-Click' } } as never,
      res as never,
    );
    expect(setEmailSubscribed).toHaveBeenCalledWith('7', 0);
    expect(res.statusCode).toBe(200);
  });

  it('rejects a missing or forged token without touching anyone', async () => {
    for (const query of [{}, { token: 'forged.token' }]) {
      const res = mockRes();
      await emailPreferenceController.oneClickUnsubscribe({ query } as never, res as never);
      expect(res.statusCode).toBe(400);
    }
    expect(setEmailSubscribed).not.toHaveBeenCalled();
  });

  it('answers 500 when the write fails, so the provider can retry', async () => {
    setEmailSubscribed.mockRejectedValue(new Error('db down'));
    const res = mockRes();
    await emailPreferenceController.oneClickUnsubscribe({ query: { token: generateUnsubscribeToken(7) } } as never, res as never);
    expect(res.statusCode).toBe(500);
  });
});

describe('GET /unsubscribe — the footer link', () => {
  it('still unsubscribes and shows the confirmation page', async () => {
    const res = mockRes();
    await emailPreferenceController.unsubscribe({ query: { token: generateUnsubscribeToken(7) } } as never, res as never);
    expect(setEmailSubscribed).toHaveBeenCalledWith('7', 0);
    expect(res.statusCode).toBe(200);
    expect(String(res.body)).toContain('Unsubscribed Successfully');
  });
});

describe("the weekly report's own opt-out (?list=weekly)", () => {
  it('turns off only the weekly report, from the footer link or the one-click button', async () => {
    const token = generateUnsubscribeToken(7);
    const page = mockRes();
    await emailPreferenceController.unsubscribe({ query: { token, list: 'weekly' } } as never, page as never);
    expect(String(page.body)).toContain('Weekly Report Turned Off');

    await emailPreferenceController.oneClickUnsubscribe({ query: { token, list: 'weekly' } } as never, mockRes() as never);

    expect(setWeekly).toHaveBeenCalledTimes(2);
    expect(setWeekly).toHaveBeenCalledWith('7', 0);
    expect(setEmailSubscribed).not.toHaveBeenCalled();
  });
});

describe('the email-preferences page', () => {
  it('shows both lists with their current state', async () => {
    findById.mockResolvedValue({ id: 7, email: 'asha@example.com', email_subscribed: 0, weekly_report_subscribed: 1 });
    const res = mockRes();
    await emailPreferenceController.preferences({ query: { token: generateUnsubscribeToken(7) } } as never, res as never);
    expect(res.statusCode).toBe(200);
    const html = String(res.body);
    expect(html).toContain('Weekly performance report');
    expect(html).toContain('last week. On.');
    expect(html).toContain('Everything else we send. Off.');
  });

  it('flips one list and confirms it', async () => {
    const res = mockRes();
    await emailPreferenceController.updatePreferences(
      { query: { token: generateUnsubscribeToken(7) }, body: { list: 'marketing', subscribed: '1' } } as never,
      res as never,
    );
    expect(setEmailSubscribed).toHaveBeenCalledWith('7', 1);
    expect(String(res.body)).toContain('Tips, offers and product news turned on.');
  });

  it('rejects a forged token and an unknown list', async () => {
    const bad = mockRes();
    await emailPreferenceController.preferences({ query: { token: 'forged.token' } } as never, bad as never);
    expect(bad.statusCode).toBe(400);

    const odd = mockRes();
    await emailPreferenceController.updatePreferences(
      { query: { token: generateUnsubscribeToken(7) }, body: { list: 'everything', subscribed: '0' } } as never,
      odd as never,
    );
    expect(odd.statusCode).toBe(400);
    expect(setEmailSubscribed).not.toHaveBeenCalled();
    expect(setWeekly).not.toHaveBeenCalled();
  });
});

