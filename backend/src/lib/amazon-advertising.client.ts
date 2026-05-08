import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from './tenant-db.js';
import type {
  AdCredential,
  CampaignUpdatePayload,
  KeywordBidUpdatePayload,
  TargetBidUpdatePayload,
  AdApiUpdateResponse,
  CreateKeywordItem,
  CreateNegativeKeywordItem,
  ProductTargetItem,
  CategoryTargetItem,
} from '../types/advertising.types.js';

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

  // ── Mutation helpers ────────────────────────────────────────────────────────

  async updateCampaign(payload: CampaignUpdatePayload): Promise<AdApiUpdateResponse[]> {
    return this.put<AdApiUpdateResponse[]>('/v2/sp/campaigns', [payload]);
  }

  async pauseCampaign(campaignId: string): Promise<AdApiUpdateResponse[]> {
    return this.updateCampaign({ campaignId, state: 'PAUSED' });
  }

  async enableCampaign(campaignId: string): Promise<AdApiUpdateResponse[]> {
    return this.updateCampaign({ campaignId, state: 'ENABLED' });
  }

  async updateKeywordBid(payload: KeywordBidUpdatePayload): Promise<AdApiUpdateResponse[]> {
    return this.put<AdApiUpdateResponse[]>('/v2/sp/keywords', [payload]);
  }

  async updateTargetBid(payload: TargetBidUpdatePayload): Promise<AdApiUpdateResponse[]> {
    return this.put<AdApiUpdateResponse[]>('/v2/sp/targets', [payload]);
  }

  async updateCampaignBudget(campaignId: string, budget: number, budgetType = 'DAILY'): Promise<AdApiUpdateResponse[]> {
    return this.updateCampaign({
      campaignId,
      budget: { budgetType, budget },
    });
  }

  // ── Wave 8: Campaign / Ad-group creation & bulk mutation ───────────────────

  async createCampaign(payload: Record<string, unknown>): Promise<AdApiUpdateResponse[]> {
    return this.post<AdApiUpdateResponse[]>('/v2/sp/campaigns', [payload]);
  }

  async bulkUpdateCampaigns(payloads: CampaignUpdatePayload[]): Promise<AdApiUpdateResponse[]> {
    return this.put<AdApiUpdateResponse[]>('/v2/sp/campaigns', payloads);
  }

  async updateAdGroup(payload: Record<string, unknown>): Promise<AdApiUpdateResponse[]> {
    return this.put<AdApiUpdateResponse[]>('/v2/sp/adGroups', [payload]);
  }

  // ── Keyword mutation ────────────────────────────────────────────────────────

  async createKeywords(keywords: CreateKeywordItem[]): Promise<AdApiUpdateResponse[]> {
    const body = keywords.map(k => ({
      campaignId:  k.campaign_id,
      adGroupId:   k.ad_group_id,
      keywordText: k.keyword_text,
      matchType:   k.match_type,
      bid:         k.bid ?? 0.02,
      state:       k.state ?? 'ENABLED',
    }));
    return this.post<AdApiUpdateResponse[]>('/v2/sp/keywords', body);
  }

  async createNegativeKeywords(negKeywords: CreateNegativeKeywordItem[]): Promise<AdApiUpdateResponse[]> {
    const body = negKeywords.map(k => ({
      campaignId:  k.campaign_id,
      adGroupId:   k.ad_group_id,
      keywordText: k.keyword_text,
      matchType:   k.match_type ?? 'NEGATIVE_EXACT',
    }));
    return this.post<AdApiUpdateResponse[]>('/v2/sp/negativeKeywords', body);
  }

  async bulkUpdateKeywordBids(updates: KeywordBidUpdatePayload[]): Promise<AdApiUpdateResponse[]> {
    return this.put<AdApiUpdateResponse[]>('/v2/sp/keywords', updates);
  }

  // ── Product / category targeting ────────────────────────────────────────────

  async createProductTargets(targets: ProductTargetItem[]): Promise<AdApiUpdateResponse[]> {
    const body = targets.map(t => ({
      campaignId: t.campaign_id,
      adGroupId:  t.ad_group_id,
      state:      t.state ?? 'ENABLED',
      bid:        t.bid ?? 0.02,
      expression: [{ type: t.expression_type, value: t.value }],
      expressionType: 'MANUAL',
    }));
    return this.post<AdApiUpdateResponse[]>('/v2/sp/targets', body);
  }

  async createCategoryTargets(targets: CategoryTargetItem[]): Promise<AdApiUpdateResponse[]> {
    const body = targets.map(t => ({
      campaignId: t.campaign_id,
      adGroupId:  t.ad_group_id,
      state:      t.state ?? 'ENABLED',
      bid:        t.bid ?? 0.02,
      expression: [{ type: 'asinCategorySameAs', value: t.category_id }],
      expressionType: 'MANUAL',
    }));
    return this.post<AdApiUpdateResponse[]>('/v2/sp/targets', body);
  }

  // ── Placement ───────────────────────────────────────────────────────────────

  async getCampaignBidding(campaignId: string): Promise<Record<string, unknown>> {
    return this.get<Record<string, unknown>>(`/v2/sp/campaigns/${campaignId}`);
  }

  async updateCampaignBidding(
    campaignId: string,
    adjustments: Array<{ predicate: string; percentage: number }>,
  ): Promise<AdApiUpdateResponse[]> {
    return this.put<AdApiUpdateResponse[]>('/v2/sp/campaigns', [{
      campaignId,
      bidding: { adjustments },
    }]);
  }

  // ── Bid suggestions ─────────────────────────────────────────────────────────

  async getBidSuggestions(
    adGroupId: string,
    targets: Array<{ type: string; value?: string }>,
  ): Promise<Record<string, unknown>> {
    return this.post<Record<string, unknown>>('/v2/sp/targets/bidRecommendations', {
      adGroupId,
      targetingExpressions: targets,
    });
  }

  async getKeywordBidSuggestions(
    adGroupId: string,
    keywords: Array<{ keyword: string; matchType: string }>,
  ): Promise<Record<string, unknown>> {
    return this.post<Record<string, unknown>>('/v2/sp/keywords/bidRecommendations', {
      adGroupId,
      keywords,
    });
  }
}
