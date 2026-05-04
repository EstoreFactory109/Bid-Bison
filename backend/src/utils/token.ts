import { randomBytes, createHash } from 'node:crypto';

export function generateVerificationCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

export function generateResetToken(): string {
  return randomBytes(32).toString('hex');
}

/** SHA-256 of a high-entropy token (reset tokens only — not for passwords). */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
