/**
 * tenant-lookup.repository.ts — the user's tenant DB name, or the standard "re-login"
 * error. Imports only userRepository, so any service can use it without a cycle.
 */
import { userRepository } from './user.repository.js';

/**
 * The tenant DB name of `userId`. Throws `Error('User database not configured. Please
 * re-login.')` when the user is unknown or has no tenant DB yet.
 */
export async function requireTenantDbName(userId: string): Promise<string> {
  const user = await userRepository.findById(userId);
  if (!user?.db_name) throw new Error('User database not configured. Please re-login.');
  return user.db_name;
}
