/**
 * Saved state of the Add / Reconnect Amazon account flow. It lives in localStorage so it
 * survives the round trip to Amazon (and a seller who leaves half way and comes back);
 * the OAuth callbacks (setting/lib/sp-api.tsx, ads-api.tsx) write the connected flags and
 * profiles, and a refusal message they could not show for long.
 */

export type CredentialKind = 'SP-API' | 'Advertising-API';

/** One connection being re-authorised: only that half, only that marketplace (and profile). */
export interface ReconnectTarget {
  kind: CredentialKind;
  marketplace_id: string;
  marketplace_name: string;
  /** Advertising: the profile that must be chosen again. */
  profile_id?: string;
  /** The seller / brand name shown in Settings, to say which account to sign in with. */
  account_name?: string;
  started_at: number;
}

export const ADD_ACCOUNT_KEYS = [
  'add_account_current_step',
  'add_account_marketplace',
  'add_account_marketplace_name',
  'add_account_sp_connected',
  'add_account_ads_connected',
  'add_account_profiles',
  'add_account_oauth_in_progress',
  'add_account_reconnect',
];

/** sessionStorage: a callback's refusal, shown on the flow page after it navigates back. */
export const ADD_ACCOUNT_ERROR_KEY = 'add_account_error';

// A reconnect abandoned a day ago is not what the seller means when they open the page again.
const RECONNECT_TTL_MS = 24 * 60 * 60 * 1000;

export function clearAddAccountState(): void {
  ADD_ACCOUNT_KEYS.forEach((k) => localStorage.removeItem(k));
  sessionStorage.removeItem('add_account_oauth_in_progress');
  sessionStorage.removeItem(ADD_ACCOUNT_ERROR_KEY);
}

/** Starts a reconnect of one connection: fresh state, marketplace chosen, the right step open. */
export function startReconnect(target: Omit<ReconnectTarget, 'started_at'>): void {
  clearAddAccountState();
  localStorage.setItem('add_account_reconnect', JSON.stringify({ ...target, started_at: Date.now() }));
  localStorage.setItem('add_account_marketplace', target.marketplace_id);
  localStorage.setItem('add_account_marketplace_name', target.marketplace_name);
  localStorage.setItem('add_account_current_step', target.kind === 'SP-API' ? '1' : '2');
}

/** The reconnect in progress, or null (none, unreadable or expired). */
export function readReconnect(): ReconnectTarget | null {
  try {
    const t = JSON.parse(localStorage.getItem('add_account_reconnect') || 'null') as ReconnectTarget | null;
    if (!t?.kind || !t.marketplace_id) return null;
    if (!(Date.now() - Number(t.started_at) < RECONNECT_TTL_MS)) {
      clearAddAccountState();
      return null;
    }
    return t;
  } catch {
    return null;
  }
}

/** Profiles saved by the Ads OAuth callback. A corrupt value reads as no profiles instead of crashing the page. */
export function readAddAccountProfiles(): any[] {
  try {
    const parsed = JSON.parse(localStorage.getItem('add_account_profiles') || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Called by an OAuth callback that is sending the seller back to the flow after a refusal. */
export function rememberAddAccountError(dest: string, msg: string | undefined): void {
  if (dest === '/add-amazon-account' && msg) sessionStorage.setItem(ADD_ACCOUNT_ERROR_KEY, msg);
}
