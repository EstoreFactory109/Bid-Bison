/**
 * Tests for constants/user-types — the role codes.
 *
 * THE SECURITY INVARIANT
 * `userTypeFromBody` maps request-body strings to numeric roles, and the request
 * body is attacker-controlled on the admin user-create endpoint. The property
 * that matters is not "which role does X map to" but "NOTHING except the exact
 * string '1' can ever produce ROLE_SUPER_ADMIN". Every unrecognised input must
 * fail toward the least-privileged role (seller), never toward admin.
 *
 * The exhaustive sweep at the bottom asserts that directly over a hostile input
 * list, so a future alias table entry that accidentally points at 1 is caught.
 */

import { describe, expect, it } from 'vitest';
import {
  USER_TYPE,
  isAgencyUserType,
  isSellerOrOrganization,
  userTypeFromBody,
  INTERNAL_USER_TYPES,
} from '../../constants/user-types.js';

describe('USER_TYPE', () => {
  it('holds the legacy PHP numeric codes, which the DB rows still use', () => {
    expect(USER_TYPE).toEqual({
      ROLE_SUPER_ADMIN: 1,
      ROLE_USER: 2,
      ROLE_SELLER: 3,
      ROLE_ORGANIZATION: 4,
      ROLE_ACCOUNT_MANAGER: 5,
    });
  });

  it('every code is distinct', () => {
    const values = Object.values(USER_TYPE);
    expect(new Set(values).size).toBe(values.length);
  });
});

describe('userTypeFromBody, numeric strings', () => {
  it.each([
    ['1', USER_TYPE.ROLE_SUPER_ADMIN],
    ['2', USER_TYPE.ROLE_USER],
    ['3', USER_TYPE.ROLE_SELLER],
    ['4', USER_TYPE.ROLE_ORGANIZATION],
  ])('%s → %d', (input, expected) => {
    expect(userTypeFromBody(input)).toBe(expected);
  });

  it('an out-of-range numeric string falls back to seller', () => {
    // `/^\d+$/` matches, then `map[key] ?? ROLE_SELLER`. So '5', '0' and '99'
    // are all seller — never admin, and never a silent undefined written to
    // the users table.
    expect(userTypeFromBody('0')).toBe(USER_TYPE.ROLE_SELLER);
    expect(userTypeFromBody('5')).toBe(USER_TYPE.ROLE_SELLER);
    expect(userTypeFromBody('99')).toBe(USER_TYPE.ROLE_SELLER);
    expect(userTypeFromBody('11')).toBe(USER_TYPE.ROLE_SELLER);
  });

  it('a leading-zero "01" is NOT read as 1, it falls back to seller', () => {
    // Important: '01' matches the digit regex but misses the map key, so it
    // cannot be used to smuggle an admin role past a naive equality check.
    expect(userTypeFromBody('01')).toBe(USER_TYPE.ROLE_SELLER);
  });

  it('a decimal or signed number falls back to seller', () => {
    // These fail `/^\d+$/`, so they take the alias-lookup branch and miss.
    expect(userTypeFromBody('1.0')).toBe(USER_TYPE.ROLE_SELLER);
    expect(userTypeFromBody('+1')).toBe(USER_TYPE.ROLE_SELLER);
    expect(userTypeFromBody('-1')).toBe(USER_TYPE.ROLE_SELLER);
    expect(userTypeFromBody('1e0')).toBe(USER_TYPE.ROLE_SELLER);
  });
});

describe('userTypeFromBody, string aliases', () => {
  it.each([
    ['user', USER_TYPE.ROLE_USER],
    ['agency', USER_TYPE.ROLE_USER],
    ['seller', USER_TYPE.ROLE_SELLER],
    ['organization', USER_TYPE.ROLE_ORGANIZATION],
  ])('%s → %d', (input, expected) => {
    expect(userTypeFromBody(input)).toBe(expected);
  });

  it('user and agency are the same role, the UI calls type 2 "Agency"', () => {
    expect(userTypeFromBody('user')).toBe(userTypeFromBody('agency'));
  });

  it('is case-insensitive', () => {
    expect(userTypeFromBody('AGENCY')).toBe(USER_TYPE.ROLE_USER);
    expect(userTypeFromBody('Seller')).toBe(USER_TYPE.ROLE_SELLER);
    expect(userTypeFromBody('OrGaNiZaTiOn')).toBe(USER_TYPE.ROLE_ORGANIZATION);
  });

  it('trims surrounding whitespace', () => {
    expect(userTypeFromBody('  agency  ')).toBe(USER_TYPE.ROLE_USER);
    expect(userTypeFromBody('\tseller\n')).toBe(USER_TYPE.ROLE_SELLER);
  });

  it('there is NO alias for admin, the role is reachable only via the literal "1"', () => {
    for (const attempt of ['admin', 'superadmin', 'super_admin', 'super admin', 'root', 'owner']) {
      expect(userTypeFromBody(attempt), attempt).toBe(USER_TYPE.ROLE_SELLER);
    }
  });
});

