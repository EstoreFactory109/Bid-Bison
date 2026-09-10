import type { SbAdRecord, SbCreativeInput, SbLandingPageInput } from '../types/advertising.types.js';

/**
 * Sponsored Brands creative mapping — the single place that knows how our field names
 * relate to Amazon's SB v4 ad object.
 *
 * Three call sites depend on this agreeing with itself: campaign creation (our shape →
 * Amazon), the campaign sync (Amazon → our shape) and the creative read/edit endpoints
 * (our shape → Amazon → our shape). Keeping the mapping here rather than inline in each
 * means an edit made through the UI round-trips to the same record the sync would write.
 */

/** Headroom under the 65,535-byte TEXT limit of `sb_campaigns_list.creative`. */
const SB_CREATIVE_MAX_BYTES = 60000;

// ── Ad formats ───────────────────────────────────────────────────────────────

/** Amazon's SB v4 adFormat values. */
export const SB_AD_FORMATS = [
  'PRODUCT_COLLECTION',
  'STORE_SPOTLIGHT',
  'VIDEO',
  'BRAND_VIDEO',
] as const;

export type SbAdFormat = (typeof SB_AD_FORMATS)[number];

const AD_FORMAT_ALIASES: Record<string, SbAdFormat> = {
  // What the campaign-creation form stores in `product_store_video`.
  product: 'PRODUCT_COLLECTION',
  store_spotlight: 'STORE_SPOTLIGHT',
  video: 'VIDEO',
  brand_video: 'BRAND_VIDEO',
  // Already-canonical values, so callers can pass either.
  product_collection: 'PRODUCT_COLLECTION',
};

/** Normalize either a form value or an Amazon value to Amazon's adFormat enum. */
export function normalizeAdFormat(value: unknown): SbAdFormat | undefined {
  const key = String(value ?? '').trim().toLowerCase();
  if (!key) return undefined;
  const alias = AD_FORMAT_ALIASES[key];
  if (alias) return alias;
  const upper = key.toUpperCase() as SbAdFormat;
  return SB_AD_FORMATS.includes(upper) ? upper : undefined;
}

// ── Landing pages ────────────────────────────────────────────────────────────

const LANDING_PAGE_TYPES = new Set(['STORE', 'DETAIL_PAGE', 'CUSTOM_URL']);

const LANDING_PAGE_ALIASES: Record<string, string> = {
  // `landing_page_option` from the campaign-creation form.
  store_on_amazon: 'STORE',
  new_landing_page: 'DETAIL_PAGE',
};

export function normalizeLandingPageType(value: unknown): string | undefined {
  const key = String(value ?? '').trim().toLowerCase();
  if (!key) return undefined;
  const alias = LANDING_PAGE_ALIASES[key];
  if (alias) return alias;
  const upper = key.toUpperCase();
  return LANDING_PAGE_TYPES.has(upper) ? upper : undefined;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Coerce anything the callers might hold — a real array, a JSON string read back out of
 * the `creative` TEXT column, a comma-separated list typed into the UI — into a clean
 * string array. Returns undefined (not []) for absent input so `...(x && {})` spreads
 * can tell "not provided" apart from "explicitly empty".
 */
export function toStringList(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  let raw: unknown = value;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith('[')) {
      try { raw = JSON.parse(trimmed); } catch { raw = trimmed.split(','); }
    } else {
      raw = trimmed.split(',');
    }
  }
  if (!Array.isArray(raw)) return undefined;
  const out = raw.map(v => String(v).trim()).filter(Boolean);
  return out.length ? out : undefined;
}

/** Parse a JSON column that may legitimately be null, '' or already-parsed. */
export function parseJsonColumn<T>(value: unknown): T | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'object') return value as T;
  try {
    return JSON.parse(String(value)) as T;
  } catch {
    return undefined;
  }
}

// ── Our shape → Amazon ───────────────────────────────────────────────────────

/**
 * Build the ad's landingPage.
 *
 * Amazon's SB v4 ad landingPage is addressed by CONTENT, not by a label: a `url` sends the
 * shopper to a Store, `asins` generate a product list page. `page_type` is our own field —
 * it is what the wizard's radio buttons produce and what the UI renders — and is
 * deliberately NOT forwarded, both because v4 does not define it on the ad resource and
 * because it is fully derivable from which of the two is present.
 *
 * `fallbackAsins` is what makes "New landing page" work: that option means "pick products
 * and we'll build a page for you", so the page's ASINs are the ad's ASINs. Without this a
 * DETAIL_PAGE landing page would be sent with nothing to point at.
 */
function buildLandingPage(
  input: SbLandingPageInput | undefined,
  adFormat: SbAdFormat | undefined,
  fallbackAsins: string[] | undefined,
): Record<string, unknown> | undefined {
  const pageType = normalizeLandingPageType(input?.page_type)
    // A Store Spotlight ad can only point at a Store, so infer it rather than
    // making every caller repeat it.
    ?? (adFormat === 'STORE_SPOTLIGHT' ? 'STORE' : undefined);
  const url = input?.url?.trim();
  // A Store landing page is the URL; anything else is backed by the product list.
  const asins = toStringList(input?.asins)
    ?? (url ? undefined : (pageType === 'DETAIL_PAGE' ? fallbackAsins : undefined));

  if (!url && !asins) return undefined;
  return {
    ...(url && { url }),
    ...(asins && { asins }),
  };
}

