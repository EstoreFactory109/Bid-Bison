/**
 * Tests for hash.ts — password hashing, including the legacy MD5 path.
 *
 * THE LEGACY PATH IS THE INTERESTING PART
 * `comparePassword` routes to MD5 when the STORED hash matches
 * `/^[a-f0-9]{32}$/`. Those rows come from the PHP app this backend replaced.
 * The routing decision is made on the stored value, never on user input, which
 * is what keeps it safe: an attacker cannot present a 32-hex string to force
 * the weaker comparison, because the stored side is not attacker-controlled.
 *
 * bcrypt hashes always begin `$2a$`/`$2b$`/`$2y$`, so they can never collide
 * with the MD5 pattern — pinned below, because that non-overlap is the whole
 * basis for dispatching on a regex.
 */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { comparePassword, hashPassword } from '../../utils/hash.js';

const md5 = (s: string) => createHash('md5').update(s).digest('hex');

describe('hashPassword', () => {
  it('produces a bcrypt hash, not the plaintext', async () => {
    const hash = await hashPassword('CorrectHorse1!');
    expect(hash).not.toBe('CorrectHorse1!');
    expect(hash).toMatch(/^\$2[aby]\$/);
  });

  it('encodes cost factor 10', async () => {
    expect(await hashPassword('x')).toMatch(/^\$2[aby]\$10\$/);
  });

  it('is salted — the same password hashes differently every time', async () => {
    const [a, b] = await Promise.all([hashPassword('same'), hashPassword('same')]);
    expect(a).not.toBe(b);
  });

  it('produces a 60-character hash, the bcrypt standard length', async () => {
    expect(await hashPassword('x')).toHaveLength(60);
  });

  it('handles an empty password', async () => {
    const hash = await hashPassword('');
    expect(hash).toMatch(/^\$2[aby]\$/);
    expect(await comparePassword('', hash)).toBe(true);
  });

  it('handles unicode and emoji', async () => {
    const password = 'পাসওয়ার্ড🔐';
    expect(await comparePassword(password, await hashPassword(password))).toBe(true);
  });

  it('handles the full punctuation range', async () => {
    const password = '!@#$%^&*()_+-=[]{}|;:,.<>?/~`\'"\\';
    expect(await comparePassword(password, await hashPassword(password))).toBe(true);
  });

  it('a bcrypt hash never matches the MD5 routing pattern', async () => {
    // The premise of the whole dispatch: if a bcrypt hash could look like MD5,
    // a legitimate user would be compared with the wrong algorithm and locked
    // out. `$` is not in [a-f0-9] and 60 !== 32, so it cannot happen.
    for (let i = 0; i < 5; i++) {
      expect(await hashPassword(`pw${i}`)).not.toMatch(/^[a-f0-9]{32}$/i);
    }
  });
});

describe('comparePassword — bcrypt path', () => {
  it('accepts the correct password', async () => {
    const hash = await hashPassword('CorrectHorse1!');
    expect(await comparePassword('CorrectHorse1!', hash)).toBe(true);
  });

  it('rejects the wrong password', async () => {
    const hash = await hashPassword('CorrectHorse1!');
    expect(await comparePassword('WrongHorse2!', hash)).toBe(false);
  });

  it('is case-sensitive', async () => {
    const hash = await hashPassword('CorrectHorse1!');
    expect(await comparePassword('correcthorse1!', hash)).toBe(false);
  });

  it('rejects an empty attempt against a real password', async () => {
    const hash = await hashPassword('CorrectHorse1!');
    expect(await comparePassword('', hash)).toBe(false);
  });

  it('does not trim — leading and trailing spaces are significant', async () => {
    const hash = await hashPassword('secret');
    expect(await comparePassword(' secret', hash)).toBe(false);
    expect(await comparePassword('secret ', hash)).toBe(false);
  });

  it('rejects a prefix of the correct password', async () => {
    const hash = await hashPassword('CorrectHorse1!');
    expect(await comparePassword('CorrectHorse1', hash)).toBe(false);
  });
});