describe('userTypeFromBody, absent input', () => {
  it('defaults to seller when omitted', () => {
    expect(userTypeFromBody()).toBe(USER_TYPE.ROLE_SELLER);
    expect(userTypeFromBody(undefined)).toBe(USER_TYPE.ROLE_SELLER);
  });

  it('defaults to seller for an empty or whitespace-only string', () => {
    // `!raw` catches '' before the map lookup; '   ' trims to '' and misses.
    expect(userTypeFromBody('')).toBe(USER_TYPE.ROLE_SELLER);
    expect(userTypeFromBody('   ')).toBe(USER_TYPE.ROLE_SELLER);
  });
});

/**
 * The two Object.prototype members that USED to leak through the old
 * object-literal lookup table (they are already lowercase, so the
 * `raw.toLowerCase()` did not disguise them). Kept as an explicit regression
 * list — see the guards below.
 */
const PROTO_LEAK_KEYS = ['constructor', '__proto__'];

describe('userTypeFromBody, SECURITY: nothing escalates to admin', () => {
  // Deliberately excludes ' 1 ' and '1\n': the key is trimmed before lookup, so
  // whitespace-padded "1" IS a valid admin request. That is asserted separately
  // below as the full, intended extent of the escalation surface.
  const hostile = [
    '', '   ', 'admin', 'ADMIN', 'super_admin', 'superadmin', 'root', 'owner',
    '01', '1.0', '+1', '-1', '1e0', '0', '5', '99', '1;',
    'user,admin', 'agency admin', '1 OR 1=1', 'true', 'null', 'undefined',
    '[object Object]', '__proto__', 'constructor', 'toString', 'valueOf',
    'hasOwnProperty', 'ROLE_SUPER_ADMIN', '1|2', '2', '3', '4', 'seller',
  ];

  it.each(hostile)('%j never yields ROLE_SUPER_ADMIN', (input) => {
    expect(userTypeFromBody(input)).not.toBe(USER_TYPE.ROLE_SUPER_ADMIN);
  });

  it('" 1 " with padding DOES become admin, because the key is trimmed', () => {
    // The one case that is not seller: trimming happens before the lookup, so
    // whitespace-padded "1" is a valid admin request. Intentional (form input
    // often carries padding) but it is the full extent of the surface, and it
    // is asserted here so any widening is deliberate.
    expect(userTypeFromBody(' 1 ')).toBe(USER_TYPE.ROLE_SUPER_ADMIN);
    expect(userTypeFromBody('\t1\n')).toBe(USER_TYPE.ROLE_SUPER_ADMIN);
  });

  it('prototype-chain keys resolve to ROLE_SELLER, not to Object.prototype members', () => {
    // REGRESSION GUARD. The alias table used to be an object literal, so
    // `map[key]` walked the prototype chain: `user_type: "constructor"` returned
    // the `Object` function and `"__proto__"` returned `Object.prototype`. Both
    // are truthy, so the `?? ROLE_SELLER` fallback never fired and a non-numeric
    // value reached the `users.user_type` column — breaking the declared return
    // type and making every role predicate false for that account.
    //
    // Reachable from the admin user-create endpoint as
    // `POST /api/v1/user { user_type: "constructor" }`.
    //
    // Fixed by keying the table on a Map, which has no prototype chain to walk.
    // A revert to an object literal fails these assertions.
    for (const key of PROTO_LEAK_KEYS) {
      expect(userTypeFromBody(key), key).toBe(USER_TYPE.ROLE_SELLER);
      expect(typeof userTypeFromBody(key), key).toBe('number');
      expect(Object.values(USER_TYPE), key).toContain(userTypeFromBody(key));
    }
  });

  it('every Object.prototype member resolves to ROLE_SELLER, whatever its casing', () => {
    // `raw.toLowerCase()` used to be an ACCIDENTAL mitigation — it turned
    // 'toString' into 'tostring', which is not a prototype member, so only the
    // already-lowercase `constructor` and `__proto__` leaked. That is no longer
    // load-bearing: the Map lookup rejects all of them regardless of casing.
    for (const key of [
      'constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty',
      'isPrototypeOf', 'toLocaleString', 'propertyIsEnumerable',
      'TOSTRING', 'ToString', 'CONSTRUCTOR', '__PROTO__',
    ]) {
      expect(userTypeFromBody(key), key).toBe(USER_TYPE.ROLE_SELLER);
    }
  });

  it('a key that is NOT on Object.prototype still falls back correctly', () => {
    expect(userTypeFromBody('ROLE_SUPER_ADMIN')).toBe(USER_TYPE.ROLE_SELLER);
    expect(userTypeFromBody('administrator')).toBe(USER_TYPE.ROLE_SELLER);
  });

  it('always returns one of the four known codes, for EVERY input', () => {
    // No exclusions any more. Before the Map fix this had to skip the two
    // prototype keys, because they returned a function and an object.
    for (const input of [...hostile, undefined, '1', '2', '3', '4']) {
      const result = userTypeFromBody(input as never);
      expect(Object.values(USER_TYPE), `input=${String(input)}`).toContain(result);
      expect(typeof result, `input=${String(input)}`).toBe('number');
    }
  });
});

