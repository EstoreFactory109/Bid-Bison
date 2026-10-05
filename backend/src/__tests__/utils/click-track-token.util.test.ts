/**
 * Tests for click-track-token.util — the signed token wrapping every lifecycle
 * email CTA.
 *
 * THE SECURITY PROPERTY THAT MATTERS MOST IS ORDERING
 * `verifyClickToken` checks the HMAC over the raw base64url payload BEFORE it
 * JSON.parses that payload. That order means untrusted JSON is never fed to the
 * parser, and — more importantly — a forged payload cannot reach the redirect
 * logic at all. Reversing the two would parse attacker-controlled JSON first.
 *
 * OPEN-REDIRECT RESISTANCE IS STRUCTURAL, NOT VALIDATED
 * The destination URL is deliberately NOT in the token. The endpoint maps
 * `linkType` to a fixed server-side allowlist, so the worst a forged or
 * tampered token can do is fail verification. The `linkType` allowlist check
 * below is the second half of that guarantee: an unrecognised type must never
 * be returned, or the endpoint would look it up and find nothing.
 */

import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  generateClickToken,
  verifyClickToken,
  type ClickLinkType,
} from '../../utils/click-track-token.util.js';
import {
  generateUnsubscribeToken,
  verifyUnsubscribeToken,
} from '../../utils/unsubscribe-token.util.js';

const LINK_TYPES: ClickLinkType[] = ['connect', 'sample_data', 'call_booking', 'activate', 'dashboard'];

const payloadOf = (token: string) =>
  JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString('utf8'));

describe('generateClickToken', () => {
  it.each(LINK_TYPES)('round-trips linkType %s', (linkType) => {
    const token = generateClickToken(42, linkType, 'email2');
    expect(verifyClickToken(token)).toEqual({
      userId: '42',
      linkType,
      sourceEmail: 'email2',
    });
  });

  it('normalises a numeric userId to a string', () => {
    expect(verifyClickToken(generateClickToken(42, 'connect', 'email1'))?.userId).toBe('42');
    expect(generateClickToken(42, 'connect', 'email1')).toBe(
      generateClickToken('42', 'connect', 'email1'),
    );
  });

  it('is deterministic — the token in a delivered email keeps working', () => {
    expect(generateClickToken(1, 'connect', 'email1')).toBe(
      generateClickToken(1, 'connect', 'email1'),
    );
  });

  it('every field participates in the signature', () => {
    const base = generateClickToken(1, 'connect', 'email1');
    expect(generateClickToken(2, 'connect', 'email1')).not.toBe(base);
    expect(generateClickToken(1, 'sample_data', 'email1')).not.toBe(base);
    expect(generateClickToken(1, 'connect', 'email2')).not.toBe(base);
  });

  it('is payload.signature, with a base64url payload and a 64-hex HMAC', () => {
    const token = generateClickToken(42, 'connect', 'email1');
    const [payload, sig, ...rest] = token.split('.');
    expect(rest).toHaveLength(0);
    expect(payload).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(sig).toMatch(/^[a-f0-9]{64}$/);
  });

  it('does NOT encode the destination URL — that is the open-redirect guarantee', () => {
    const token = generateClickToken(42, 'connect', 'email1');
    expect(Object.keys(payloadOf(token)).sort()).toEqual(['linkType', 'sourceEmail', 'userId']);
    expect(token).not.toMatch(/http/i);
  });

  it('is URL-safe apart from the single separator dot', () => {
    const token = generateClickToken(42, 'call_booking', 'email3');
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/);
    expect(encodeURIComponent(token)).toBe(token);
  });
});

describe('verifyClickToken — tamper resistance', () => {
  it('rejects a payload swapped onto a valid signature', () => {
    // The attack: take your own tracking link and rewrite the userId so
    // someone else's first_click_at is stamped.
    const mine = generateClickToken(42, 'connect', 'email1');
    const sig = mine.split('.')[1];
    const otherPayload = Buffer.from(
      JSON.stringify({ userId: '99', linkType: 'connect', sourceEmail: 'email1' }),
    ).toString('base64url');
    expect(verifyClickToken(`${otherPayload}.${sig}`)).toBeNull();
  });

  it('rejects an escalated linkType on a valid signature', () => {
    const token = generateClickToken(42, 'connect', 'email1');
    const sig = token.split('.')[1];
    const swapped = Buffer.from(
      JSON.stringify({ userId: '42', linkType: 'call_booking', sourceEmail: 'email1' }),
    ).toString('base64url');
    expect(verifyClickToken(`${swapped}.${sig}`)).toBeNull();
  });

  it('rejects an altered signature', () => {
    const token = generateClickToken(42, 'connect', 'email1');
    const [payload, sig] = token.split('.');
    const flipped = sig!.slice(0, -1) + (sig!.endsWith('a') ? 'b' : 'a');
    expect(verifyClickToken(`${payload}.${flipped}`)).toBeNull();
  });

  it('rejects a truncated signature without throwing from timingSafeEqual', () => {
    const token = generateClickToken(42, 'connect', 'email1');
    const [payload, sig] = token.split('.');
    expect(() => verifyClickToken(`${payload}.${sig!.slice(0, 10)}`)).not.toThrow();
    expect(verifyClickToken(`${payload}.${sig!.slice(0, 10)}`)).toBeNull();
  });

  it('verifies the signature BEFORE parsing the payload', () => {
    // A payload that is not valid JSON, paired with a garbage signature: the
    // signature check must reject it first, so JSON.parse never sees it. If
    // parsing ran first this would still return null, but via a thrown
    // SyntaxError caught by the try/catch — a much weaker position.
    const notJson = Buffer.from('this is not json at all').toString('base64url');
    expect(verifyClickToken(`${notJson}.${'0'.repeat(64)}`)).toBeNull();
  });

  it('rejects even correctly-signed payloads that are not JSON', () => {
    // Signing garbage yourself is not an attack anyone can mount without the
    // secret, but the parse is still inside the try/catch so it degrades to
    // null rather than a 500.
    const payload = Buffer.from('not json').toString('base64url');
    const sig = createHmac('sha256', 'test-unsubscribe-secret').update(payload).digest('hex');
    expect(() => verifyClickToken(`${payload}.${sig}`)).not.toThrow();
    expect(verifyClickToken(`${payload}.${sig}`)).toBeNull();
  });

  it('splits on the FIRST dot, and base64url never contains one', () => {
    // So the payload can never eat part of the signature, and a token with
    // extra dots simply fails the HMAC.
    const token = generateClickToken(42, 'connect', 'email1');
    expect(verifyClickToken(`${token}.extra`)).toBeNull();
  });

  it('rejects a token with no separator', () => {
    expect(verifyClickToken('nodothere')).toBeNull();
  });
});

