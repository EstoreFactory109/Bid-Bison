import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from './tenant-db.js';
import type { AdCredential } from '../types/advertising.types.js';

const LWA_TOKEN_URL = 'https://api.amazon.com/auth/o2/token';

const AD_API_BASE: Record<string, string> = {
  na: 'https://advertising-api.amazon.com',
  eu: 'https://advertising-api-eu.amazon.com',
  fe: 'https://advertising-api-fe.amazon.com',
};

export class AmazonAdvertisingClient {
  constructor(
    private readonly dbName: string,
    private readonly marketplaceId: string,
  ) {}

  async getCredential(): Promise<AdCredential> {
    const pool = getTenantPool(this.dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT credential_details FROM user_credentials
       WHERE status = 1 AND credential_type = 'Advertising-API' AND marketplace_id = ?
       LIMIT 1`,
      [this.marketplaceId],
    );
    if (!rows.length) {
      throw new Error('Advertising credential not found. Please connect advertising first.');
    }
    return JSON.parse(rows[0]['credential_details'] as string) as AdCredential;
  }

  private async resolveToken(cred: AdCredential): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (cred.access_token_expiry && now < cred.access_token_expiry) {
      return cred.access_token;
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: cred.refresh_token,
      client_id: cred.client_id,
      client_secret: cred.client_secret,
    });

    const resp = await fetch(LWA_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!resp.ok) {
      throw new Error(`Advertising token refresh failed: HTTP ${resp.status}`);
    }
    const data = await resp.json() as { access_token: string; expires_in?: number };
    const newExpiry = now + (data.expires_in ?? 3600);

    const updatedDetails = JSON.stringify({
      ...cred,
      access_token: data.access_token,
      access_token_expiry: newExpiry,
    });
    const pool = getTenantPool(this.dbName);
    await pool.query(
      `UPDATE user_credentials SET credential_details = ?, updated_at = ?
       WHERE status = 1 AND credential_type = 'Advertising-API' AND marketplace_id = ?`,
      [updatedDetails, now, this.marketplaceId],
    );

    return data.access_token;
  }

  private async headers(cred: AdCredential, contentType = 'application/json'): Promise<Record<string, string>> {
    const token = await this.resolveToken(cred);
    return {
      Authorization: `Bearer ${token}`,
      'Amazon-Advertising-API-ClientId': cred.client_id,
      'Amazon-Advertising-API-Scope': cred.profile_id,
      'Content-Type': contentType,
      Accept: 'application/json',
    };
  }

  private baseUrl(region: string): string {
    return AD_API_BASE[region] ?? AD_API_BASE['na']!;
  }

  async get<T = unknown>(path: string, queryParams?: Record<string, string>): Promise<T> {
    const cred = await this.getCredential();
    const url = new URL(path, this.baseUrl(cred.region ?? 'na'));
    if (queryParams) {
      for (const [k, v] of Object.entries(queryParams)) url.searchParams.set(k, v);
    }
    const resp = await fetch(url.toString(), { method: 'GET', headers: await this.headers(cred) });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Amazon Ads API ${resp.status}: ${text}`);
    }
    return resp.json() as Promise<T>;
  }

  async post<T = unknown>(path: string, body: unknown, contentType?: string): Promise<T> {
    const cred = await this.getCredential();
    const url = new URL(path, this.baseUrl(cred.region ?? 'na'));
    const resp = await fetch(url.toString(), {
      method: 'POST',
      headers: await this.headers(cred, contentType),
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Amazon Ads API ${resp.status}: ${text}`);
    }
    return resp.json() as Promise<T>;
  }

  async put<T = unknown>(path: string, body: unknown): Promise<T> {
    const cred = await this.getCredential();
    const url = new URL(path, this.baseUrl(cred.region ?? 'na'));
    const resp = await fetch(url.toString(), {
      method: 'PUT',
      headers: await this.headers(cred),
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Amazon Ads API ${resp.status}: ${text}`);
    }
    return resp.json() as Promise<T>;
  }
}