describe('isAgencyUserType', () => {
  it('is true only for ROLE_USER (2)', () => {
    expect(isAgencyUserType(USER_TYPE.ROLE_USER)).toBe(true);
    expect(isAgencyUserType(USER_TYPE.ROLE_SUPER_ADMIN)).toBe(false);
    expect(isAgencyUserType(USER_TYPE.ROLE_SELLER)).toBe(false);
    expect(isAgencyUserType(USER_TYPE.ROLE_ORGANIZATION)).toBe(false);
  });

  it('is false for unknown codes rather than throwing', () => {
    expect(isAgencyUserType(0)).toBe(false);
    expect(isAgencyUserType(99)).toBe(false);
    expect(isAgencyUserType(Number.NaN)).toBe(false);
  });

  it('is strict about type, the string "2" is not an agency', () => {
    // `===` on a number. A DB driver returning user_type as a string would
    // make every agency read as a non-agency, so callers must coerce first.
    expect(isAgencyUserType('2' as never)).toBe(false);
  });
});

describe('isSellerOrOrganization', () => {
  it('is true for ROLE_SELLER and ROLE_ORGANIZATION', () => {
    expect(isSellerOrOrganization(USER_TYPE.ROLE_SELLER)).toBe(true);
    expect(isSellerOrOrganization(USER_TYPE.ROLE_ORGANIZATION)).toBe(true);
  });

  it('is false for admin and agency', () => {
    expect(isSellerOrOrganization(USER_TYPE.ROLE_SUPER_ADMIN)).toBe(false);
    expect(isSellerOrOrganization(USER_TYPE.ROLE_USER)).toBe(false);
  });

  it('is false for unknown codes', () => {
    expect(isSellerOrOrganization(0)).toBe(false);
    expect(isSellerOrOrganization(99)).toBe(false);
  });

  it('partitions the roles with isAgencyUserType, leaving only staff (admin, account manager) uncovered', () => {
    // Every role is agency, seller/org, or internal staff — no role falls through all
    // the predicates unclassified.
    for (const code of Object.values(USER_TYPE)) {
      const classified =
        isAgencyUserType(code) ||
        isSellerOrOrganization(code) ||
        INTERNAL_USER_TYPES.includes(code);
      expect(classified, `code ${code}`).toBe(true);
    }
  });

  it('the two predicates are mutually exclusive', () => {
    for (const code of Object.values(USER_TYPE)) {
      expect(isAgencyUserType(code) && isSellerOrOrganization(code)).toBe(false);
    }
  });
});
