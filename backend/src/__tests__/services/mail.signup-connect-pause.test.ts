/**
 * Tests for the pause switch on the two per-event team notifications —
 * "someone signed up" and "someone connected Amazon".
 *
 * WHY THE DEFAULT IS THE INTERESTING PART
 * The flag is read once at module load and defaults to SENDING. These alerts are
 * the normal behaviour, and one that silently stops because a flag was left unset
 * is far worse than one that has to be switched off on purpose — nobody notices a
 * missing email. Only an explicit off/false/0/no pauses them, so a typo in the
 * env ("NOTIFY_SIGNUP_CONNECT=disabled") keeps them sending rather than killing
 * them quietly.
 *
 * WHY THE SCOPE IS ASSERTED SEPARATELY
 * The pause must not become a general mail kill-switch. Cancellations, the
 * no-card alert and the daily ops digest are how the team keeps track of accounts
 * while the instant alerts are off — if the pause leaked into those, nobody would
 * notice until they wondered where the digest went. So a paused run also checks
 * that an unrelated notification still sends.
 *
 * Each case re-imports the module with its own env, because the flag is captured
 * at import time and vi.resetModules() is the only way to re-evaluate it.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendMail = vi.fn();

vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: (...a: unknown[]) => sendMail(...a) }) },
}));

/** Imports mail.service fresh with NOTIFY_SIGNUP_CONNECT set to `flag`. */
async function loadMail(flag: string | undefined) {
  vi.resetModules();
  process.env['NOTIFY_EMAILS'] = 'ops@bidbison.com,sales@bidbison.com';
  process.env['SUPPORT_EMAIL'] = 'no-reply@bidbison.com';
  process.env['APP_URL'] = 'https://members.bidbison.com/dashboard';
  if (flag === undefined) delete process.env['NOTIFY_SIGNUP_CONNECT'];
  else process.env['NOTIFY_SIGNUP_CONNECT'] = flag;
  return import('../../services/mail.service.js');
}

beforeEach(() => {
  vi.clearAllMocks();
  sendMail.mockResolvedValue({ messageId: 'msg-1', response: '250 OK' });
});

describe('sending by default', () => {
  it('sends the signup notification when the flag is unset', async () => {
    const mail = await loadMail(undefined);

    await mail.sendNewUserNotification('Jane Seller', 'jane@example.com', '+91 98765 43210');

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0]![0].to).toEqual(['ops@bidbison.com', 'sales@bidbison.com']);
    expect(String(sendMail.mock.calls[0]![0].subject)).toContain('jane@example.com');
  });

  it('sends the account-connected notification when the flag is unset', async () => {
    const mail = await loadMail(undefined);

    await mail.sendAccountConnectedNotification('Jane Seller', 'jane@example.com', 'SP-API', 'Amazon.com');

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(String(sendMail.mock.calls[0]![0].subject)).toContain('Amazon.com');
  });

  it.each(['', 'on', 'true', '1', 'yes', 'ON', ' True ', 'disabled', 'anything'])(
    'still sends for %j, only an explicit off pauses',
    async (flag) => {
      // A misspelled value must not silently kill the alert. Failing towards
      // sending is the safe direction: a stray email is noticed, a missing one
      // is not.
      const mail = await loadMail(flag);

      await mail.sendNewUserNotification('Jane Seller', 'jane@example.com');

      expect(sendMail).toHaveBeenCalledTimes(1);
    },
  );
});

describe('what the account-connected email says (Ankan Mandal, Dec 2026)', () => {
  it('names the brand and the Amazon account type, and the connection path apart', async () => {
    const mail = await loadMail(undefined);
    await mail.sendAccountConnectedNotification('Ankan Mandal', 'a@example.com', 'eStore Factory', 'Amazon.com',
      { brand: 'RS Industries <LLC>', sellerType: 'seller' });
    const html = String(sendMail.mock.calls[0]![0].html);
    expect(html).toContain('RS Industries &lt;LLC&gt;');
    expect(html).toMatch(/Account Type<\/div>\s*<div[^>]*>Seller</);
    expect(html).toMatch(/Connected Through<\/div>\s*<div[^>]*>eStore Factory</);
    expect(html).not.toMatch(/Account Type<\/div>\s*<div[^>]*>eStore Factory</);
  });

  it('says "Not known yet" instead of leaving the brand out', async () => {
    const mail = await loadMail(undefined);
    await mail.sendAccountConnectedNotification('Jane', 'j@example.com', 'Seller Central (SP-API)', 'Amazon.com');
    const html = String(sendMail.mock.calls[0]![0].html);
    expect(html).toMatch(/Brand<\/div>\s*<div[^>]*>Not known yet</);
  });
});

describe('pausing', () => {
  it.each(['off', 'false', '0', 'no', 'OFF', ' False '])(
    'pauses the signup notification for %j',
    async (flag) => {
      const mail = await loadMail(flag);

      await mail.sendNewUserNotification('Jane Seller', 'jane@example.com', '+91 98765 43210');

      expect(sendMail).not.toHaveBeenCalled();
    },
  );

  it('pauses the account-connected notification too', async () => {
    const mail = await loadMail('off');

    await mail.sendAccountConnectedNotification('Jane Seller', 'jane@example.com', 'SP-API', 'Amazon.com');

    expect(sendMail).not.toHaveBeenCalled();
  });

  it('resolves rather than throwing, so a caller\'s .catch() is not the thing stopping it', async () => {
    // Both callers fire-and-forget with .catch(). A pause that threw would still
    // work, but would log an error on every signup as if something had broken.
    const mail = await loadMail('off');

    await expect(
      mail.sendNewUserNotification('Jane', 'jane@example.com'),
    ).resolves.toBeUndefined();
  });

  it('leaves the other team notifications alone', async () => {
    // The pause is scoped to two emails, not to team mail in general — the digest
    // is what covers for them while they are off.
    const mail = await loadMail('off');

    await mail.sendCardNotConnectedNotification({
      userId: 7,
      name: 'Jane Seller',
      email: 'jane@example.com',
      phone: '+91 98765 43210',
      hoursSinceSignup: 48,
    } as never);

    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});

describe('the NOTIFY_EMAILS guard still applies', () => {
  it('sends nothing when the recipient list is empty, even when enabled', async () => {
    vi.resetModules();
    process.env['NOTIFY_EMAILS'] = '';
    delete process.env['NOTIFY_SIGNUP_CONNECT'];
    const mail = await import('../../services/mail.service.js');

    await mail.sendNewUserNotification('Jane Seller', 'jane@example.com');

    expect(sendMail).not.toHaveBeenCalled();
  });
});
