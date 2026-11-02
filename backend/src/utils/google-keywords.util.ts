/**
 * Google Keyword Planner (Google Ads API, KeywordPlanIdeaService) for keyword research: where
 * to ask (country and language per Amazon marketplace), how to read its answers, and the
 * seeds for new ideas. Google's figures are GOOGLE searches, not Amazon searches: they show
 * demand and its trend, never a bid. Pure, for the tests.
 */

/** Google geo target constant (2000 + ISO 3166 numeric) and language constant per marketplace. */
export const GOOGLE_TARGET: Record<string, { geo: number; lang: number }> = {
  ATVPDKIKX0DER: { geo: 2840, lang: 1000 },  // USA, English
  A2EUQ1WTGCTBG2: { geo: 2124, lang: 1000 }, // Canada, English
  A1AM78C64UM0Y8: { geo: 2484, lang: 1003 }, // Mexico, Spanish
  A2Q3Y263D00KWC: { geo: 2076, lang: 1014 }, // Brazil, Portuguese
  A1F83G8C2ARO7P: { geo: 2826, lang: 1000 }, // United Kingdom, English
  A1PA6795UKMFR9: { geo: 2276, lang: 1001 }, // Germany, German
  A13V1IB3VIYZZH: { geo: 2250, lang: 1002 }, // France, French
  A1RKKUPIHCS9HS: { geo: 2724, lang: 1003 }, // Spain, Spanish
  APJ6JRA9NG5V4: { geo: 2380, lang: 1004 },  // Italy, Italian
  A1805IZSGTT6HS: { geo: 2528, lang: 1010 }, // Netherlands, Dutch
  AMEN7PMS3EDWL: { geo: 2056, lang: 1002 },  // Belgium, French
  A2NODRKZP88ZB9: { geo: 2752, lang: 1015 }, // Sweden, Swedish
  A1C3SOZRARQ6R3: { geo: 2616, lang: 1030 }, // Poland, Polish
  A33AVAJ2PDY3EV: { geo: 2792, lang: 1037 }, // Turkey, Turkish
  A21TJRUUN4KGV: { geo: 2356, lang: 1000 },  // India, English
  A2VIGQ35RCS4UG: { geo: 2784, lang: 1000 }, // United Arab Emirates, English
  A17E79C6D8DWNP: { geo: 2682, lang: 1000 }, // Saudi Arabia, English
  ARBP9OOSHTCHU: { geo: 2818, lang: 1000 },  // Egypt, English
  AE08WJ6YKNBMC: { geo: 2710, lang: 1000 },  // South Africa, English
  A19VAU5U5O7RUS: { geo: 2702, lang: 1000 }, // Singapore, English
  A39IBJ37TRP1C6: { geo: 2036, lang: 1000 }, // Australia, English
  A1VC38T7YXB528: { geo: 2392, lang: 1005 }, // Japan, Japanese
};

export const targetFor = (marketplaceId: string): { geo: number; lang: number } | null => GOOGLE_TARGET[marketplaceId] ?? null;

/** Google keyword text limits: at most 10 words and 80 characters. */
export const isGoogleKeyword = (k: string): boolean => !!k && k.length <= 80 && k.split(' ').length <= 10;

/** Per request: GenerateKeywordHistoricalMetrics takes up to 10,000 keywords, ideas up to 20 seeds. */
export const MAX_METRIC_KEYWORDS = 10_000;
export const MAX_SEEDS = 20;

const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

export interface GoogleMetrics { volume: number | null; trend_pct: number | null; competition: string | null }

/**
 * Trend: the last 3 months against the 3 before, in percent; null without 6 months of
 * figures or with no searches in the earlier three.
 */
export function trendOf(monthly: unknown): number | null {
  const rows = (Array.isArray(monthly) ? monthly : []) as Array<Record<string, unknown>>;
  const points = rows
    .map((r) => {
      const y = Number(r['year']);
      const mRaw = r['month'];
      const m = typeof mRaw === 'number' ? mRaw : MONTHS.indexOf(String(mRaw ?? '').toUpperCase()) + 1;
      const v = Number(r['monthlySearches'] ?? r['monthly_searches']);
      return Number.isFinite(y) && m >= 1 && m <= 12 && Number.isFinite(v) ? { at: y * 12 + m, v } : null;
    })
    .filter((p): p is { at: number; v: number } => !!p)
    .sort((a, b) => a.at - b.at);
  if (points.length < 6) return null;
  const last = points.slice(-3).reduce((s, p) => s + p.v, 0);
  const prev = points.slice(-6, -3).reduce((s, p) => s + p.v, 0);
  if (prev <= 0) return null;
  return Math.round(((last - prev) / prev) * 1000) / 10;
}

