/**
 * Mirrors PHP `app\models\User` role constants (`server/models/User.php`).
 * TODO: Confirm any additional legacy numeric codes if new roles appear in data.
 */
export const USER_TYPE = {
  ROLE_SUPER_ADMIN: 1,
  ROLE_USER: 2,
  ROLE_SELLER: 3,
  ROLE_ORGANIZATION: 4,
} as const;

export type UserTypeCode = (typeof USER_TYPE)[keyof typeof USER_TYPE];

/** Map API / body string aliases to legacy integer `user_type`. */
export function userTypeFromBody(raw?: string): number {
  if (!raw) return USER_TYPE.ROLE_SELLER;
  const key = raw.toLowerCase().trim();
  const map: Record<string, number> = {
    '1': USER_TYPE.ROLE_SUPER_ADMIN,
    '2': USER_TYPE.ROLE_USER,
    '3': USER_TYPE.ROLE_SELLER,
    '4': USER_TYPE.ROLE_ORGANIZATION,
    user: USER_TYPE.ROLE_USER,
    agency: USER_TYPE.ROLE_USER,
    seller: USER_TYPE.ROLE_SELLER,
    organization: USER_TYPE.ROLE_ORGANIZATION,
  };
  if (/^\d+$/.test(key)) return map[key] ?? USER_TYPE.ROLE_SELLER;
  return map[key] ?? USER_TYPE.ROLE_SELLER;
}

export function isAgencyUserType(userType: number): boolean {
  return userType === USER_TYPE.ROLE_USER;
}

export function isSellerOrOrganization(userType: number): boolean {
  return userType === USER_TYPE.ROLE_SELLER || userType === USER_TYPE.ROLE_ORGANIZATION;
}
