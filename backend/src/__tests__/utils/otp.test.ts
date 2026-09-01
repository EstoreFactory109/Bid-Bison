/**
 * Tests for otp.ts — signup email verification codes.
 *
 * THE GAP THIS FILE DOCUMENTS
 * `parseOtpToInt` uses `Number.parseInt`, which stops at the first non-digit and
 * returns what it read so far. So "12345x" parses as 12345, and
 * `otpMatchesStored('123456garbage', 123456)` is TRUE. A user (or a script) can
 * append arbitrary text to a correct OTP and still verify.
 *
 * That is not an authentication bypass on its own — the digits still have to be
 * right, so it does not widen the 900,000-code search space. But it does mean
 * "the submitted OTP" and "the OTP that was checked" are different strings,
 * which breaks any downstream assumption that the input was exactly six digits.
 * Pinned as current behaviour; the fix is a `/^\d{6}$/` test before parsing.
 */

import { describe, expect, it } from 'vitest';
import {
  OTP_TTL_SECONDS,
  generateOtp,
  otpMatchesStored,
  parseOtpToInt,
} from '../../utils/otp.js';

describe('OTP_TTL_SECONDS', () => {
  it('is 10 minutes, expressed in seconds', () => {
    expect(OTP_TTL_SECONDS).toBe(600);
  });
});

describe('generateOtp', () => {
  it('returns a string, not a number', () => {
    // Stored in a numeric column but compared as text on the way in, so the
    // return type matters to callers building the email body.
    expect(typeof generateOtp()).toBe('string');
  });

  it('is always exactly 6 digits', () => {
    for (let i = 0; i < 300; i++) {
      expect(generateOtp()).toMatch(/^\d{6}$/);
    }
  });

  it('never has a leading zero, so the numeric round-trip is lossless', () => {
    // `randomInt(100000, 1000000)` guarantees >= 100000. This matters because
    // the code is stored as an INT: a leading zero would be lost, and the
    // string the user was emailed would no longer match the stored value.
    for (let i = 0; i < 300; i++) {
      const otp = generateOtp();
      expect(otp[0]).not.toBe('0');
      expect(String(Number(otp))).toBe(otp);
    }
  });

  it('stays within [100000, 999999]', () => {
    for (let i = 0; i < 300; i++) {
      const n = Number(generateOtp());
      expect(n).toBeGreaterThanOrEqual(100_000);
      expect(n).toBeLessThanOrEqual(999_999);
    }
  });

  it('is not obviously predictable — many distinct values across draws', () => {
    const seen = new Set(Array.from({ length: 500 }, generateOtp));
    expect(seen.size).toBeGreaterThan(450);
  });

  it('uses a CSPRNG, so consecutive calls do not correlate', () => {
    // crypto.randomInt, not Math.random. A weak generator would let an
    // attacker who saw one code narrow the next.
    const a = Array.from({ length: 50 }, generateOtp);
    expect(new Set(a).size).toBeGreaterThan(45);
  });
});

