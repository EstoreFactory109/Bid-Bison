/**
 * Tests for unsubscribe, both ways a user can reach it.
 *
 * Every marketing email advertises RFC 8058 one-click unsubscribe
 * (List-Unsubscribe-Post: List-Unsubscribe=One-Click). Gmail and Yahoo act on
 * that by POSTing to the List-Unsubscribe URL from their own Unsubscribe button,
 * so a missing POST handler means that button silently does nothing — which
 * bulk-sender rules treat as non-compliance. The footer link (GET) opened in a browser
 * changes nothing itself: it sends the person to the app's /unsubscribe page, which needs
 * them signed in as that account (POST /email-preferences/unsubscribe).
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

vi.mock('../../services/mail.service.js', () => ({ appBaseUrl: () => 'https://members.bidbison.com' }));

const { emailPreferenceController } = await import('../../controllers/email-preference.controller.js');

function mockRes() {
  const res = {
    statusCode: 0,
    body: '' as unknown,
    status(code: number) { this.statusCode = code; return this; },
    type() { return this; },
    send(payload: unknown) { this.body = payload; return this; },
    json(payload: unknown) { this.body = payload; return this; },
    redirect(code: number, url: string) { this.statusCode = code; this.body = url; return this; },
  };
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  setEmailSubscribed.mockResolvedValue(undefined);
  setWeekly.mockResolvedValue(undefined);
  findById.mockResolvedValue({ id: 7, email: 'asha@example.com', email_subscribed: 1, weekly_report_subscribed: 1 });
});

describe('POST /unsubscribe, one-click from the mailbox provider', () => {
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

describe('GET /unsubscribe, the footer link', () => {
  it('changes nothing and sends the browser to the app page, keeping the list', async () => {
    const token = generateUnsubscribeToken(7);
    for (const [query, suffix] of [[{ token }, ''], [{ token, list: 'weekly' }, '&list=weekly']] as const) {
      const res = mockRes();
      await emailPreferenceController.unsubscribe({ query } as never, res as never);
      expect(res.statusCode).toBe(302);
      expect(res.body).toBe(`https://members.bidbison.com/unsubscribe?token=${encodeURIComponent(token)}${suffix}`);
    }
    expect(setEmailSubscribed).not.toHaveBeenCalled();
    expect(setWeekly).not.toHaveBeenCalled();
  });
});

describe('POST /email-preferences/unsubscribe, signed in on the app page', () => {
  const confirm = async (req: Record<string, unknown>) => {
    const res = mockRes();
    await emailPreferenceController.confirmUnsubscribe(req as never, res as never);
    return res as { statusCode: number; body: any };
  };

  it('unsubscribes the signed-in account the link was sent to', async () => {
    const res = await confirm({ user: { id: '7' }, body: { token: generateUnsubscribeToken(7) } });
    expect(res.statusCode).toBe(200);
    expect(setEmailSubscribed).toHaveBeenCalledWith('7', 0);
    expect(res.body.data).toEqual({ email: 'asha@example.com', list: 'marketing', already: false });
  });

  it('turns off only the weekly report for ?list=weekly', async () => {
    await confirm({ user: { id: '7' }, body: { token: generateUnsubscribeToken(7), list: 'weekly' } });
    expect(setWeekly).toHaveBeenCalledWith('7', 0);
    expect(setEmailSubscribed).not.toHaveBeenCalled();
  });

  it('refuses another signed-in account, a staff session and a bad link, changing nothing', async () => {
    const token = generateUnsubscribeToken(7);
    expect((await confirm({ user: { id: '8' }, body: { token } })).body.code).toBe('OTHER_ACCOUNT');
    expect((await confirm({ user: { id: '7' }, impersonated: true, body: { token } })).body.code).toBe('STAFF_SESSION');
    expect((await confirm({ user: { id: '7' }, body: { token: 'forged.token' } })).body.code).toBe('INVALID_LINK');
    expect(setEmailSubscribed).not.toHaveBeenCalled();
  });

  it('says so when already unsubscribed, without writing again', async () => {
    findById.mockResolvedValue({ id: 7, email: 'asha@example.com', email_subscribed: 0, weekly_report_subscribed: 1 });
    const res = await confirm({ user: { id: '7' }, body: { token: generateUnsubscribeToken(7) } });
    expect(res.body.data.already).toBe(true);
    expect(setEmailSubscribed).not.toHaveBeenCalled();
  });
});

describe("the weekly report's one-click opt-out", () => {
  it('turns off only the weekly report', async () => {
    await emailPreferenceController.oneClickUnsubscribe({ query: { token: generateUnsubscribeToken(7), list: 'weekly' } } as never, mockRes() as never);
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

