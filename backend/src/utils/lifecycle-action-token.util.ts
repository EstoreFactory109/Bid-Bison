import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Signed one-click links for the cancel flow (spec flow 4): "confirm my
 * cancellation" and "the reason I left". They must work with no login, so the
 * token is the credential.
 *
 * Each token names the user, the flow run it was issued for (the run's
 * entered_at) and the one action it performs, so a link from an old
 * cancellation cannot act on a newer one, and a "price" link cannot be edited
 * into a "results" one. Same secret as the unsubscribe and click-tracking tokens.
 */

const SECRET = process.env['UNSUBSCRIBE_SECRET'] ?? process.env['JWT_SECRET'] ?? 'unsub-fallback-secret';

export interface LifecycleActionPayload {
  userId: number;
  /** lifecycle_flow_state.entered_at of the run the link belongs to. */
  run: number;
  /** 'confirm', or 'reason:<key>'. */
  action: string;
}

const sign = (payload: string) => createHmac('sha256', SECRET).update(`lifecycle-action:${payload}`).digest('hex');

export function generateActionToken(p: LifecycleActionPayload): string {
  const payload = Buffer.from(JSON.stringify({ u: p.userId, r: p.run, a: p.action })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function verifyActionToken(token: string): LifecycleActionPayload | null {
  try {
    const dot = token.indexOf('.');
    if (dot === -1) return null;
    const payload = token.slice(0, dot);
    const given = Buffer.from(token.slice(dot + 1), 'utf8');
    const expected = Buffer.from(sign(payload), 'utf8');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

    const d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { u?: unknown; r?: unknown; a?: unknown };
    const userId = Number(d.u);
    const run = Number(d.r);
    if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(run) || run <= 0) return null;
    if (typeof d.a !== 'string' || !d.a) return null;
    return { userId, run, action: d.a };
  } catch {
    return null;
  }
}
