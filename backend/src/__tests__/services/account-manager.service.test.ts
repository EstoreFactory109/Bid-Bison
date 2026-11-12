/**
 * Account manager invitations and access: who can be invited, when a link works, and
 * that a manager can only open (and keep) the accounts the admin assigned.
 */
import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/account-manager.repository.js', () => ({
  accountManagerRepository: {
    findLiveUserByEmail: vi.fn(),
    createPendingManager: vi.fn(),
    updateManagerName: vi.fn(),
    createInvite: vi.fn(),
    findInviteByHash: vi.fn(),
    findManagerById: vi.fn(),
    claimInvite: vi.fn(),
    activateManager: vi.fn(),
    hasAssignment: vi.fn(),
    filterAssignableIds: vi.fn(),
    replaceAssignments: vi.fn(),
  },
}));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(async () => ({ id: 1, name: 'Admin' })) },
}));
vi.mock('../../services/mail.service.js', () => ({
  appBaseUrl: () => 'https://members.example.com',
  sendAccountManagerInviteEmail: vi.fn(),
}));
vi.mock('../../utils/hash.js', () => ({ hashPassword: vi.fn(async (p: string) => `hashed:${p}`) }));

const { accountManagerRepository: repo } = await import('../../repositories/account-manager.repository.js');
const { sendAccountManagerInviteEmail } = await import('../../services/mail.service.js');
const { accountManagerService, AccountManagerError } = await import('../../services/account-manager.service.js');

const now = () => Math.floor(Date.now() / 1000);
const manager = { id: 9, name: 'Asha', email: 'asha@example.com', user_type: 5, status: 1, email_verify: 1 };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('invite', () => {
  it('creates a pending manager and emails a link whose token is stored only as a hash', async () => {
    vi.mocked(repo.findLiveUserByEmail).mockResolvedValue(undefined as never);
    vi.mocked(repo.createPendingManager).mockResolvedValue(9);
    await accountManagerService.invite({ name: ' Asha ', email: ' Asha@Example.com ' }, 1);

    expect(repo.createPendingManager).toHaveBeenCalledWith(expect.objectContaining({ name: 'Asha', email: 'asha@example.com' }));
    const link = vi.mocked(sendAccountManagerInviteEmail).mock.calls[0]![0].link;
    expect(link.startsWith('https://members.example.com/accept-invite?token=')).toBe(true);
    const token = decodeURIComponent(link.split('token=')[1]!);
    const stored = vi.mocked(repo.createInvite).mock.calls[0]![0];
    expect(stored.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(stored.tokenHash).not.toContain(token);
  });

  it('refuses an email that belongs to a customer account', async () => {
    vi.mocked(repo.findLiveUserByEmail).mockResolvedValue({ id: 3, user_type: 3 } as never);
    await expect(accountManagerService.invite({ name: 'X', email: 'seller@example.com' }, 1))
      .rejects.toMatchObject({ status: 409 });
    expect(sendAccountManagerInviteEmail).not.toHaveBeenCalled();
  });

  it('re-sends to a manager who has not accepted yet, without creating a second one', async () => {
    vi.mocked(repo.findLiveUserByEmail).mockResolvedValue({ ...manager, email_verify: 0 } as never);
    await accountManagerService.invite({ name: 'Asha', email: 'asha@example.com' }, 1);
    expect(repo.createPendingManager).not.toHaveBeenCalled();
    expect(sendAccountManagerInviteEmail).toHaveBeenCalledOnce();
  });
});

describe('accepting an invite', () => {
  const invite = (over: Record<string, unknown> = {}) =>
    ({ id: 4, user_id: 9, expires_at: now() + 3600, accepted_at: null, ...over }) as never;

  it('sets the password once', async () => {
    vi.mocked(repo.findInviteByHash).mockResolvedValue(invite());
    vi.mocked(repo.findManagerById).mockResolvedValue({ ...manager, email_verify: 0 } as never);
    vi.mocked(repo.claimInvite).mockResolvedValue(true);
    await expect(accountManagerService.acceptInvite('t'.repeat(43), 'longenough')).resolves.toEqual({ email: manager.email });
    expect(repo.activateManager).toHaveBeenCalledWith(9, 'hashed:longenough');
  });

  it('refuses a short password before touching the invite', async () => {
    await expect(accountManagerService.acceptInvite('t'.repeat(43), 'short')).rejects.toMatchObject({ status: 400 });
    expect(repo.claimInvite).not.toHaveBeenCalled();
  });

  it.each([
    ['used', { accepted_at: now() - 10 }, 'INVITE_USED'],
    ['expired', { expires_at: now() - 10 }, 'INVITE_EXPIRED'],
  ])('refuses an %s link', async (_label, over, code) => {
    vi.mocked(repo.findInviteByHash).mockResolvedValue(invite(over));
    await expect(accountManagerService.acceptInvite('t'.repeat(43), 'longenough')).rejects.toMatchObject({ code });
    expect(repo.activateManager).not.toHaveBeenCalled();
  });

  it('refuses an unknown token', async () => {
    vi.mocked(repo.findInviteByHash).mockResolvedValue(undefined as never);
    await expect(accountManagerService.verifyInvite('nope')).rejects.toBeInstanceOf(AccountManagerError);
  });

  it('loses cleanly when the same link is submitted twice at once', async () => {
    vi.mocked(repo.findInviteByHash).mockResolvedValue(invite());
    vi.mocked(repo.findManagerById).mockResolvedValue({ ...manager, email_verify: 0 } as never);
    vi.mocked(repo.claimInvite).mockResolvedValue(false);
    await expect(accountManagerService.acceptInvite('t'.repeat(43), 'longenough')).rejects.toMatchObject({ code: 'INVITE_USED' });
    expect(repo.activateManager).not.toHaveBeenCalled();
  });
});

describe('accounts', () => {
  it('will not open an account that is not assigned', async () => {
    vi.mocked(repo.hasAssignment).mockResolvedValue(false);
    await expect(accountManagerService.enterAccount(9, 593)).rejects.toMatchObject({ status: 403 });
  });

  it('only assigns seller / organization accounts', async () => {
    vi.mocked(repo.findManagerById).mockResolvedValue(manager as never);
    vi.mocked(repo.filterAssignableIds).mockResolvedValue([593]);
    await expect(accountManagerService.setAccounts(9, [593, 2], 1)).rejects.toMatchObject({ status: 400 });
    expect(repo.replaceAssignments).not.toHaveBeenCalled();
  });

  it('access ends when the account is unassigned (the change clears the cache)', async () => {
    vi.mocked(repo.findManagerById).mockResolvedValue(manager as never);
    vi.mocked(repo.hasAssignment).mockResolvedValue(true);
    expect(await accountManagerService.canAccess(9, 777)).toBe(true);

    vi.mocked(repo.filterAssignableIds).mockResolvedValue([]);
    vi.mocked(repo.replaceAssignments).mockResolvedValue([777]);
    await accountManagerService.setAccounts(9, [], 1);
    vi.mocked(repo.hasAssignment).mockResolvedValue(false);
    expect(await accountManagerService.canAccess(9, 777)).toBe(false);
  });

  it('a disabled manager has no access', async () => {
    vi.mocked(repo.findManagerById).mockResolvedValue({ ...manager, status: 0 } as never);
    vi.mocked(repo.hasAssignment).mockResolvedValue(true);
    expect(await accountManagerService.canAccess(10, 593)).toBe(false);
  });
});