/**
 * Build one SB v4 ad object from our creative input.
 *
 * Only fields the caller actually supplied are emitted: Amazon rejects an ad that carries
 * a key it does not expect for the chosen adFormat (e.g. `asins` on a Store Spotlight ad),
 * so sending explicit nulls/empties would turn an optional field into a 400.
 */
export function buildSbAdPayload(args: {
  campaignId: string;
  adGroupId: string;
  creative: SbCreativeInput;
  state?: string;
  fallbackName?: string;
}): Record<string, unknown> {
  const { campaignId, adGroupId, creative, state, fallbackName } = args;
  const adFormat = normalizeAdFormat(creative.ad_format);

  const creativeBlock: Record<string, unknown> = {
    ...(creative.brand_name && { brandName: creative.brand_name }),
    ...(creative.headline && { headline: creative.headline }),
    ...(creative.brand_logo_asset_id && { brandLogoAssetID: creative.brand_logo_asset_id }),
  };
  const asins = toStringList(creative.asins);
  if (asins) creativeBlock['asins'] = asins;
  const videoAssetIds = toStringList(creative.video_asset_ids);
  if (videoAssetIds) creativeBlock['videoAssetIds'] = videoAssetIds;

  const landingPage = buildLandingPage(creative.landing_page, adFormat, asins);

  return {
    campaignId: String(campaignId),
    adGroupId: String(adGroupId),
    name: creative.ad_name || fallbackName || 'Ad 1',
    state: (state ?? 'ENABLED').toUpperCase(),
    ...(adFormat && { adFormat }),
    ...(Object.keys(creativeBlock).length > 0 && { creative: creativeBlock }),
    ...(landingPage && { landingPage }),
  };
}

// ── Amazon → our shape ───────────────────────────────────────────────────────

/** Map one raw Amazon SB v4 ad object into the record we store and render. */
export function mapAmazonSbAd(raw: Record<string, unknown>): SbAdRecord {
  const creative = (raw['creative'] ?? {}) as Record<string, unknown>;
  const landing = (raw['landingPage'] ?? {}) as Record<string, unknown>;

  const landingPage: SbLandingPageInput = {};
  if (landing['pageType']) landingPage.page_type = String(landing['pageType']);
  if (landing['url']) landingPage.url = String(landing['url']);
  const landingAsins = toStringList(landing['asins']);
  if (landingAsins) landingPage.asins = landingAsins;

  return {
    ad_id: raw['adId'] !== undefined ? String(raw['adId']) : undefined,
    ad_group_id: raw['adGroupId'] !== undefined ? String(raw['adGroupId']) : undefined,
    ad_name: raw['name'] !== undefined ? String(raw['name']) : undefined,
    state: raw['state'] !== undefined ? String(raw['state']).toUpperCase() : undefined,
    // VERIFIED LIVE: Amazon returns the format as `creative.type` ("BRAND_VIDEO"), NOT as a
    // top-level `adFormat` — that name is only what the CREATE payload uses. Reading only
    // adFormat left every synced ad with a blank format in the UI and a null ad_format
    // column. Both are accepted so a created ad and a synced ad map identically.
    ad_format: normalizeAdFormat(raw['adFormat'] ?? creative['type']),
    brand_name: creative['brandName'] !== undefined ? String(creative['brandName']) : undefined,
    headline: creative['headline'] !== undefined ? String(creative['headline']) : undefined,
    // Amazon has spelled this both ways across SB revisions; accept either.
    brand_logo_asset_id:
      creative['brandLogoAssetID'] !== undefined ? String(creative['brandLogoAssetID'])
      : creative['brandLogoAssetId'] !== undefined ? String(creative['brandLogoAssetId'])
      : undefined,
    brand_logo_url: creative['brandLogoUrl'] !== undefined ? String(creative['brandLogoUrl']) : undefined,
    asins: toStringList(creative['asins']),
    video_asset_ids: toStringList(creative['videoAssetIds']),
    ...(Object.keys(landingPage).length > 0 && { landing_page: landingPage }),
  };
}

/**
 * The campaign-level summary we persist alongside the per-ad records.
 *
 * `sb_campaigns_list` holds one row per campaign but a campaign can carry many ads, so
 * the row stores every ad in `creative` (a JSON array) and lifts the FIRST ad's format
 * and landing page into their own columns — those are what the campaign list needs to
 * show without parsing JSON, and in practice every ad under one SB campaign shares them.
 */
export function summarizeSbAds(ads: SbAdRecord[]): {
  ad_format: string | null;
  creative: string | null;
  landing_page: string | null;
} {
  if (!ads.length) return { ad_format: null, creative: null, landing_page: null };
  const primary = ads[0]!;

  // `creative` is a MySQL TEXT column (65,535 bytes). A realistic SB campaign is a handful
  // of ads, so this never binds — but an oversized value would either be silently truncated
  // into invalid JSON or abort the whole batched upsert under strict mode, so drop trailing
  // ads until it fits rather than risking either.
  let kept = ads;
  let creative = JSON.stringify(kept);
  while (kept.length > 1 && Buffer.byteLength(creative, 'utf8') > SB_CREATIVE_MAX_BYTES) {
    kept = kept.slice(0, -1);
    creative = JSON.stringify(kept);
  }

  return {
    ad_format: primary.ad_format ?? null,
    creative,
    landing_page: primary.landing_page ? JSON.stringify(primary.landing_page) : null,
  };
}
