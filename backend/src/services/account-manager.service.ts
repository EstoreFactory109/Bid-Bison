import { createHash, randomBytes } from 'node:crypto';
import { accountManagerRepository } from '../repositories/account-manager.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { isAccountManager } from '../constants/user-types.js';
import { hashPassword } from '../utils/hash.js';
import { appBaseUrl, sendAccountManagerInviteEmail } from './mail.service.js';
import { logger } from '../utils/logger.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { nowSec as now } from '../utils/time.util.js';

/**
 * Account managers: Bid Bison staff the super admin invites by email and gives a set of
 * seller accounts. They open those accounts through the same impersonation token an admin
 * gets from "Login as user", marked `imp_role: 'account_manager'`, so the API can block
 * account settings for them and cut access the moment an assignment is removed.
 */

export const INVITE_TTL_DAYS = 7;
export const MIN_PASSWORD_LENGTH = 8;

/** A failure the caller should see as-is, with the HTTP status to send. */
export class AccountManagerError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
const normaliseEmail = (email: string): string => email.trim().toLowerCase();

// ── Access check cache ──────────────────────────────────────────────────────
// authMiddleware runs this on every request made with a manager's "inside the account"
// token, and dataGuard is mounted on many routers, so one request can ask several times.
// A short cache keeps that to about one query a minute per manager and account; changes
// made through this service clear it at once (on this process; other processes catch up
// within ACCESS_TTL_MS).
const ACCESS_TTL_MS = 60_000;
const accessCache = new Map<string, { ok: boolean; at: number }>();

function clearAccessCache(managerId: number): void {
  const prefix = `${managerId}:`;
  for (const key of accessCache.keys()) if (key.startsWith(prefix)) accessCache.delete(key);
}

function managerState(user: { email_verify: number | null; status: number | null; created_at?: number | null },
                      invite?: { expires_at: number }): 'active' | 'disabled' | 'invited' | 'invite_expired' {
  if (Number(user.email_verify) === 1) return Number(user.status) === 1 ? 'active' : 'disabled';
  return invite && invite.expires_at > now() ? 'invited' : 'invite_expired';
}

async function sendInvite(managerId: number, email: string, name: string, adminId: number): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  await accountManagerRepository.createInvite({
    userId:    managerId,
    tokenHash: hashToken(token),
    expiresAt: now() + INVITE_TTL_DAYS * 86_400,
    createdBy: adminId,
  });
  const admin = await userRepository.findById(adminId).catch(() => undefined);
  await sendAccountManagerInviteEmail({
    to:            email,
    name,
    inviterName:   admin?.name ? `${admin.name} from eStore Factory` : 'The eStore Factory team',
    link:          `${appBaseUrl()}/accept-invite?token=${encodeURIComponent(token)}`,
    expiresInDays: INVITE_TTL_DAYS,
  });
}

