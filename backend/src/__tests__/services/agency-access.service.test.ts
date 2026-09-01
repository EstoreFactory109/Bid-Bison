/**
 * Tests for agency-access.service — who is locked out by an agency suspension.
 *
 * THE THREE-VALUED RETURN IS THE DESIGN
 *   'active'   — governed by an agency, and that agency is on
 *   'inactive' — governed by an agency that is off
 *   null       — NOT governed by any agency
 *
 * `null` is not "unknown" and not a default. subscriptionStatusMiddleware reads
 * it as "no agency manages this account, so judge them by their own Stripe
 * subscription", while any non-null value means "an agency owns this decision,
 * stand down". Collapsing null into 'active' would make every self-serve seller
 * exempt from the subscription gate — the entire paying-customer check would
 * stop firing. That is why the null cases below are asserted individually.
 *
 * ANY-INACTIVE WINS
 * A seller mapped to several agencies is locked out if ANY of them is off. The
 * strict reading (all must be off) would let a client keep access through a
 * stale mapping to an agency that is still on.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { USER_TYPE } from '../../constants/user-types.js';
import type { User } from '../../models/user.model.js';

const findById = vi.fn();
const getAgencyIdsForSeller = vi.fn();
const findSellersByIds = vi.fn();

vi.mock('../../repositories/user-management.repository.js', () => ({
  userManagementRepository: {
    findById: (...a: unknown[]) => findById(...a),
    getAgencyIdsForSeller: (...a: unknown[]) => getAgencyIdsForSeller(...a),
    findSellersByIds: (...a: unknown[]) => findSellersByIds(...a),
  },
}));

const { agencyAccessService } = await import('../../services/agency-access.service.js');

const user = (over: Partial<User> = {}) =>
  ({ id: 42, user_type: USER_TYPE.ROLE_SELLER, stripe_status: 'active', ...over }) as User;

beforeEach(() => {
  getAgencyIdsForSeller.mockResolvedValue([]);
  findSellersByIds.mockResolvedValue([]);
  findById.mockResolvedValue(user());
});

describe('resolveAccessStateForUser — admins', () => {
  it('returns null for a super admin, whatever their status', () => {
    // Admins are never gated. Returning 'active' instead would also let them
    // in, but null is what tells the subscription gate to skip them too.
    for (const stripe_status of ['inactive', 'canceled', null, 'active']) {
      expect(
        agencyAccessService.resolveAccessStateForUser(
          user({ user_type: USER_TYPE.ROLE_SUPER_ADMIN, stripe_status }),
        ),
      ).resolves.toBeNull();
    }
  });

  it('does not query mappings for an admin', async () => {
    await agencyAccessService.resolveAccessStateForUser(
      user({ user_type: USER_TYPE.ROLE_SUPER_ADMIN }),
    );
    expect(getAgencyIdsForSeller).not.toHaveBeenCalled();
  });
});

describe('resolveAccessStateForUser — agencies judge themselves', () => {
  const agency = (stripe_status: string | null) =>
    user({ user_type: USER_TYPE.ROLE_USER, stripe_status });

  it('is inactive when the agency status is "inactive"', async () => {
    await expect(agencyAccessService.resolveAccessStateForUser(agency('inactive'))).resolves.toBe(
      'inactive',
    );
  });

  it('is case-insensitive about "inactive"', async () => {
    for (const status of ['INACTIVE', 'Inactive', ' inactive ']) {
      // Note: ' inactive ' does NOT match — the comparison lowercases but does
      // not trim, so padding leaves the agency ACTIVE. Asserted explicitly
      // below rather than assumed here.
      const expected = status.trim() === status ? 'inactive' : 'active';
      await expect(
        agencyAccessService.resolveAccessStateForUser(agency(status)),
        status,
      ).resolves.toBe(expected);
    }
  });

  it('GAP: a padded " inactive " leaves the agency ACTIVE', async () => {
    // `String(status ?? '').toLowerCase() === 'inactive'` — no trim. A manual
    // DB edit that leaves whitespace silently fails to lock the agency out.
    await expect(agencyAccessService.resolveAccessStateForUser(agency(' inactive '))).resolves.toBe(
      'active',
    );
  });

  it('is active for every other status, including null', async () => {
    // An agency is billed externally, so a null or Stripe-shaped status is not
    // a lockout — only the explicit admin switch is.
    for (const status of ['active', 'trialing', 'canceled', 'past_due', 'paused', null, '']) {
      await expect(
        agencyAccessService.resolveAccessStateForUser(agency(status)),
        String(status),
      ).resolves.toBe('active');
    }
  });

  it('never returns null for an agency — it is always governed by its own status', async () => {
    for (const status of ['active', 'inactive', null]) {
      await expect(
        agencyAccessService.resolveAccessStateForUser(agency(status)),
      ).resolves.not.toBeNull();
    }
  });

  it('does not query mappings for an agency', async () => {
    await agencyAccessService.resolveAccessStateForUser(agency('active'));
    expect(getAgencyIdsForSeller).not.toHaveBeenCalled();
  });
});

describe('resolveAccessStateForUser — sellers and organizations', () => {
  it('returns null when no agency manages the seller', async () => {
    // The self-serve case, and the one the subscription gate depends on.
    getAgencyIdsForSeller.mockResolvedValue([]);
    await expect(agencyAccessService.resolveAccessStateForUser(user())).resolves.toBeNull();
  });

  it('returns null when mappings exist but the agency rows are gone', async () => {
    // An orphaned mapping row must not lock the client out.
    getAgencyIdsForSeller.mockResolvedValue(['7']);
    findSellersByIds.mockResolvedValue([]);
    await expect(agencyAccessService.resolveAccessStateForUser(user())).resolves.toBeNull();
  });

  it('is active when the single managing agency is on', async () => {
    getAgencyIdsForSeller.mockResolvedValue(['7']);
    findSellersByIds.mockResolvedValue([{ id: '7', stripe_status: 'active' }]);
    await expect(agencyAccessService.resolveAccessStateForUser(user())).resolves.toBe('active');
  });

  it('is inactive when the single managing agency is off', async () => {
    getAgencyIdsForSeller.mockResolvedValue(['7']);
    findSellersByIds.mockResolvedValue([{ id: '7', stripe_status: 'inactive' }]);
    await expect(agencyAccessService.resolveAccessStateForUser(user())).resolves.toBe('inactive');
  });

  it('ANY inactive agency locks the client out', async () => {
    // Two agencies, one suspended. The permissive reading would keep the client
    // in via the active mapping; the strict one is correct here because a
    // suspended agency must not retain a working client.
    getAgencyIdsForSeller.mockResolvedValue(['7', '8']);
    findSellersByIds.mockResolvedValue([
      { id: '7', stripe_status: 'active' },
      { id: '8', stripe_status: 'inactive' },
    ]);
    await expect(agencyAccessService.resolveAccessStateForUser(user())).resolves.toBe('inactive');
  });

  it('is active only when EVERY managing agency is on', async () => {
    getAgencyIdsForSeller.mockResolvedValue(['7', '8', '9']);
    findSellersByIds.mockResolvedValue([
      { id: '7', stripe_status: 'active' },
      { id: '8', stripe_status: 'trialing' },
      { id: '9', stripe_status: null },
    ]);
    await expect(agencyAccessService.resolveAccessStateForUser(user())).resolves.toBe('active');
  });

  it('ignores the SELLER\'S own stripe_status entirely', async () => {
    // An agency-managed client's own status is a synthetic value from
    // provisionManagedProPlan; the agency's state is what governs.
    getAgencyIdsForSeller.mockResolvedValue(['7']);
    findSellersByIds.mockResolvedValue([{ id: '7', stripe_status: 'active' }]);
    await expect(
      agencyAccessService.resolveAccessStateForUser(user({ stripe_status: 'canceled' })),
    ).resolves.toBe('active');
  });

  it('treats an ORGANIZATION exactly like a seller', async () => {
    getAgencyIdsForSeller.mockResolvedValue(['7']);
    findSellersByIds.mockResolvedValue([{ id: '7', stripe_status: 'inactive' }]);
    await expect(
      agencyAccessService.resolveAccessStateForUser(user({ user_type: USER_TYPE.ROLE_ORGANIZATION })),
    ).resolves.toBe('inactive');
  });

  it('looks the mappings up by the user id', async () => {
    await agencyAccessService.resolveAccessStateForUser(user({ id: 99 }));
    expect(getAgencyIdsForSeller).toHaveBeenCalledWith(99);
  });

  it('passes the mapped ids straight to the agency lookup', async () => {
    getAgencyIdsForSeller.mockResolvedValue(['7', '8']);
    findSellersByIds.mockResolvedValue([{ id: '7', stripe_status: 'active' }]);
    await agencyAccessService.resolveAccessStateForUser(user());
    expect(findSellersByIds).toHaveBeenCalledWith(['7', '8']);
  });

  it('does not query agencies at all when there are no mappings', async () => {
    // Saves a round trip on the common self-serve path.
    getAgencyIdsForSeller.mockResolvedValue([]);
    await agencyAccessService.resolveAccessStateForUser(user());
    expect(findSellersByIds).not.toHaveBeenCalled();
  });

  it('an unknown user_type is treated as a seller, not as exempt', async () => {
    // Fails toward being gated, which is the safe direction for an access check.
    getAgencyIdsForSeller.mockResolvedValue(['7']);
    findSellersByIds.mockResolvedValue([{ id: '7', stripe_status: 'inactive' }]);
    await expect(
      agencyAccessService.resolveAccessStateForUser(user({ user_type: 99 })),
    ).resolves.toBe('inactive');
  });
});

describe('resolveAccessStateById', () => {
  it('loads the user then delegates to the row-based resolver', async () => {
    findById.mockResolvedValue(user({ user_type: USER_TYPE.ROLE_USER, stripe_status: 'inactive' }));
    await expect(agencyAccessService.resolveAccessStateById('42')).resolves.toBe('inactive');
    expect(findById).toHaveBeenCalledWith('42');
  });

  it('returns null when the user does not exist', async () => {
    // A verified token for a deleted user resolves to "not governed" rather
    // than to a lockout — the middleware then fails open, which is correct for
    // a billing gate.
    findById.mockResolvedValue(null);
    await expect(agencyAccessService.resolveAccessStateById('42')).resolves.toBeNull();
  });

  it('accepts a numeric id', async () => {
    await agencyAccessService.resolveAccessStateById(42);
    expect(findById).toHaveBeenCalledWith(42);
  });

  it('propagates a repository error rather than swallowing it', async () => {
    // The service does not catch; the middleware does, and fails open there.
    // Swallowing here would rob the middleware of the ability to distinguish
    // "no agency" from "lookup failed".
    findById.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(agencyAccessService.resolveAccessStateById('42')).rejects.toThrow('ECONNREFUSED');
  });

  it('agrees with resolveAccessStateForUser for the same row', async () => {
    const row = user({ user_type: USER_TYPE.ROLE_USER, stripe_status: 'inactive' });
    findById.mockResolvedValue(row);
    const [byId, byRow] = await Promise.all([
      agencyAccessService.resolveAccessStateById('42'),
      agencyAccessService.resolveAccessStateForUser(row),
    ]);
    expect(byId).toBe(byRow);
  });
});
