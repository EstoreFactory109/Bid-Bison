/**
 * A small Selling Partner API client for the backend: one seller's SP-API session (LWA access
 * token, the regional host, the seller's own id) and one request at a time. SP-API needs no AWS
 * signature since Oct 2023, so the LWA token is enough (the product-image sync calls it the same
 * way). The report pipeline has its own signed client in ts_pipeline.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from './tenant-db.js';
import { lwaRefresh } from '../utils/lwa-refresh.util.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';

/** SP-API host for an AWS region name ('us-east-1' NA, 'eu-west-1' EU, 'us-west-2' FE). */
export function spApiHostFor(regionName: string | null | undefined): string {
  const r = String(regionName ?? '').toLowerCase();
  if (r.startsWith('eu-')) return 'sellingpartnerapi-eu.amazon.com';
  if (r === 'us-west-2') return 'sellingpartnerapi-fe.amazon.com';
  return 'sellingpartnerapi-na.amazon.com';
}

export interface SpApiSession {
  accessToken: string;
  host: string;
  /** The seller's own id (`selling_partner_id` from the authorization); null when not stored. */
  sellerId: string | null;
}

export interface SpApiAnswer<T> {
  status: number;
  data: T | null;
  /** Requests per second Amazon allows for this operation (x-amzn-RateLimit-Limit), when sent. */
  rateLimit: number | null;
  /** Seconds Amazon asks to wait (Retry-After on a 429), when sent. */
  retryAfter: number | null;
}

/**
 * The seller's SP-API session for one marketplace, or null when it has no live SP-API
 * connection there. Throws when the token refresh fails (a revoked or broken connection).
 */
export async function openSpApiSession(dbName: string, marketplaceId: string): Promise<SpApiSession | null> {
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT credential_details FROM user_credentials
      WHERE credential_type = 'SP-API' AND marketplace_id = ? AND status = 1 AND deleted_at IS NULL
      ORDER BY id DESC LIMIT 1`,
    [marketplaceId],
  );
  const raw = rows[0]?.['credential_details'];
  if (!raw) return null;
  let d: Record<string, unknown>;
  try { d = typeof raw === 'string' ? JSON.parse(raw) as Record<string, unknown> : raw as Record<string, unknown>; } catch { return null; }
  if (!d['refresh_token'] || !d['client_id'] || !d['client_secret']) return null;
  const token = await lwaRefresh(
    { refresh_token: String(d['refresh_token']), client_id: String(d['client_id']), client_secret: String(d['client_secret']) },
    { label: 'SP-API token refresh' },
  );
  if (!token.access_token) throw new Error('SP-API token refresh gave no access token');
  // The marketplace's own region decides the host; the credential's stored region is the fallback.
  const region = getMarketplaceById(marketplaceId)?.region_name ?? (d['region'] ? String(d['region']) : null);
  return {
    accessToken: token.access_token,
    host: spApiHostFor(region),
    sellerId: d['selling_partner_id'] ? String(d['selling_partner_id']) : null,
  };
}

const numOrNull = (v: string | null): number | null => {
  const n = v == null ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** One SP-API request. Never throws for an HTTP answer (the status says it); throws on a network error. */
export async function spApiCall<T>(
  s: SpApiSession, method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 30_000,
): Promise<SpApiAnswer<T>> {
  const resp = await fetch(`https://${s.host}${path}`, {
    method,
    headers: { 'x-amz-access-token': s.accessToken, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await resp.json().catch(() => null) as T | null;
  return {
    status: resp.status,
    data,
    rateLimit: numOrNull(resp.headers.get('x-amzn-RateLimit-Limit')),
    retryAfter: numOrNull(resp.headers.get('retry-after')),
  };
}
