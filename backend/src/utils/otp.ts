import { randomInt } from 'node:crypto';

export const OTP_TTL_SECONDS = 10 * 60;

export function generateOtp(): string {
  return String(randomInt(100000, 1000000));
}

/** Parse user-entered OTP to integer for comparison with `users.verification_code`. */
export function parseOtpToInt(otp: string): number | null {
  const trimmed = otp.replace(/\s/g, '');
  const n = Number.parseInt(trimmed, 10);
  return Number.isFinite(n) ? n : null;
}

export function otpMatchesStored(otp: string, stored: number | null | undefined): boolean {
  if (stored === null || stored === undefined) return false;
  const n = parseOtpToInt(otp);
  return n !== null && n === stored;
}
