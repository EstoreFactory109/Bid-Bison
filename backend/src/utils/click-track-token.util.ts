import { createHmac, timingSafeEqual } from 'crypto';

const SECRET = process.env['UNSUBSCRIBE_SECRET'] ?? process.env['JWT_SECRET'] ?? 'unsub-fallback-secret';

// activate / dashboard: lifecycle flow 2+ CTAs (billing page, dashboard).
export type ClickLinkType = 'connect' | 'sample_data' | 'call_booking' | 'activate' | 'dashboard';

const LINK_TYPES: ReadonlySet<string> = new Set<ClickLinkType>(['connect', 'sample_data', 'call_booking', 'activate', 'dashboard']);

export interface ClickTokenPayload {
  userId: string;
  linkType: ClickLinkType;
  sourceEmail: string;
}

/**
 * Generates a permanent, tamper-proof click-tracking token for a lifecycle-email CTA
 * link. Format: base64url(JSON payload) + '.' + HMAC-SHA256(payload, SECRET).
 * The destination is never encoded in the token — the redirect endpoint maps
 * linkType to a fixed, server-side allowlisted URL, so a forged/tampered token
 * can only fail verification, never redirect somewhere the app didn't intend.
 */
export function generateClickToken(userId: string | number, linkType: ClickLinkType, sourceEmail: string): string {
  const payload = Buffer.from(JSON.stringify({ userId: String(userId), linkType, sourceEmail })).toString('base64url');
  const sig = createHmac('sha256', SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

/**
 * Verifies a click-tracking token and returns its payload, or null if invalid/tampered.
 */
export function verifyClickToken(token: string): ClickTokenPayload | null {
  try {
    const dot = token.indexOf('.');
    if (dot === -1) return null;

    const payload = token.slice(0, dot);
    const givenSig = token.slice(dot + 1);

    const expectedSig = createHmac('sha256', SECRET).update(payload).digest('hex');

    const a = Buffer.from(givenSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<ClickTokenPayload>;
    if (!decoded.userId || isNaN(Number(decoded.userId))) return null;
    if (typeof decoded.linkType !== 'string' || !LINK_TYPES.has(decoded.linkType)) return null;
    if (!decoded.sourceEmail) return null;

    return { userId: decoded.userId, linkType: decoded.linkType, sourceEmail: decoded.sourceEmail };
  } catch {
    return null;
  }
}
