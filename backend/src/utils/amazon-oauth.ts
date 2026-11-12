import { MARKETPLACE_LIST } from './marketplace.data.js';

const LWA_TOKEN_URL = 'https://api.amazon.com/auth/o2/token';

const AD_API_BASE: Record<string, string> = {
  na: 'https://advertising-api.amazon.com',
  eu: 'https://advertising-api-eu.amazon.com',
  fe: 'https://advertising-api-fe.amazon.com',
};

export interface LwaTokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
}

export function getAdvertisingRegion(marketplaceId: string): string {
  const m = MARKETPLACE_LIST.find(x => x.id === marketplaceId);
  if (!m) return 'na';
  if (m.region_name === 'eu-west-1') return 'eu';
  if (m.region_name === 'us-west-2') return 'fe';
  return 'na';
}

export async function exchangeCodeForTokens(
  code: string,
  redirectUri: string,
  clientId: string,
  clientSecret: string,
): Promise<LwaTokenResponse> {
  const body = new URLSearchParams({
    grant_type:    'authorization_code',
    code,
    redirect_uri:  redirectUri,
    client_id:     clientId,
    client_secret: clientSecret,
  });

  const res = await fetch(LWA_TOKEN_URL, {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body:    body.toString(),
    signal:  AbortSignal.timeout(30_000),
  });

  // Amazon answers some failures with an HTML page: read it as text first so the seller
  // gets the LWA error below, not a JSON parse error.
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try { data = JSON.parse(text) as Record<string, unknown>; } catch { /* not JSON */ }

  if (!res.ok || !data['refresh_token']) {
    const error = (data['error'] as string) ?? 'unknown_error';
    const desc  = (data['error_description'] as string) ?? '';
    throw new Error(`Amazon LWA error: ${error} - ${desc}`);
  }

  return data as unknown as LwaTokenResponse;
}

export async function listAdvertisingProfiles(
  accessToken: string,
  clientId: string,
  region: string,
): Promise<unknown[]> {
  const base = AD_API_BASE[region] ?? AD_API_BASE['na']!;
  const res = await fetch(`${base}/v2/profiles`, {
    headers: {
      'Authorization':                  `Bearer ${accessToken}`,
      'Amazon-Advertising-API-ClientId': clientId,
      'Content-Type':                   'application/json',
    },
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    throw new Error(`Failed to list advertising profiles: HTTP ${res.status}`);
  }

  return res.json() as Promise<unknown[]>;
}
