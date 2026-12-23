/**
 * mail.service → Email Logs: every user email is recorded under its name, team
 * notifications are not, and logging never changes whether a send succeeds.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendMail = vi.fn();
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: (...a: unknown[]) => sendMail(...a) }) },
}));

const record = vi.fn();
vi.mock('../../services/email-log.service.js', async (orig) => ({
  ...(await orig<typeof import('../../services/email-log.service.js')>()),
  emailLogService: { record: (...a: unknown[]) => record(...a) },
}));

process.env['NOTIFY_EMAILS'] = 'ops@bidbison.com';
process.env['SUPPORT_EMAIL'] = 'no-reply@bidbison.com'; // no longer used for From: ESF_FROM_EMAIL is

const { sendOtpEmail, sendLifecycleEmail, sendCardNotConnectedNotification } =
  await import('../../services/mail.service.js');

beforeEach(() => {
  vi.unstubAllEnvs();
  sendMail.mockResolvedValue({ messageId: '<m1@bidbison.com>', response: '250 Ok ses-1' });
  record.mockResolvedValue(undefined);
});

describe('email logging', () => {
  it('records a user email under its name', async () => {
    await sendOtpEmail('jane@example.com', '123456');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      emailName: 'OTP verification', to: 'jane@example.com', subject: 'Your eStore Factory verification code', ok: true,
    }));
    // The whole email is kept, code included, so View shows exactly what the user got.
    const call = record.mock.calls[0]![0];
    expect(call.text).toContain('123456');
    expect(String(call.from)).toBe('"eStore Factory" <no-reply@estorefactory.com>');
  });

  it('keeps the body of an ordinary user email, for the View button', async () => {
    await sendLifecycleEmail({ to: 'jane@example.com', subject: 'Audit', html: '<p>hello</p>', fromName: 'eStore Factory', emailKey: 'flow2_email01' });
    expect(String(record.mock.calls[0]![0].html)).toContain('hello');
  });

  it('names lifecycle emails from their key', async () => {
    await sendLifecycleEmail({ to: 'jane@example.com', subject: 'Audit', html: '<p>x</p>', fromName: 'eStore Factory', emailKey: 'flow2_email01' });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ emailName: 'Flow 2 · Email 01', ok: true }));
  });

  it('records a failed send and still throws', async () => {
    sendMail.mockRejectedValue(new Error('SMTP down'));
    await expect(sendOtpEmail('jane@example.com', '123456')).rejects.toThrow('SMTP down');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ emailName: 'OTP verification', ok: false }));
  });

  it('does not log team notifications', async () => {
    await sendCardNotConnectedNotification({
      userId: 7, name: 'Jane', email: 'jane@example.com', phone: '+91 9876543210', accountType: 'Seller',
      joinedAt: 1_788_000_000, daysSinceSignup: 2, stripeStatus: 'trialing', amazonConnected: true, cardOnFile: false,
    } as never);
    expect(sendMail).toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });
});
