/**
 * User type codes as stored in localStorage `user_type` (strings).
 * 1 = super admin, 2 = agency, 3 = seller, 4 = organization, 5 = account manager.
 */
export const ACCOUNT_MANAGER_USER_TYPE = "5";

const asType = (userType: unknown): string => String(userType ?? "");

export function isAccountManagerUserType(userType: unknown): boolean {
  return asType(userType) === ACCOUNT_MANAGER_USER_TYPE;
}

/**
 * Accounts whose own login has no Amazon data of their own (admin, agency, account
 * manager): they never go through seller onboarding or the seller lockouts.
 */
export function isNonSellerUserType(userType: unknown): boolean {
  const t = asType(userType);
  return t === "1" || t === "2" || t === ACCOUNT_MANAGER_USER_TYPE;
}

/** Where each kind of login lands. */
export function homePathForUserType(userType: unknown): string {
  switch (asType(userType)) {
    case "1": return "/manage-user";
    case "2": return "/user-accounts";
    case ACCOUNT_MANAGER_USER_TYPE: return "/my-accounts";
    default: return "/dashboard";
  }
}
