/**
 * Mirrors PHP `app\models\User` role constants (`server/models/User.php`).
 * TODO: Confirm any additional legacy numeric codes if new roles appear in data.
 */
export const USER_TYPE = {
  ROLE_SUPER_ADMIN: 1,
  ROLE_USER: 2,
  ROLE_SELLER: 3,
  ROLE_ORGANIZATION: 4,
  /** Bid Bison staff invited by the super admin; sees only the seller accounts assigned to them. */
  ROLE_ACCOUNT_MANAGER: 5,
} as const;

export type UserTypeCode = (typeof USER_TYPE)[keyof typeof USER_TYPE];

/**
 * Accepted `user_type` aliases, keyed by their lowercased/trimmed form.
 *
 * A `Map` rather than an object literal on purpose: the key comes from a request
 * body, and an object literal resolves up the prototype chain — so
 * `user_type: "constructor"` used to return the `Object` function and
 * `"__proto__"` returned `Object.prototype`, both of which are truthy and so
 * survived the `?? ROLE_SELLER` fallback. A non-numeric value then reached the
 * `users.user_type` column, and every role predicate returned false for that
 * account. (It was never an escalation — no prototype member equals 1 — but it
 * broke the return-type contract.) A Map has no prototype chain to walk, and
 * hoisting it also stops the table being rebuilt on every call.
 */
const USER_TYPE_ALIASES: ReadonlyMap<string, number> = new Map([
  ['1', USER_TYPE.ROLE_SUPER_ADMIN],
  ['2', USER_TYPE.ROLE_USER],
  ['3', USER_TYPE.ROLE_SELLER],
  ['4', USER_TYPE.ROLE_ORGANIZATION],
  ['user', USER_TYPE.ROLE_USER],
  ['agency', USER_TYPE.ROLE_USER],
  ['seller', USER_TYPE.ROLE_SELLER],
  ['organization', USER_TYPE.ROLE_ORGANIZATION],
]);

/** Map API / body string aliases to legacy integer `user_type`. */
export function userTypeFromBody(raw?: string): number {
  if (!raw) return USER_TYPE.ROLE_SELLER;
  const key = raw.toLowerCase().trim();
  return USER_TYPE_ALIASES.get(key) ?? USER_TYPE.ROLE_SELLER;
}

export function isAgencyUserType(userType: number): boolean {
  return userType === USER_TYPE.ROLE_USER;
}

export function isSellerOrOrganization(userType: number): boolean {
  return userType === USER_TYPE.ROLE_SELLER || userType === USER_TYPE.ROLE_ORGANIZATION;
}

export function isAccountManager(userType: unknown): boolean {
  return Number(userType) === USER_TYPE.ROLE_ACCOUNT_MANAGER;
}

/**
 * Bid Bison's own staff accounts. They are not customers, so customer lists, stats,
 * digests and sweeps leave them out. Not part of USER_TYPE_ALIASES on purpose: a
 * manager is only ever created through the invite flow, never from a request body.
 */
export const INTERNAL_USER_TYPES: number[] = [USER_TYPE.ROLE_SUPER_ADMIN, USER_TYPE.ROLE_ACCOUNT_MANAGER];
