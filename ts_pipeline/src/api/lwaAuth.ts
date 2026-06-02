import axios from 'axios';
import { logger } from '../utils/logger';

const LWA_URL = 'https://api.amazon.com/auth/o2/token';

interface TokenEntry {
  token: string;
  expiresAt: number;
}

// cached per clientId
const tokenCache = new Map<string, TokenEntry>();

export async function getLwaToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string,
): Promise<string> {
  const cacheKey = `${clientId}:${refreshToken.slice(-16)}`;
  const cached = tokenCache.get(cacheKey);
  // refresh if missing or expires within 5 minutes
  if (cached && cached.expiresAt - Date.now() > 5 * 60 * 1000) {
    return cached.token;
  }

  const resp = await axios.post<{ access_token: string; expires_in: number }>(
    LWA_URL,
    new URLSearchParams({
      grant_type:    'refresh_token',
      refresh_token: refreshToken,
      client_id:     clientId,
      client_secret: clientSecret,
    }),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15000 },
  );

  const { access_token, expires_in } = resp.data;
  if (!access_token) throw new Error(`LWA token response missing access_token: ${JSON.stringify(resp.data)}`);
  const safeExpiresIn = (typeof expires_in === 'number' && expires_in > 0) ? expires_in : 3600;
  tokenCache.set(cacheKey, {
    token:     access_token,
    expiresAt: Date.now() + safeExpiresIn * 1000,
  });

  logger.debug('LWA token refreshed', { action: 'lwa_refresh', clientId });
  return access_token;
}

export function evictLwaToken(clientId: string, refreshToken: string): void {
  tokenCache.delete(`${clientId}:${refreshToken.slice(-16)}`);
}
