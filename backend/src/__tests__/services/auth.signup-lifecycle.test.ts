/**
 * Pins what completeSignup queues, with the new lifecycle flow 1 on and off.
 *
 * Flow 1's six emails replace the older Email1-4 sequence. The switch is
 * LIFECYCLE_FLOWS: while it does not include 1, signup must queue exactly what
 * it always has; once it does, none of Email1-4 is queued (nobody may receive
 * both sequences) and everything else signup queues stays as it was.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const findByEmail = vi.fn();
const findById = vi.fn();
const queueAdd = vi.fn();
const emit = vi.fn();
const resolved = vi.fn();

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: {
    findByEmail: (...a: unknown[]) => findByEmail(...a),
    findById: (...a: unknown[]) => findById(...a),
    verifyUserEmail: (...a: unknown[]) => resolved(...a),
    clearVerificationCode: (...a: unknown[]) => resolved(...a),
    upsertPendingSignup: async () => ({ id: 7 }),
  },
}));
vi.mock('../../services/db-provisioner.service.js', () => ({
  dbProvisionerService: { provisionUserDb: (...a: unknown[]) => resolved(...a) },
}));
const sendOtpEmail = vi.fn();
vi.mock('../../services/mail.service.js', () => ({
  AUTH_EMAILS_HANDLED_BY_ESF: false,
  logAuthEmailSkipped: () => undefined,
  sendOtpEmail: (...a: unknown[]) => sendOtpEmail(...a),
  sendWelcomeEmail: (...a: unknown[]) => resolved(...a),
  sendNewUserNotification: (...a: unknown[]) => resolved(...a),
}));
vi.mock('../../queues/email-sequence.queue.js', () => ({
  DAY_MS: 24 * 60 * 60 * 1000,
  emailSequenceQueue: { add: (...a: unknown[]) => queueAdd(...a) },
}));
vi.mock('../../services/lifecycle-event.service.js', () => ({
  lifecycleEventService: { emit: (...a: unknown[]) => emit(...a) },
}));
vi.mock('../../services/subscription.service.js', () => ({
  subscriptionService: { startTrialIfNoCardMode: async () => false },
}));

const { authService } = await import('../../services/auth.service.js');

const now = () => Math.floor(Date.now() / 1000);

function pendingUser() {
  return {
    id: 7, email: 'asha@example.com', name: 'Asha Rao', email_verify: 0, verification_code: 123456,
    updated_at: now(), db_name: 'esf_db_x_asha', country_code: 'IN', contact_no: '+91 1',
  };
}

const queuedTypes = () => queueAdd.mock.calls.map((c) => c[0] as string);

beforeEach(() => {
  findByEmail.mockResolvedValue(pendingUser());
  findById.mockResolvedValue({ ...pendingUser(), email_verify: 1 });
  queueAdd.mockResolvedValue({ id: 'job' });
  emit.mockResolvedValue(undefined);
  resolved.mockResolvedValue(undefined);
});

describe('completeSignup lifecycle emails', () => {
  it('flow 1 off: queues Email1-4 and the team no-card alert, exactly as before', async () => {
    vi.stubEnv('LIFECYCLE_FLOWS', '');
    await authService.completeSignup({ email: 'asha@example.com', otp: '123456' });

    expect(queuedTypes()).toEqual([
      'email1-connect-nudge',
      'email2-trust-objection',
      'email3-live-call-offer',
      'email4-final-nudge',
      'card-not-connected',
    ]);
  });

  it('flow 1 on: queues none of Email1-4, keeps the team alert, and enters the user into flow 1', async () => {
    vi.stubEnv('LIFECYCLE_FLOWS', '1');
    await authService.completeSignup({ email: 'asha@example.com', otp: '123456' });

    expect(queuedTypes()).toEqual(['card-not-connected']);
    expect(emit).toHaveBeenCalledWith(7, 'signed_up');
  });
});

describe('signup on Bid Bison directly', () => {
  it('a direct sign-up gets its code email and queues the otp-reminder', async () => {
    findByEmail.mockResolvedValue(null);
    sendOtpEmail.mockClear();
    queueAdd.mockClear();
    const result = await authService.signup({
      name: 'Asha Rao', first_name: 'Asha', last_name: 'Rao', email: 'asha@example.com', password: 'Secret123!',
      contact_no: '+91 1', country_code: 'IN',
    } as Parameters<typeof authService.signup>[0]);
    expect(result).toEqual({ message: 'OTP sent successfully' });
    expect(sendOtpEmail).toHaveBeenCalledTimes(1);
    expect(sendOtpEmail.mock.calls[0]![0]).toBe('asha@example.com');
    expect(queuedTypes()).toContain('otp-reminder');
  });
});
