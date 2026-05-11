import { createHash, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcrypt';

const SALT_ROUNDS = 10;
const MD5_HASH_RE = /^[a-f0-9]{32}$/i;

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, SALT_ROUNDS);
}

export async function comparePassword(plain: string, hashed: string): Promise<boolean> {
  if (MD5_HASH_RE.test(hashed)) {
    const legacyHash = createHash('md5').update(plain).digest('hex');
    return timingSafeEqual(Buffer.from(legacyHash), Buffer.from(hashed.toLowerCase()));
  }

  return bcrypt.compare(plain, hashed);
}
