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
const findById = vi.fn();

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: {
    setEmailSubscribed: (...a: unknown[]) => setEmailSubscribed(...a),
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
  findById.mockResolvedValue({ id: 7, email: 'asha@example.com', email_subscribed: 1 });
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