export const accountManagerService = {
  // ── Admin ──────────────────────────────────────────────────────────────────

  async list(opts: { search?: string; page: number; perPage: number }) {
    const { rows, total } = await accountManagerRepository.listManagers(opts);
    const invites = await accountManagerRepository.latestInviteByManager(rows.map((r) => r.id));
    return {
      records: rows.map((r) => {
        const invite = invites.get(r.id);
        return {
          ...r,
          state:           managerState(r, invite),
          last_invited_at: invite?.created_at ?? null,
        };
      }),
      pagination: { totalCount: total, page: opts.page, perPage: opts.perPage },
    };
  },

  /**
   * Creates the manager (or, for one who has not accepted yet, refreshes the name) and
   * emails a new invite link. Refuses an email that already belongs to anyone else.
   */
  async invite(input: { name: string; email: string }, adminId: number) {
    const email = normaliseEmail(input.email);
    const name = input.name.trim();
    const existing = await accountManagerRepository.findLiveUserByEmail(email);

    let managerId: number;
    if (existing) {
      if (!isAccountManager(existing.user_type)) {
        throw new AccountManagerError('This email already belongs to another Bid Bison account.', 409);
      }
      if (Number(existing.email_verify) === 1) {
        throw new AccountManagerError('This account manager has already accepted their invitation.', 409);
      }
      managerId = existing.id;
      if (name && name !== existing.name) await accountManagerRepository.updateManagerName(managerId, name);
    } else {
      // A password nobody knows; the real one is set when the invite is accepted.
      const placeholder = await hashPassword(randomBytes(32).toString('hex'));
      managerId = await accountManagerRepository.createPendingManager({ name, email, passwordHash: placeholder });
    }

    await sendInvite(managerId, email, name, adminId);
    logger.info(`account-manager: invite sent managerId=${managerId} by adminId=${adminId}`);
    return { id: managerId };
  },

  async resendInvite(managerId: number, adminId: number) {
    const manager = await accountManagerRepository.findManagerById(managerId);
    if (!manager) throw new AccountManagerError('Account manager not found.', 404);
    if (Number(manager.email_verify) === 1) {
      throw new AccountManagerError('This account manager has already accepted their invitation.', 409);
    }
    await sendInvite(managerId, manager.email, manager.name, adminId);
    return { id: managerId };
  },

  async setStatus(managerId: number, active: boolean) {
    const manager = await accountManagerRepository.findManagerById(managerId);
    if (!manager) throw new AccountManagerError('Account manager not found.', 404);
    if (Number(manager.email_verify) !== 1) {
      throw new AccountManagerError('This account manager has not accepted the invitation yet.', 409);
    }
    await accountManagerRepository.setManagerStatus(managerId, active);
    clearAccessCache(managerId);
    return { id: managerId, active };
  },

  async remove(managerId: number, adminId: number) {
    const manager = await accountManagerRepository.findManagerById(managerId);
    if (!manager) throw new AccountManagerError('Account manager not found.', 404);
    await accountManagerRepository.softDeleteManager(managerId, adminId);
    clearAccessCache(managerId);
    return { id: managerId };
  },

  async getAccounts(managerId: number) {
    const manager = await accountManagerRepository.findManagerById(managerId);
    if (!manager) throw new AccountManagerError('Account manager not found.', 404);
    const ids = await accountManagerRepository.assignedSellerIds(managerId);
    const accounts = await accountManagerRepository.listAssignable({ ids, limit: 5000 });
    return { manager: { id: manager.id, name: manager.name, email: manager.email }, accounts };
  },

  async setAccounts(managerId: number, sellerIds: number[], adminId: number) {
    const manager = await accountManagerRepository.findManagerById(managerId);
    if (!manager) throw new AccountManagerError('Account manager not found.', 404);
    const unique = [...new Set(sellerIds.filter((id) => Number.isInteger(id) && id > 0))];
    const valid = await accountManagerRepository.filterAssignableIds(unique);
    if (valid.length !== unique.length) {
      throw new AccountManagerError('Only seller and organization accounts can be assigned.', 400);
    }
    const removed = await accountManagerRepository.replaceAssignments(managerId, valid, adminId);
    clearAccessCache(managerId);
    logger.info(`account-manager: accounts set managerId=${managerId} count=${valid.length} removed=${removed.length} by adminId=${adminId}`);
    return { id: managerId, account_count: valid.length };
  },

  async searchAssignable(search: string | undefined) {
    return accountManagerRepository.listAssignable({ search, limit: 50 });
  },

  // ── Invite acceptance (public) ────────────────────────────────────────────

  async verifyInvite(token: string) {
    const invite = token ? await accountManagerRepository.findInviteByHash(hashToken(token)) : undefined;
    if (!invite) throw new AccountManagerError('This invitation link is not valid.', 404, 'INVITE_INVALID');
    if (invite.accepted_at) {
      throw new AccountManagerError('This invitation has already been used. Please sign in.', 410, 'INVITE_USED');
    }
    if (invite.expires_at <= now()) {
      throw new AccountManagerError('This invitation has expired. Ask your Bid Bison admin to send a new one.', 410, 'INVITE_EXPIRED');
    }
    const manager = await accountManagerRepository.findManagerById(invite.user_id);
    if (!manager) throw new AccountManagerError('This invitation is no longer valid.', 410, 'INVITE_INVALID');
    return { invite, manager };
  },

  async acceptInvite(token: string, password: string) {
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new AccountManagerError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`, 400);
    }
    const { invite, manager } = await this.verifyInvite(token);
    const passwordHash = await hashPassword(password);
    // Claim first: of two submits of the same link only one gets past here.
    if (!(await accountManagerRepository.claimInvite(invite.id))) {
      throw new AccountManagerError('This invitation has already been used. Please sign in.', 410, 'INVITE_USED');
    }
    await accountManagerRepository.activateManager(manager.id, passwordHash);
    clearAccessCache(manager.id);
    logger.info(`account-manager: invite accepted managerId=${manager.id}`);
    return { email: manager.email };
  },

  // ── The manager's own portal ──────────────────────────────────────────────

  async listMyAccounts(managerId: number, opts: { search?: string; page: number; perPage: number }) {
    const { rows, total } = await accountManagerRepository.listAssignedAccounts(managerId, opts);
    const records = rows.map((r) => ({
      ...r,
      sales_30d_currency: getMarketplaceById(r.sales_30d_marketplace_id ?? '')?.currency_code ?? null,
    }));
    return { records, pagination: { totalCount: total, page: opts.page, perPage: opts.perPage } };
  },

  /** Token for one assigned account: the admin "Login as user" response, marked as a manager's. */
  async enterAccount(managerId: number, sellerId: number) {
    if (!(await accountManagerRepository.hasAssignment(managerId, sellerId))) {
      throw new AccountManagerError('This account is not assigned to you.', 403);
    }
    const [assignable] = await accountManagerRepository.filterAssignableIds([sellerId]);
    if (!assignable) throw new AccountManagerError('This account is no longer available.', 404);
    logger.info(`account-manager: managerId=${managerId} entered sellerId=${sellerId}`);
    // Loaded here, not at the top: authMiddleware imports this service, and the user
    // management service pulls in most of the app.
    const { userManagementService } = await import('./user-management.service.js');
    return userManagementService.switchUser(String(sellerId), managerId, { impRole: 'account_manager' });
  },

  /**
   * Whether a manager's token for `sellerId` is still good: the manager is active and the
   * account is still assigned. Errors count as "no": this guards customer data.
   */
  async canAccess(managerId: number, sellerId: number): Promise<boolean> {
    const key = `${managerId}:${sellerId}`;
    const hit = accessCache.get(key);
    if (hit && Date.now() - hit.at < ACCESS_TTL_MS) return hit.ok;

    let ok = false;
    try {
      const manager = await accountManagerRepository.findManagerById(managerId);
      ok = !!manager
        && Number(manager.status) === 1
        && Number(manager.email_verify) === 1
        && await accountManagerRepository.hasAssignment(managerId, sellerId);
    } catch (err) {
      logger.warn(`account-manager: access check failed managerId=${managerId} sellerId=${sellerId}: ${(err as Error).message}`);
      return false; // not cached, so the next request asks again
    }
    accessCache.set(key, { ok, at: Date.now() });
    return ok;
  },

  /** Whether `userId` is an active account manager (their own portal session). */
  async isActiveManager(userId: number): Promise<boolean> {
    const manager = await accountManagerRepository.findManagerById(userId);
    return !!manager && Number(manager.status) === 1 && Number(manager.email_verify) === 1;
  },
};
