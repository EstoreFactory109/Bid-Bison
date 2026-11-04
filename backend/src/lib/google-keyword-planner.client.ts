/**
 * Google Keyword Planner through the Google Ads API (REST): GenerateKeywordHistoricalMetrics
 * (search volume of keywords we already have, up to 10,000 a request) and
 * GenerateKeywordIdeas (new keywords from up to 20 seeds).
 *
 * Credentials: utils/google-keywords.util.ts googleAdsConfigFrom (one JSON variable or the
 * GOOGLE_ADS_* variables). Unset = off, and keyword research runs on Amazon data alone.
 * The developer token needs Basic access: Explorer access cannot use the planning services.
 *
 * Requests go one at a time, at most one a second (Google meters the planning services by
 * requests per second); 429 / RESOURCE_EXHAUSTED and 5xx are retried with backoff and jitter,
 * 3 attempts. A refused request throws GoogleAdsError with Google's message.
 */
import { googleAdsConfigFrom, type GoogleAdsConfig } from '../utils/google-keywords.util.js';
import { logger } from '../utils/logger.js';

const MIN_GAP_MS = 1_100;
const ATTEMPTS = 3;
const TIMEOUT_MS = 30_000;

export class GoogleAdsError extends Error {
  constructor(message: string, readonly status: number, readonly retryable: boolean) { super(message); }
}

type Fetch = typeof fetch;

export class GoogleKeywordPlannerClient {
  private token: { value: string; until: number } | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private lastAt = 0;

  /** Read from the environment on first use (not at import, before the env is loaded). */
  private resolved: GoogleAdsConfig | null | undefined;

  constructor(
    cfg?: GoogleAdsConfig | null,
    private readonly http: Fetch = fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) { this.resolved = cfg; }

  private get cfg(): GoogleAdsConfig | null {
    if (this.resolved === undefined) this.resolved = googleAdsConfigFrom(process.env);
    return this.resolved;
  }

  isConfigured(): boolean { return this.cfg !== null; }

  private async accessToken(): Promise<string> {
    const cfg = this.cfg!;
    if (this.token && Date.now() < this.token.until) return this.token.value;
    const res = await this.http('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: cfg.refreshToken }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok || typeof body['access_token'] !== 'string') {
      throw new GoogleAdsError(`Google sign-in failed: ${String(body['error_description'] ?? body['error'] ?? res.status)}`, res.status, res.status >= 500);
    }
    this.token = { value: body['access_token'], until: Date.now() + (Number(body['expires_in'] ?? 3600) - 120) * 1000 };
    return this.token.value;
  }

  /** One request at a time, MIN_GAP_MS apart, across every caller in this process. */
  private paced<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      const wait = this.lastAt + MIN_GAP_MS - Date.now();
      if (wait > 0) await this.sleep(wait);
      this.lastAt = Date.now();
      return fn();
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async post(method: 'generateKeywordHistoricalMetrics' | 'generateKeywordIdeas', body: Record<string, unknown>): Promise<unknown> {
    if (!this.cfg) throw new GoogleAdsError('Google Keyword Planner is not connected.', 0, false);
    const cfg = this.cfg;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.paced(async () => {
          const token = await this.accessToken();
          const res = await this.http(`https://googleads.googleapis.com/${cfg.apiVersion}/customers/${cfg.customerId}:${method}`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'developer-token': cfg.developerToken,
              ...(cfg.loginCustomerId ? { 'login-customer-id': cfg.loginCustomerId } : {}),
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
          const text = await res.text();
          if (res.ok) return text ? JSON.parse(text) : {};
          if (res.status === 401) this.token = null;
          let message = text.slice(0, 300);
          try {
            const e = (JSON.parse(text) as { error?: { message?: string; status?: string } }).error;
            if (e?.message) message = `${e.status ?? res.status}: ${e.message}`;
          } catch { /* keep the raw text */ }
          const retryable = res.status === 429 || res.status >= 500 || /RESOURCE_(TEMPORARILY_)?EXHAUSTED/.test(text);
          throw new GoogleAdsError(`Google Ads ${method} refused (${res.status}) ${message}`, res.status, retryable);
        });
      } catch (err) {
        const retryable = err instanceof GoogleAdsError ? err.retryable : true;
        if (!retryable || attempt >= ATTEMPTS) throw err;
        const delay = Math.min(30_000, 2_000 * 2 ** (attempt - 1)) * (1 + Math.random() * 0.3);
        logger.warn(`google-keywords: ${method} attempt ${attempt} failed, retrying in ${Math.round(delay / 1000)} s: ${(err as Error).message}`);
        await this.sleep(delay);
      }
    }
  }

  private target(geo: number, lang: number) {
    return { geoTargetConstants: [`geoTargetConstants/${geo}`], language: `languageConstants/${lang}`, keywordPlanNetwork: 'GOOGLE_SEARCH' };
  }

  /** Search volume and the last 12 months for keywords we already have (at most 10,000). */
  historicalMetrics(keywords: string[], geo: number, lang: number): Promise<unknown> {
    return this.post('generateKeywordHistoricalMetrics', { keywords: keywords.slice(0, 10_000), ...this.target(geo, lang) });
  }

  /** New keyword ideas from up to 20 seeds. */
  keywordIdeas(seeds: string[], geo: number, lang: number, pageSize = 500): Promise<unknown> {
    return this.post('generateKeywordIdeas', {
      keywordSeed: { keywords: seeds.slice(0, 20) }, ...this.target(geo, lang), includeAdultKeywords: false, pageSize,
    });
  }
}

export const googleKeywordPlanner = new GoogleKeywordPlannerClient();