describe('parseOtpToInt', () => {
  it('parses a clean 6-digit code', () => {
    expect(parseOtpToInt('123456')).toBe(123456);
  });

  it('strips whitespace anywhere in the string', () => {
    // Users paste codes with spaces from email clients that break them up.
    expect(parseOtpToInt(' 123456 ')).toBe(123456);
    expect(parseOtpToInt('123 456')).toBe(123456);
    expect(parseOtpToInt('1 2 3 4 5 6')).toBe(123456);
    expect(parseOtpToInt('\t123456\n')).toBe(123456);
  });

  it('returns null for a value with no leading digits', () => {
    expect(parseOtpToInt('abc')).toBeNull();
    expect(parseOtpToInt('')).toBeNull();
    expect(parseOtpToInt('   ')).toBeNull();
    expect(parseOtpToInt('-')).toBeNull();
    expect(parseOtpToInt('#123456')).toBeNull();
  });

  it('GAP: parses a leading digit run and DISCARDS the rest', () => {
    // parseInt semantics. Every one of these is accepted as its digit prefix.
    expect(parseOtpToInt('123456x')).toBe(123456);
    expect(parseOtpToInt('123456; DROP TABLE users')).toBe(123456);
    expect(parseOtpToInt('123456<script>')).toBe(123456);
    expect(parseOtpToInt('12abc')).toBe(12);
  });

  it('GAP: accepts a code LONGER than 6 digits', () => {
    // No length check, so a 9-digit input parses whole and simply fails the
    // equality check later. Harmless, but "parsed" does not mean "well-formed".
    expect(parseOtpToInt('123456789')).toBe(123456789);
  });

  it('accepts a negative sign, which parseInt honours', () => {
    expect(parseOtpToInt('-123456')).toBe(-123456);
  });

  it('parses base 10 explicitly, so a leading 0 is not read as octal', () => {
    expect(parseOtpToInt('0123456')).toBe(123456);
    expect(parseOtpToInt('012')).toBe(12);
  });

  it('does NOT accept exponent notation as a whole number', () => {
    // parseInt stops at 'e', unlike Number(). '1e5' becomes 1, not 100000.
    expect(parseOtpToInt('1e5')).toBe(1);
  });

  it('never returns NaN — the Number.isFinite guard converts it to null', () => {
    for (const input of ['', 'abc', '   ', '!!!', 'NaN', 'Infinity']) {
      const result = parseOtpToInt(input);
      expect(result === null || Number.isFinite(result)).toBe(true);
    }
  });
});

describe('otpMatchesStored', () => {
  it('accepts a matching code', () => {
    expect(otpMatchesStored('123456', 123456)).toBe(true);
  });

  it('rejects a non-matching code', () => {
    expect(otpMatchesStored('123457', 123456)).toBe(false);
  });

  it('accepts a code the user pasted with spaces', () => {
    expect(otpMatchesStored('123 456', 123456)).toBe(true);
  });

  it('rejects when nothing is stored — an unstarted verification cannot succeed', () => {
    // The critical guard: a user row whose verification_code is NULL must not
    // be verifiable by ANY input, including an empty one.
    expect(otpMatchesStored('123456', null)).toBe(false);
    expect(otpMatchesStored('123456', undefined)).toBe(false);
    expect(otpMatchesStored('', null)).toBe(false);
    expect(otpMatchesStored('', undefined)).toBe(false);
  });

  it('rejects an unparseable submission', () => {
    expect(otpMatchesStored('abc', 123456)).toBe(false);
    expect(otpMatchesStored('', 123456)).toBe(false);
  });

  it('a stored 0 is comparable, not treated as absent', () => {
    // The guard is `=== null || === undefined`, not truthiness — so a stored 0
    // is a real value. generateOtp never emits 0, but a manual DB edit could.
    expect(otpMatchesStored('0', 0)).toBe(true);
    expect(otpMatchesStored('1', 0)).toBe(false);
  });

  it('GAP: a correct code with garbage appended still verifies', () => {
    // Direct consequence of the parseInt behaviour above. The digits must still
    // be right, so the search space is unchanged — but the string that verified
    // is not the string that was issued.
    expect(otpMatchesStored('123456x', 123456)).toBe(true);
    expect(otpMatchesStored('123456 abc', 123456)).toBe(true);
    expect(otpMatchesStored("123456' OR '1'='1", 123456)).toBe(true);
  });

  it('GAP: a code with garbage in the MIDDLE does not verify', () => {
    // parseInt stops at the 'x', yielding 123 — so this fails. The gap is
    // strictly about trailing content, which is worth knowing precisely.
    expect(otpMatchesStored('123x456', 123456)).toBe(false);
  });

  it('a longer code that shares the 6-digit prefix does NOT verify', () => {
    // '1234567' parses whole as 1234567, which is not 123456. So the gap does
    // not extend to numeric prefixes — only to non-digit suffixes.
    expect(otpMatchesStored('1234567', 123456)).toBe(false);
  });

  it('round-trips a freshly generated code', () => {
    for (let i = 0; i < 50; i++) {
      const otp = generateOtp();
      expect(otpMatchesStored(otp, Number(otp))).toBe(true);
    }
  });

  it('a generated code never verifies against a different generated code', () => {
    const a = generateOtp();
    let b = generateOtp();
    while (b === a) b = generateOtp();
    expect(otpMatchesStored(a, Number(b))).toBe(false);
  });
});