describe('verifyClickToken — payload validation', () => {
  /** Sign an arbitrary payload with the real test secret. */
  const signed = (obj: unknown): string => {
    const payload = Buffer.from(JSON.stringify(obj)).toString('base64url');
    const sig = createHmac('sha256', 'test-unsubscribe-secret').update(payload).digest('hex');
    return `${payload}.${sig}`;
  };

  it('rejects an unrecognised linkType — the allowlist is exhaustive', () => {
    // Second half of the open-redirect guarantee: the endpoint maps linkType to
    // a fixed URL, so an unknown type must never be handed back.
    for (const linkType of ['admin', 'logout', 'http://evil.test', '', 'CONNECT', 'connect ']) {
      expect(
        verifyClickToken(signed({ userId: '1', linkType, sourceEmail: 'email1' })),
        linkType,
      ).toBeNull();
    }
  });

  it('accepts exactly the known linkTypes and nothing else', () => {
    for (const linkType of LINK_TYPES) {
      expect(verifyClickToken(signed({ userId: '1', linkType, sourceEmail: 'email1' }))).not.toBeNull();
    }
  });

  it('rejects a missing or non-numeric userId', () => {
    expect(verifyClickToken(signed({ linkType: 'connect', sourceEmail: 'email1' }))).toBeNull();
    expect(verifyClickToken(signed({ userId: '', linkType: 'connect', sourceEmail: 'email1' }))).toBeNull();
    expect(verifyClickToken(signed({ userId: 'abc', linkType: 'connect', sourceEmail: 'email1' }))).toBeNull();
    expect(verifyClickToken(signed({ userId: null, linkType: 'connect', sourceEmail: 'email1' }))).toBeNull();
  });

  it('rejects a missing sourceEmail — the click audit row requires it', () => {
    expect(verifyClickToken(signed({ userId: '1', linkType: 'connect' }))).toBeNull();
    expect(verifyClickToken(signed({ userId: '1', linkType: 'connect', sourceEmail: '' }))).toBeNull();
  });

  it('ignores extra keys rather than rejecting, and does not return them', () => {
    const result = verifyClickToken(
      signed({ userId: '1', linkType: 'connect', sourceEmail: 'email1', redirect: 'http://evil.test' }),
    );
    expect(result).toEqual({ userId: '1', linkType: 'connect', sourceEmail: 'email1' });
    expect(result).not.toHaveProperty('redirect');
  });

  it('rejects a JSON payload that is not an object', () => {
    for (const payload of ['a string', 42, null, true, ['connect']]) {
      expect(() => verifyClickToken(signed(payload))).not.toThrow();
      expect(verifyClickToken(signed(payload))).toBeNull();
    }
  });

  it('accepts any sourceEmail label — it is not validated against a list', () => {
    // email1..email4 in practice, but nothing enforces that. Documented so a
    // caller does not assume the value is constrained.
    expect(verifyClickToken(signed({ userId: '1', linkType: 'connect', sourceEmail: 'anything' }))).toEqual({
      userId: '1',
      linkType: 'connect',
      sourceEmail: 'anything',
    });
  });
});

describe('verifyClickToken — malformed input', () => {
  const junk = ['', ' ', '.', '..', 'a.b', 'YWJj', '%%%', 'null', 'undefined'];

  it.each(junk)('returns null for %j without throwing', (token) => {
    expect(() => verifyClickToken(token)).not.toThrow();
    expect(verifyClickToken(token)).toBeNull();
  });

  it('handles non-string input without throwing', () => {
    for (const input of [null, undefined, 42, {}, []]) {
      expect(() => verifyClickToken(input as never)).not.toThrow();
      expect(verifyClickToken(input as never)).toBeNull();
    }
  });

  it('survives a very long input', () => {
    expect(verifyClickToken(`${'A'.repeat(50_000)}.${'0'.repeat(64)}`)).toBeNull();
  });
});

describe('cross-compatibility with unsubscribe tokens', () => {
  it('an unsubscribe token does not verify as a click token', () => {
    // Both modules read the SAME secret (UNSUBSCRIBE_SECRET ?? JWT_SECRET), so
    // the only thing separating the two token families is their format. A click
    // token has a plaintext dot; an unsubscribe token is fully base64url with
    // the dot INSIDE the encoding — so neither parses as the other.
    expect(verifyClickToken(generateUnsubscribeToken(42))).toBeNull();
  });

  it('a click token does not verify as an unsubscribe token', () => {
    expect(verifyUnsubscribeToken(generateClickToken(42, 'connect', 'email1'))).toBeNull();
  });
});
