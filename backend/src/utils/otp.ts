import { randomInt } from 'node:crypto';
import { comparePassword, hashPassword } from './hash.js';

export const OTP_TTL_SECONDS = 10 * 60;

export function generateOtp(): string {
  return String(randomInt(100000, 1000000));
}

export async function hashOtp(otp: string): Promise<string> {
  return hashPassword(otp);
}

export async function verifyOtp(otp: string, otpHash: string): Promise<boolean> {
  return comparePassword(otp, otpHash);
}
