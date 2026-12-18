/**
 * A seller whose account is linked to eStore Factory (sf_user_id set) signs in there, not on Bid Bison's form:
 * login answers EsfSignInRequired (after the password check, so it never reveals a linked email) and forgot password
 * sends no Bid Bison code. A linked agency too. Staff, agency clients and unlinked accounts keep the form, and their
 * password reset code is still sent (from eStore Factory). The sign-up code is not: sign-up is on eStore Factory.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const findByEmail = vi.fn();
const isAgencyManaged = vi.fn();
const setVerificationCode = vi.fn();
const sendOtpEmail = vi.fn();

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: {
    findByEmail: (...a: unknown[]) => findByEmail(...a),
    isAgencyManaged: (...a: unknown[]) => isAgencyManaged(...a),
    setVerificationCode: (...a: unknown[]) => setVerificationCode(...a),
    stampLastActive: async () => undefined,
  },
}));
const logAuthEmailSkipped = vi.fn();
vi.mock('../../services/mail.service.js', () => ({
  AUTH_EMAILS_HANDLED_BY_ESF: true,
  logAuthEmailSkipped: (...a: unknown[]) => logAuthEmailSkipped(...a),
  sendOtpEmail: (...a: unknown[]) => sendOtpEmail(...a),
  sendWelcomeEmail: async () => undefined,
  sendNewUserNotification: async () => undefined,
}));
vi.mock('../../utils/hash.js', () => ({
  hashPassword: async (p: string) => `h:${p}`,
  comparePassword: async (plain: string, hashed: string) => hashed === `h:${plain}`,
}));
vi.mock('../../services/agency-access.service.js', () => ({
  agencyAccessService: { resolveAccessStateForUser: async () => 'active' },
}));

const { authService, EsfSignInRequired } = await import('../../services/auth.service.js');

const seller = (extra: Record<string, unknown> = {}) => ({
  id: 9, email: 'sam@example.com', name: 'Sam Lee', user_type: 3, parent: 0, email_verify: 1, status: 0,
  password: 'h:Secret123!', sf_user_id: 'sf-9', ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  isAgencyManaged.mockResolvedValue(false);
  setVerificationCode.mockResolvedValue(undefined);
  sendOtpEmail.mockResolvedValue(undefined);
});

describe('login for accounts linked to eStore Factory', () => {
  it('a linked seller with the right password is sent to eStore Factory', async () => {
    findByEmail.mockResolvedValue(seller());
    await expect(authService.login({ email: 'sam@example.com', password: 'Secret123!' })).rejects.toBeInstanceOf(EsfSignInRequired);
  });

  it('a linked agency is sent to eStore Factory too', async () => {
    findByEmail.mockResolvedValue(seller({ user_type: 2 }));
    await expect(authService.login({ email: 'sam@example.com', password: 'Secret123!' })).rejects.toBeInstanceOf(EsfSignInRequired);
  });

  it('a wrong password gets the usual answer, even for a linked seller', async () => {
    findByEmail.mockResolvedValue(seller());
    await expect(authService.login({ email: 'sam@example.com', password: 'nope' })).rejects.toThrow('Invalid credentials');
  });

  it.each([
    ['an unlinked seller', { sf_user_id: null }],
    ['an organization without a link', { user_type: 4, sf_user_id: '' }],
    ['the super admin', { user_type: 1 }],
    ['an agency without a link', { user_type: 2, sf_user_id: null }],
    ['a seller under an agency (parent)', { parent: 5 }],
  ])('%s signs in on the form', async (_name, extra) => {
    findByEmail.mockResolvedValue(seller(extra));
    const result = await authService.login({ email: 'sam@example.com', password: 'Secret123!' });
    expect(result.auth_token).toBeTruthy();
  });

  it('an agency client (mapping row) signs in on the form', async () => {
    findByEmail.mockResolvedValue(seller());
    isAgencyManaged.mockResolvedValue(true);
    const result = await authService.login({ email: 'sam@example.com', password: 'Secret123!' });
    expect(result.auth_token).toBeTruthy();
  });
});

describe('forgot password for accounts linked to eStore Factory', () => {
  it('sends no Bid Bison code to a linked seller, with the same answer as everyone', async () => {
    findByEmail.mockResolvedValue(seller());
    const result = await authService.forgotPassword({ email: 'sam@example.com' });
    expect(result.message).toMatch(/If this email is registered/);
    expect(sendOtpEmail).not.toHaveBeenCalled();
    expect(setVerificationCode).not.toHaveBeenCalled();
  });

  it.each([
    ['an unlinked seller', { sf_user_id: null }],
    ['the super admin (staff)', { user_type: 1 }],
    ['a seller under an agency (parent)', { parent: 5 }],
  ])('%s resets on Bid Bison\'s own page, so the code is still sent', async (_name, extra) => {
    findByEmail.mockResolvedValue(seller(extra));
    const result = await authService.forgotPassword({ email: 'sam@example.com' });
    expect(result.message).toMatch(/If this email is registered/);
    expect(setVerificationCode).toHaveBeenCalledTimes(1);
    expect(sendOtpEmail).toHaveBeenCalledTimes(1);
    expect(sendOtpEmail.mock.calls[0]![0]).toBe('sam@example.com');
  });

  it('an agency client (mapping row) still gets the code', async () => {
    findByEmail.mockResolvedValue(seller());
    isAgencyManaged.mockResolvedValue(true);
    await authService.forgotPassword({ email: 'sam@example.com' });
    expect(sendOtpEmail).toHaveBeenCalledTimes(1);
  });

  it('a resend-code request answers as before but sends no email', async () => {
    findByEmail.mockResolvedValue(seller({ sf_user_id: null }));
    const result = await authService.sendOtp({ email: 'sam@example.com' });
    expect(result.message).toMatch(/If this email is registered/);
    expect(sendOtpEmail).not.toHaveBeenCalled();
    expect(logAuthEmailSkipped).toHaveBeenCalledWith('OTP email (resend)', 'sam@example.com');
  });
});
