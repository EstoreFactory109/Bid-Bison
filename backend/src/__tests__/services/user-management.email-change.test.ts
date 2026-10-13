/**
 * Tests for the admin "change email" edit (POST /user/:id with `email`).
 *
 * THE RULE THESE PIN. Login finds the account by email, so a new address must be
 * well-formed and must not belong to any other live account. A case-only change of the
 * user's own address is allowed. Stripe's copy is updated best-effort: a Stripe failure
 * never undoes or fails the change.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const repo = {
  findById:              vi.fn(),
  findByEmailNotDeleted: vi.fn(),
  update:                vi.fn(),
};
const stripe = { updateCustomerEmail: vi.fn() };

vi.mock('../../repositories/user-management.repository.js', () => ({ userManagementRepository: repo }));
vi.mock('../../lib/stripe.client.js', () => ({ stripeClient: stripe }));
vi.mock('../../repositories/user.repository.js', () => ({ userRepository: {} }));
vi.mock('../../services/db-provisioner.service.js', () => ({ dbProvisionerService: {} }));
vi.mock('../../services/scheduler.service.js', () => ({ schedulerService: {} }));
vi.mock('../../services/mail.service.js', () => ({ sendOtpEmail: vi.fn() }));
vi.mock('../../services/agency-access.service.js', () => ({ agencyAccessService: {} }));
vi.mock('../../repositories/app-settings.repository.js', () => ({ appSettingsRepository: {} }));
vi.mock('../../utils/autopilot-access.util.js', () => ({ isUserAllowedNow: vi.fn() }));

const { userManagementService } = await import('../../services/user-management.service.js');

const USER = { id: 7, email: 'old@shop.com', stripe_id: 'cus_1', password: 'x', db_name: 'd', verification_code: null };

describe('userManagementService.updateUser — email change', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repo.findById.mockResolvedValue(USER);
    repo.findByEmailNotDeleted.mockResolvedValue(undefined);
    repo.update.mockResolvedValue(undefined);
    stripe.updateCustomerEmail.mockResolvedValue(undefined);
  });

  it('saves a new, unused address and updates the Stripe customer', async () => {
    await userManagementService.updateUser('7', { email: '  new@shop.com ' });
    expect(repo.update).toHaveBeenCalledWith('7', expect.objectContaining({ email: 'new@shop.com' }));
    expect(stripe.updateCustomerEmail).toHaveBeenCalledWith('cus_1', 'new@shop.com');
  });

  it('refuses an address another live account already uses', async () => {
    repo.findByEmailNotDeleted.mockResolvedValue({ id: 99, email: 'taken@shop.com' });
    await expect(userManagementService.updateUser('7', { email: 'taken@shop.com' }))
      .rejects.toThrow('Email already in use by another account.');
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('allows a case-only change of the user\'s own address', async () => {
    repo.findByEmailNotDeleted.mockResolvedValue(USER); // same row, case-insensitive match
    await userManagementService.updateUser('7', { email: 'Old@Shop.com' });
    expect(repo.update).toHaveBeenCalledWith('7', expect.objectContaining({ email: 'Old@Shop.com' }));
  });

  it('rejects a malformed address', async () => {
    await expect(userManagementService.updateUser('7', { email: 'not-an-email' }))
      .rejects.toThrow('Invalid email address.');
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('leaves the email alone when it is unchanged or not sent', async () => {
    await userManagementService.updateUser('7', { email: 'old@shop.com' });
    await userManagementService.updateUser('7', { name: 'Renamed' });
    for (const call of repo.update.mock.calls) expect(call[1].email).toBeUndefined();
    expect(stripe.updateCustomerEmail).not.toHaveBeenCalled();
  });

  it('still saves when Stripe fails', async () => {
    stripe.updateCustomerEmail.mockRejectedValue(new Error('stripe down'));
    await expect(userManagementService.updateUser('7', { email: 'new@shop.com' })).resolves.toBeDefined();
    expect(repo.update).toHaveBeenCalled();
  });
});
