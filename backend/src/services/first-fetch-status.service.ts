import { esfAccountRepository, type EsfUserRow } from '../repositories/esf-account.repository.js';
import { getFetchState } from './first-analysis-email.service.js';
import { firstFetchState, type FirstFetch } from '../utils/first-fetch.util.js';

/**
 * Whether an account's first Amazon fetch is far enough along to open Bid Bison (utils/first-fetch.util.ts).
 * Only accounts billed by eStore Factory are held back; every other account is ready. A tenant that cannot be read
 * counts as still loading: nothing unlocks by mistake, and the next check asks again.
 */
async function forUser(user: Pick<EsfUserRow, 'db_name' | 'billing_owner'>): Promise<FirstFetch> {
  if (user.billing_owner !== 'esf') return { state: 'ready', done: 0, total: 0 };
  if (!user.db_name) return { state: 'loading', done: 0, total: 0 };
  return firstFetchState(await getFetchState(user.db_name));
}

/** For eStore Factory: null when no account has this sfUserId. */
async function forSfUser(sfUserId: string): Promise<FirstFetch | null> {
  const user = await esfAccountRepository.findBySfUserId(sfUserId);
  return user ? forUser(user) : null;
}

export const firstFetchStatusService = { forUser, forSfUser };
