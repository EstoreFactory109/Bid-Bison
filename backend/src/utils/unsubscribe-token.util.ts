import { createHmac, timingSafeEqual } from 'crypto';

const SECRET = process.env['UNSUBSCRIBE_SECRET'] ?? process.env['JWT_SECRET'] ?? 'unsub-fallback-secret';

/**
 * Generates a permanent, tamper-proof unsubscribe token for a user.
 * Format: base64url(userId + '.' + HMAC-SHA256(userId, SECRET))
 * No expiry — once in the DB as email_subscribed=0, the link becomes a no-op.
 */
export function generateUnsubscribeToken(userId: string | number): string {
  const id  = String(userId);
  const sig = createHmac('sha256', SECRET).update(id).digest('hex');
  return Buffer.from(`${id}.${sig}`).toString('base64url');
}

/**
 * Verifies an unsubscribe token and returns the userId string, or null if invalid.
 */
export function verifyUnsubscribeToken(token: string): string | null {
  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    const dot = decoded.indexOf('.');
    if (dot === -1) return null;

    const id       = decoded.slice(0, dot);
    const givenSig = decoded.slice(dot + 1);

    if (!id || isNaN(Number(id))) return null;

    const expectedSig = createHmac('sha256', SECRET).update(id).digest('hex');

    // Constant-time comparison to prevent timing attacks
    const a = Buffer.from(givenSig,    'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

    return id;
  } catch {
    return null;
  }
}