describe('comparePassword — legacy MD5 path', () => {
  it('accepts a password whose stored hash is MD5', async () => {
    // The migration case: a PHP-era row that has not been rehashed yet.
    expect(await comparePassword('legacy-pass', md5('legacy-pass'))).toBe(true);
  });

  it('rejects the wrong password against an MD5 hash', async () => {
    expect(await comparePassword('wrong', md5('legacy-pass'))).toBe(false);
  });

  it('accepts an UPPERCASE stored MD5 hash', async () => {
    // `hashed.toLowerCase()` before the comparison — some PHP versions and
    // MySQL functions emit uppercase hex, and those rows must still log in.
    expect(await comparePassword('legacy-pass', md5('legacy-pass').toUpperCase())).toBe(true);
  });

  it('accepts a mixed-case stored MD5 hash', async () => {
    const hex = md5('legacy-pass');
    const mixed = hex.slice(0, 16).toUpperCase() + hex.slice(16);
    expect(await comparePassword('legacy-pass', mixed)).toBe(true);
  });

  it('handles an empty legacy password', async () => {
    expect(await comparePassword('', md5(''))).toBe(true);
    expect(await comparePassword('x', md5(''))).toBe(false);
  });

  it('handles unicode on the legacy path', async () => {
    expect(await comparePassword('পাসওয়ার্ড', md5('পাসওয়ার্ড'))).toBe(true);
  });

  it('is case-sensitive about the PASSWORD even though the hash casing is not', async () => {
    expect(await comparePassword('Legacy-Pass', md5('legacy-pass'))).toBe(false);
  });
});

describe('comparePassword — routing', () => {
  it('routes on the STORED hash, never on the supplied password', async () => {
    // A user submitting a 32-hex-looking password against a bcrypt row still
    // goes down the bcrypt path. This is what stops the weaker comparison from
    // being reachable by input alone.
    const bcryptHash = await hashPassword(md5('anything'));
    expect(await comparePassword(md5('anything'), bcryptHash)).toBe(true);
    expect(await comparePassword(md5('something-else'), bcryptHash)).toBe(false);
  });

  it('a 31- or 33-hex-char stored value is NOT treated as MD5', async () => {
    // The regex is anchored and length-exact, so an almost-MD5 string falls
    // through to bcrypt.compare — which returns false rather than throwing.
    await expect(comparePassword('x', 'a'.repeat(31))).resolves.toBe(false);
    await expect(comparePassword('x', 'a'.repeat(33))).resolves.toBe(false);
  });

  it('a 32-char stored value with a non-hex character is NOT treated as MD5', async () => {
    await expect(comparePassword('x', 'g'.repeat(32))).resolves.toBe(false);
    await expect(comparePassword('x', `${'a'.repeat(31)}-`)).resolves.toBe(false);
  });

  it('a 32-hex string with surrounding whitespace is NOT treated as MD5', async () => {
    // The regex is anchored with ^ and $, so padding defeats it and the value
    // falls through to bcrypt. Correct: a padded hash is corrupt data.
    await expect(comparePassword('legacy-pass', ` ${md5('legacy-pass')} `)).resolves.toBe(false);
  });

  it('returns false rather than throwing for a malformed stored hash', async () => {
    for (const stored of ['', 'not-a-hash', '$2b$invalid', 'null']) {
      await expect(comparePassword('x', stored)).resolves.toBe(false);
    }
  });

  it('the two paths never both accept the same (password, hash) pair', async () => {
    // Sanity check on the dispatch: an MD5 hash of one password must not
    // validate a different password, and vice versa across paths.
    const password = 'shared';
    const bcryptHash = await hashPassword(password);
    const md5Hash = md5(password);

    expect(await comparePassword(password, bcryptHash)).toBe(true);
    expect(await comparePassword(password, md5Hash)).toBe(true);
    expect(await comparePassword('other', bcryptHash)).toBe(false);
    expect(await comparePassword('other', md5Hash)).toBe(false);
  });
});
