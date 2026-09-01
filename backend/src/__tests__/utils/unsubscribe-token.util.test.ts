/**
 * Tests for unsubscribe-token.util — the permanent, tamper-proof token in every
 * marketing email's List-Unsubscribe header.
 *
 * WHY THE SECRET IS SET IN vitest.config, NOT IN A TEST
 * `SECRET` is captured into a module-level `const` at import time:
 *   const SECRET = process.env['UNSUBSCRIBE_SECRET'] ?? process.env['JWT_SECRET'] ?? '<literal>'
 * `vi.stubEnv` inside a test runs after the module has already been evaluated,
 * so it cannot influence signing. The suite sets UNSUBSCRIBE_SECRET through
 * `test.env`, which lands before any import. The cross-secret test below uses
 * `vi.resetModules()` + a dynamic import — the only way to re-evaluate that
 * const with a different secret.
 *
 * WHAT VERIFICATION MUST GUARANTEE
 * The endpoint takes the returned id and writes `email_subscribed = 0` for it.
 * A forged token that verifies would let anyone unsubscribe any user by id, so
 * every tamper case below must return null rather than a plausible id.
 */

import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  generateUnsubscribeToken,
  verifyUnsubscribeToken,
} from '../../utils/unsubscribe-token.util.js';

describe('generateUnsubscribeToken', () => {
  it('round-trips a numeric id', () => {
    expect(verifyUnsubscribeToken(generateUnsubscribeToken(42))).toBe('42');
  });

  it('round-trips a string id', () => {
    expect(verifyUnsubscribeToken(generateUnsubscribeToken('42'))).toBe('42');
  });

  it('a number and its string form produce the SAME token', () => {
    // `String(userId)` first, so the two call styles are interchangeable and a
    // link generated from either form verifies identically.
    expect(generateUnsubscribeToken(42)).toBe(generateUnsubscribeToken('42'));
  });

  it('is deterministic — the same id always yields the same token', () => {
    // Required: the token appears in already-delivered emails, so it must keep
    // verifying for the life of the account. No nonce, no timestamp.
    expect(generateUnsubscribeToken(7)).toBe(generateUnsubscribeToken(7));
  });

  it('different ids yield different tokens', () => {
    expect(generateUnsubscribeToken(1)).not.toBe(generateUnsubscribeToken(2));
  });

  it('is base64url — safe to drop straight into a query string unencoded', () => {
    const token = generateUnsubscribeToken(12345);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(token).not.toContain('+');
    expect(token).not.toContain('/');
    expect(token).not.toContain('=');
    expect(encodeURIComponent(token)).toBe(token);
  });

  it('carries the id and a 64-hex-char HMAC-SHA256 signature', () => {
    const decoded = Buffer.from(generateUnsubscribeToken(99), 'base64url').toString('utf8');
    const [id, sig] = decoded.split('.');
    expect(id).toBe('99');
    expect(sig).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('verifyUnsubscribeToken — tamper resistance', () => {
  it('rejects a token whose id was swapped, keeping the original signature', () => {
    // The attack this exists to stop: take your own valid link and change the
    // id to unsubscribe someone else.
    const decoded = Buffer.from(generateUnsubscribeToken(42), 'base64url').toString('utf8');
    const sig = decoded.split('.')[1];
    const forged = Buffer.from(`99.${sig}`).toString('base64url');
    expect(verifyUnsubscribeToken(forged)).toBeNull();
  });

  it('rejects a token whose signature was altered', () => {
    const decoded = Buffer.from(generateUnsubscribeToken(42), 'base64url').toString('utf8');
    const [id, sig] = decoded.split('.');
    const flipped = sig!.slice(0, -1) + (sig!.endsWith('a') ? 'b' : 'a');
    const forged = Buffer.from(`${id}.${flipped}`).toString('base64url');
    expect(verifyUnsubscribeToken(forged)).toBeNull();
  });

  it('rejects a TRUNCATED signature without a timing-unsafe comparison', () => {
    // The length check runs before timingSafeEqual — which THROWS on unequal
    // buffer lengths. Removing that guard turns a short token into a 500.
    const decoded = Buffer.from(generateUnsubscribeToken(42), 'base64url').toString('utf8');
    const [id, sig] = decoded.split('.');
    const short = Buffer.from(`${id}.${sig!.slice(0, 32)}`).toString('base64url');
    expect(() => verifyUnsubscribeToken(short)).not.toThrow();
    expect(verifyUnsubscribeToken(short)).toBeNull();
  });

  it('rejects an over-long signature', () => {
    const decoded = Buffer.from(generateUnsubscribeToken(42), 'base64url').toString('utf8');
    const [id, sig] = decoded.split('.');
    const long = Buffer.from(`${id}.${sig}00`).toString('base64url');
    expect(verifyUnsubscribeToken(long)).toBeNull();
  });

  it('rejects a token with no separator', () => {
    expect(verifyUnsubscribeToken(Buffer.from('42').toString('base64url'))).toBeNull();
  });

  it('rejects a token with an empty id', () => {
    const decoded = Buffer.from(generateUnsubscribeToken(42), 'base64url').toString('utf8');
    const sig = decoded.split('.')[1];
    expect(verifyUnsubscribeToken(Buffer.from(`.${sig}`).toString('base64url'))).toBeNull();
  });

  it('rejects a non-numeric id even when correctly signed for itself', () => {
    // `isNaN(Number(id))` runs before the HMAC check, so a validly-signed
    // non-numeric id is still refused — the endpoint only ever gets something
    // usable as a users.id.
    const token = generateUnsubscribeToken('abc');
    expect(verifyUnsubscribeToken(token)).toBeNull();
  });

  it('rejects a SQL-ish id, correctly signed', () => {
    expect(verifyUnsubscribeToken(generateUnsubscribeToken("1 OR 1=1"))).toBeNull();
  });

  it('splits on the FIRST separator, so an id cannot smuggle one in', () => {
    // `indexOf('.')` + slice, not split('.'). An id of "1.2" signs as "1.2"
    // but verification reads the id as "1" and the signature as "2.<sig>",
    // which cannot match.
    expect(verifyUnsubscribeToken(generateUnsubscribeToken('1.2'))).toBeNull();
  });
});

describe('verifyUnsubscribeToken — malformed input', () => {
  const junk = [
    '', ' ', 'not-a-token', '!!!', 'a.b', '.', '..',
    'YWJj', // base64url for "abc" — decodes, but no separator
    '%%%%', 'null', 'undefined',
  ];

  it.each(junk)('returns null for %j without throwing', (token) => {
    expect(() => verifyUnsubscribeToken(token)).not.toThrow();
    expect(verifyUnsubscribeToken(token)).toBeNull();
  });

  it('survives a very long input rather than hanging', () => {
    expect(verifyUnsubscribeToken('A'.repeat(100_000))).toBeNull();
  });

  it('handles non-string input without throwing', () => {
    for (const input of [null, undefined, 42, {}, []]) {
      expect(() => verifyUnsubscribeToken(input as never)).not.toThrow();
      expect(verifyUnsubscribeToken(input as never)).toBeNull();
    }
  });
});

describe('verifyUnsubscribeToken — accepted id forms', () => {
  it('accepts an id with surrounding whitespace, because Number() tolerates it', () => {
    // ' 42 ' passes `isNaN(Number(...))` and is returned VERBATIM, whitespace
    // intact. The repository then uses it as a lookup key. MySQL coerces it, so
    // it works — but the returned string is not normalised, and a caller doing
    // a strict comparison against a clean id would not match.
    const id = verifyUnsubscribeToken(generateUnsubscribeToken(' 42 '));
    expect(id).toBe(' 42 ');
    expect(id).not.toBe('42');
  });

  it('GAP: accepts exponent notation, which is not a real users.id', () => {
    // Number('1e3') is 1000, so '1e3' passes the numeric check and reaches the
    // DB as the string '1e3'. Harmless (no row matches) but it means "verified"
    // does not imply "a well-formed id". A /^\d+$/ test would be stricter.
    expect(verifyUnsubscribeToken(generateUnsubscribeToken('1e3'))).toBe('1e3');
  });

  it('GAP: accepts a negative and a decimal id', () => {
    expect(verifyUnsubscribeToken(generateUnsubscribeToken('-5'))).toBe('-5');
    expect(verifyUnsubscribeToken(generateUnsubscribeToken('1.5'))).toBeNull(); // separator split saves this one
  });

  it('handles a very large id', () => {
    expect(verifyUnsubscribeToken(generateUnsubscribeToken('9007199254740993'))).toBe('9007199254740993');
  });

  it('accepts id 0, since the check is numeric-ness not truthiness', () => {
    expect(verifyUnsubscribeToken(generateUnsubscribeToken(0))).toBe('0');
  });
});

describe('secret isolation', () => {
  it('a token signed under a DIFFERENT secret does not verify', async () => {
    // The module captures SECRET at import time, so the only way to test this
    // is to reset the module registry and re-import with a new env value.
    const original = process.env['UNSUBSCRIBE_SECRET'];
    const token = generateUnsubscribeToken(42);

    try {
      process.env['UNSUBSCRIBE_SECRET'] = 'a-completely-different-secret';
      vi.resetModules();
      const rotated = await import('../../utils/unsubscribe-token.util.js');

      // The old token must not verify under the rotated secret...
      expect(rotated.verifyUnsubscribeToken(token)).toBeNull();
      // ...and the rotated module must still work for its own tokens.
      expect(rotated.verifyUnsubscribeToken(rotated.generateUnsubscribeToken(42))).toBe('42');
      // ...and its tokens must differ from the original module's.
      expect(rotated.generateUnsubscribeToken(42)).not.toBe(token);
    } finally {
      if (original === undefined) delete process.env['UNSUBSCRIBE_SECRET'];
      else process.env['UNSUBSCRIBE_SECRET'] = original;
      vi.resetModules();
    }
  });

  it('the configured test secret is in use, not the hardcoded fallback', () => {
    // If UNSUBSCRIBE_SECRET were not reaching the module, signing would fall
    // back to the literal 'unsub-fallback-secret' baked into the source. This
    // asserts the config-level env plumbing actually works, which is the thing
    // the whole file depends on.
    const expected = createHmac('sha256', 'test-unsubscribe-secret').update('42').digest('hex');
    const decoded = Buffer.from(generateUnsubscribeToken(42), 'base64url').toString('utf8');
    expect(decoded).toBe(`42.${expected}`);
  });
});