/** One keyword's metrics from a historical-metrics result or a keyword idea. */
export function metricsOf(m: unknown): GoogleMetrics {
  const r = (m ?? {}) as Record<string, unknown>;
  const v = r['avgMonthlySearches'] ?? r['avg_monthly_searches'];
  const volume = v == null || v === '' ? null : Number(v);
  return {
    volume: Number.isFinite(volume) ? Math.max(0, Math.round(volume as number)) : null,
    trend_pct: trendOf(r['monthlySearchVolumes'] ?? r['monthly_search_volumes']),
    competition: typeof r['competition'] === 'string' ? (r['competition'] as string) : null,
  };
}

/**
 * GenerateKeywordHistoricalMetrics results by keyword. Google merges close variants ("car" and
 * "cars") into one result; every variant it names gets the same figures.
 */
export function readHistorical(raw: unknown, normalize: (s: string) => string): Map<string, GoogleMetrics> {
  const out = new Map<string, GoogleMetrics>();
  const results = ((raw as Record<string, unknown> | null)?.['results'] ?? []) as Array<Record<string, unknown>>;
  for (const r of Array.isArray(results) ? results : []) {
    const metrics = metricsOf(r['keywordMetrics']);
    const names = [r['text'], ...((r['closeVariants'] as unknown[] | undefined) ?? [])].map((t) => normalize(String(t ?? ''))).filter(Boolean);
    for (const n of names) if (!out.has(n)) out.set(n, metrics);
  }
  return out;
}

/** GenerateKeywordIdeas results: text with metrics, the most searched first. */
export function readIdeas(raw: unknown, normalize: (s: string) => string): Array<{ keyword: string } & GoogleMetrics> {
  const results = ((raw as Record<string, unknown> | null)?.['results'] ?? []) as Array<Record<string, unknown>>;
  const seen = new Set<string>();
  const out: Array<{ keyword: string } & GoogleMetrics> = [];
  for (const r of Array.isArray(results) ? results : []) {
    const k = normalize(String(r['text'] ?? ''));
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push({ keyword: k, ...metricsOf(r['keywordIdeaMetrics']) });
  }
  return out.sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1));
}

/**
 * Seeds for new ideas: the best Amazon keywords and proven search terms first (they describe
 * the product as shoppers do), topped up with short phrases from the titles. At most 20.
 */
export function seedsFor(preferred: string[], titles: string[], titleTokens: (t: string) => string[]): string[] {
  const seeds: string[] = [];
  const add = (s: string) => {
    const k = s.trim().toLowerCase();
    if (k && isGoogleKeyword(k) && !seeds.includes(k) && seeds.length < MAX_SEEDS) seeds.push(k);
  };
  for (const p of preferred) add(p);
  for (const t of titles) {
    const words = titleTokens(t);
    if (words.length >= 2) add(words.slice(0, 3).join(' '));
    if (words.length >= 4) add(words.slice(2, 5).join(' '));
  }
  return seeds;
}

export interface GoogleAdsConfig {
  developerToken: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  customerId: string;
  loginCustomerId: string | null;
  apiVersion: string;
}

const digits = (v: unknown) => String(v ?? '').replace(/[^0-9]/g, '');

/**
 * The Google Ads credentials: one JSON variable GOOGLE_KEYWORD_PLANNER_API
 * ({ developer_token, client_id, client_secret, refresh_token, customer_id, login_customer_id?,
 * api_version? }), or the separate GOOGLE_ADS_* variables. Null when anything required is missing.
 */
export function googleAdsConfigFrom(env: Record<string, string | undefined>): GoogleAdsConfig | null {
  let j: Record<string, unknown> = {};
  const raw = env['GOOGLE_KEYWORD_PLANNER_API'];
  if (raw && raw.trim().startsWith('{')) {
    try { j = JSON.parse(raw) as Record<string, unknown>; } catch { j = {}; }
  }
  const pick = (jsonKey: string, envKey: string) => String(j[jsonKey] ?? env[envKey] ?? '').trim();
  const cfg = {
    developerToken: pick('developer_token', 'GOOGLE_ADS_DEVELOPER_TOKEN'),
    clientId: pick('client_id', 'GOOGLE_ADS_CLIENT_ID'),
    clientSecret: pick('client_secret', 'GOOGLE_ADS_CLIENT_SECRET'),
    refreshToken: pick('refresh_token', 'GOOGLE_ADS_REFRESH_TOKEN'),
    customerId: digits(pick('customer_id', 'GOOGLE_ADS_CUSTOMER_ID')),
    loginCustomerId: digits(pick('login_customer_id', 'GOOGLE_ADS_LOGIN_CUSTOMER_ID')) || null,
    apiVersion: pick('api_version', 'GOOGLE_ADS_API_VERSION') || 'v26',
  };
  if (!cfg.developerToken || !cfg.clientId || !cfg.clientSecret || !cfg.refreshToken || cfg.customerId.length !== 10) return null;
  return cfg;
}
