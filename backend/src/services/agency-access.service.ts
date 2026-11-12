import { userManagementRepository } from '../repositories/user-management.repository.js';
import { INTERNAL_USER_TYPES, isAgencyUserType } from '../constants/user-types.js';
import type { User } from '../models/user.model.js';

/**
 * Whether an account may use the product, derived from agency activation state:
 *   'active'   — full access
 *   'inactive' — locked out ("please contact support to activate…")
 *   null       — not governed by any agency (regular seller, admin, etc.)
 *
 * Agency billing is handled externally, so an admin flips `users.stripe_status`
 * between 'active'/'inactive' manually. When an agency is inactive, the agency
 * AND every client it manages (via `agency_seller_mapping`) are locked out.
 */
export type AccessState = 'active' | 'inactive' | null;

function isInactive(status: string | null | undefined): boolean {
  return String(status ?? '').toLowerCase() === 'inactive';
}

async function resolveAccessStateForUser(user: User): Promise<AccessState> {
  // Admins and account managers (Bid Bison staff) are never gated.
  if (INTERNAL_USER_TYPES.includes(Number(user.user_type))) return null;

  // Agencies are gated by their own status.
  if (isAgencyUserType(user.user_type)) {
    return isInactive(user.stripe_status) ? 'inactive' : 'active';
  }

  // Sellers / organizations: gated by the status of any managing agency.
  const agencyIds = await userManagementRepository.getAgencyIdsForSeller(user.id);
  if (agencyIds.length === 0) return null; // not an agency-managed client

  const agencies = await userManagementRepository.findSellersByIds(agencyIds);
  if (agencies.length === 0) return null;

  const anyInactive = agencies.some(a => isInactive(a.stripe_status));
  return anyInactive ? 'inactive' : 'active';
}

async function resolveAccessStateById(userId: string | number): Promise<AccessState> {
  const user = await userManagementRepository.findById(userId);
  if (!user) return null;
  return resolveAccessStateForUser(user);
}

export const agencyAccessService = {
  resolveAccessStateForUser,
  resolveAccessStateById,
};
