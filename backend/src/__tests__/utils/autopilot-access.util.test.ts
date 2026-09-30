/**
 * autopilot-access.util.test.ts
 *
 * The allowlist is a safety gate, and the dangerous failure is not "it blocks too much" —
 * it is "it silently allows everyone". A blank env var, a stray comma, an id compared as a
 * number against a string: any of those would open Autopilot to every tenant on a shared
 * production database, from a laptop, with nothing on screen to say so.
 *
 * So the null-vs-empty distinction is pinned explicitly: null means "no list configured,
 * allow everyone"; an empty set would mean "a list exists and permits no one". They must
 * never be confused.
 */

import { describe, it, expect } from 'vitest';
import {
  parseAllowedUserIds,
  isUserAllowed,
  describeAllowlist,
} from '../../utils/autopilot-access.util.js';

describe('parseAllowedUserIds', () => {
  it('returns null when unset — unrestricted, not "allow nobody"', () => {
    expect(parseAllowedUserIds(undefined)).toBeNull();
  });

  it('treats a blank or whitespace-only value as unset', () => {
    // A shell hands you "" for a variable that was never filled in; that must mean
    // "not configured", not "configured to block everyone".
    expect(parseAllowedUserIds('')).toBeNull();
    expect(parseAllowedUserIds('   ')).toBeNull();
    expect(parseAllowedUserIds(',')).toBeNull();
    expect(parseAllowedUserIds(' , , ')).toBeNull();
  });

  it('parses a single id', () => {
    expect(parseAllowedUserIds('192')).toEqual(new Set(['192']));
  });

  it('parses a list and tolerates spacing and trailing commas', () => {
    expect(parseAllowedUserIds(' 192 , 207,  8 , ')).toEqual(new Set(['192', '207', '8']));
  });
});

describe('isUserAllowed', () => {
  it('allows everyone when no list is configured', () => {
    for (const raw of [undefined, '', '   ']) {
      expect(isUserAllowed('192', raw)).toBe(true);
      expect(isUserAllowed('999999', raw)).toBe(true);
    }
  });

  it('allows only the listed ids when a list is configured', () => {
    expect(isUserAllowed('192', '192')).toBe(true);
    expect(isUserAllowed('193', '192')).toBe(false);
  });

  it('compares ids as strings, so a numeric user id still matches', () => {
    // req.user.id and the users table disagree about type in places; a === comparison
    // between 192 and '192' would silently block the one account being piloted.
    expect(isUserAllowed(192, '192')).toBe(true);
    expect(isUserAllowed('192', '192,207')).toBe(true);
    expect(isUserAllowed(207, ' 192 , 207 ')).toBe(true);
  });

  it('does not match on a prefix or substring', () => {
    // '19' must not open the door for '192', nor '192' for '1920'.
    expect(isUserAllowed('192', '19')).toBe(false);
    expect(isUserAllowed('1920', '192')).toBe(false);
  });

  it('ignores surrounding whitespace on the user id', () => {
    expect(isUserAllowed(' 192 ', '192')).toBe(true);
  });
});

describe('describeAllowlist', () => {
  it('says so plainly when unrestricted', () => {
    expect(describeAllowlist(undefined)).toMatch(/unrestricted/i);
  });

  it('names the ids when restricted', () => {
    expect(describeAllowlist('192,207')).toContain('192');
    expect(describeAllowlist('192,207')).toContain('207');
  });
});
