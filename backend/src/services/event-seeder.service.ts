/**
 * event-seeder.service.ts
 *
 * Node.js replacement for the PHP "scheduler seeder" that used to populate
 * `system_event_processes` from `user_data_scheduler` config rows.
 *
 * ┌─────────────────────────────────────────────────────────────────────────┐
 * │  Flow this service implements                                           │
 * │                                                                         │
 * │  user_data_scheduler (config)                                           │
 * │       ↓  for each active row                                            │
 * │  Build date range  (previous_days + update_daily_days)                  │
 * │       ↓  skip dates already covered (idempotent)                        │
 * │  INSERT PENDING rows → system_event_processes (status=1)               │
 * │       ↓                                                                 │
 * │  Sync users.pending_reports on master DB                                │
 * │       ↓                                                                 │
 * │  Python schedulers pick up events → Lambda downloads Amazon data        │
 * └─────────────────────────────────────────────────────────────────────────┘
 *
 * Public API
 * ──────────
 * • seedAll()            – hourly cron via BullMQ (idempotent within a seeding day)
 * • seedForUser(id, db)  – called at onboarding (registerForUser)
 *
 * event_details format (consumed by Lambda functions)
 * ────────────────────────────────────────────────────
 * Advertising Report:  { campaign_type, record_type, data_start_time, data_end_time [, is_search_term] }
 * SP / Financial / Catalog: { report_name, data_start_time, data_end_time }
 * Other:               { report_name, data_start_time, data_end_time }
 */

import { userRepository } from '../repositories/user.repository.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import {
  eventSeederRepository,
  type EventDateSkipMode,
  type SchedulerConfig,
  type SeedEventRow,
  type DefaultSchedulerConfigRow,
} from '../repositories/event-seeder.repository.js';
import { campaignSyncQueue } from '../lib/queue.js';
import { pool } from '../config/db.js';
import { quoteIdentifier, releaseOnMainDb, returnsSchemaService } from './user-db-migration.service.js';
import { logger } from '../utils/logger.js';
import { RETIRED_SP_EVENT_NAMES } from '../constants/sp-reports.js';
import { jitterDay } from '../utils/jitter.util.js';
import { ymdInZone, zoneMidnightMs } from '../utils/zone-time.util.js';
import { TIMEZONE_BY_MARKETPLACE } from '../utils/marketplace.data.js';
import {
  dataFetchGate,
  isReportFetchAllowedRow,
  NO_CARD_FETCH_DAYS,
  RESUME_BACKFILL_DAYS,
} from './data-fetch-gate.service.js';

// ── Event-type string constants (mirror scripts/schedulers/constants.py) ──────

const ADV_REPORT       = 'Advertising Report';
const SP_REPORT        = 'SP API Report';
const FINANCIAL_REPORT = 'Financial API';
const CATALOG_REPORT   = 'Catalog API';

// ── Default user_data_scheduler rows created on first Amazon credential connect ─
//
// SP-API creds → SP API Report + Financial API rows (one set per marketplace).
// Advertising-API creds → Advertising Report rows (one set per profile/marketplace).
//
// update_daily_days=3 / update_daily_status='active' is the rolling default so
// the Python scheduler always has at least yesterday-3 days of events to drain.
// previous_status='inactive' keeps historical backfill off until user opts in.

// NOTE: Financial API events are intentionally excluded from defaults.
// The `report_download_financial` Lambda does not exist yet — seeding those
// events would create rows the scheduler picks up but cannot process.
// Add the Financial API entry back once the Lambda is deployed.
const SP_DEFAULT_CONFIGS: ReadonlyArray<{ event_type: string; event_name: string }> = [
  { event_type: SP_REPORT, event_name: 'get_flat_file_all_orders_data_by_order_date_general' },
  { event_type: SP_REPORT, event_name: 'get_fba_myi_all_inventory_data' },
  { event_type: SP_REPORT, event_name: 'get_merchant_listings_all_data' },
  { event_type: SP_REPORT, event_name: 'get_afn_inventory_data' },
];

/**
 * FBA customer returns (Aakaar list #63 / #64): one request per day, by the return's own date.
 * Off unless RETURNS_REPORT_ENABLED=true: new connections share the SP-API client with Refunzo,
 * which fetches returns itself, so turning it on spends the seller's report quota twice.
 */
export const RETURNS_REPORT = 'get_fba_fulfillment_customer_returns_data';
export const returnsReportEnabled = (): boolean => process.env['RETURNS_REPORT_ENABLED'] === 'true';

function spDefaultConfigs(): ReadonlyArray<{ event_type: string; event_name: string }> {
  return returnsReportEnabled() ? [...SP_DEFAULT_CONFIGS, { event_type: SP_REPORT, event_name: RETURNS_REPORT }] : SP_DEFAULT_CONFIGS;
}

/**
 * SP-API reports whose already-downloaded days keep changing at Amazon's end.
 *
 * The all-orders flat file is a SNAPSHOT of order state, not a ledger of a day's
 * sales. An order placed on the 8th reads Pending when we fetch it on the 9th,
 * then becomes Shipped — or Cancelled, its item price dropping to 0 — over the
 * days that follow. Amazon's own Ordered Product Sales restates itself to match.
 *
 * Every SP-API date used to be fetched exactly once and never revisited ("no
 * re-download needed"), which froze each day at its first-seen state. Measured
 * on a live account: 67% of order lines three weeks old still read Pending,
 * which cannot happen in reality, and every order cancelled after our single
 * look stayed in the totals at full price. Total Sales ran ~13-15% above
 * Amazon's figure while ad sales matched to the cent — precisely because the
 * advertising reports were already being re-seeded nightly and these were not.
 *
 * Only the orders report is listed here. get_sales_and_traffic_report restates
 * too, but saveSalesTrafficReport keys its DELETE on system_event_process_id —
 * the NEW event's id, which owns no rows yet — so re-seeding it would duplicate
 * every ASIN-day rather than replace it. It needs a (marketplace_id, date)
 * delete key before it can join this set. The inventory and listings reports are
 * true point-in-time snapshots: there is nothing to restate.
 */
/** Tenants whose queued events of retired reports were already switched off by this process. */
const retiredClosed = new Set<string>();

/**
 * SP-API reports that are point-in-time snapshots (listings, FBA inventory): asking Amazon for
 * a past date returns today's file again, so seeding 30 past days asked for the same file 31
 * times per marketplace (central-fetch plan, Phase 3 step 2). With BIDBISON_SNAPSHOT_LATEST_ONLY=true
 * they are seeded for yesterday only, on a new account and on every catch-up; nothing else changes.
 * Unset = as before.
 */
export const SNAPSHOT_SP_REPORTS: ReadonlySet<string> = new Set([
  'get_merchant_listings_all_data',
  'get_afn_inventory_data',
  'get_fba_myi_all_inventory_data',
]);

export const snapshotLatestOnly = (): boolean => (process.env.BIDBISON_SNAPSHOT_LATEST_ONLY ?? '').trim().toLowerCase() === 'true';

const isLatestOnlySnapshot = (cfg: SchedulerConfig): boolean =>
  snapshotLatestOnly()
  && (cfg.event_type ?? '').trim() === SP_REPORT
  && SNAPSHOT_SP_REPORTS.has((cfg.event_name ?? '').trim());

const REFRESHABLE_SP_REPORTS: ReadonlySet<string> = new Set([
  'get_flat_file_all_orders_data_by_order_date_general',
]);

/**
 * How far back a refreshable report keeps re-syncing, in days.
 *
 * 30 because that is the dashboard's default range: anything inside the window a
 * seller actually looks at should agree with Amazon, and anything outside it has
 * long since settled. It is also the cap buildDateRange and refreshableDates
 * already enforce, so this is the widest window the seeder can act on.
 *
 * Cost is one extra Amazon report request per day per marketplace for each day
 * in the window: 30 for the orders report, against the ~330 the advertising
 * reports re-request nightly (22 report types over ATTRIBUTION_WINDOW_DAYS).
 */
const REFRESH_WINDOW_DAYS = 30;

/**
 * How far back the advertising reports keep re-syncing, in days.
 *
 * Amazon attributes a conversion to a click for 14 days (sales14d / purchases14d),
 * and it also restates spend afterwards (invalid-click credits and late
 * adjustments), so a report date can keep moving well after the fact. 30, the
 * same as REFRESH_WINDOW_DAYS and the dashboard's default range, keeps every day
 * a seller usually looks at in step with the Ads console (Nov 2026: manual checks
 * against the console found ad spend and sales off on several days at 15).
 *
 * History: 7 lost every conversion attributed on days 8-14 (ad sales 3.5% low,
 * sales7d equal to sales14d on every date); 15 covered attribution only.
 *
 * Cost: each date sits in the window for 30 nights, about twice the nightly
 * advertising report requests of the 15-day window. buildDateRange caps the
 * rolling window at 30, so this is the widest the seeder acts on.
 */
const ATTRIBUTION_WINDOW_DAYS = 30;

/**
 * Once a week, on a day spread per account (jitterDay), the advertising reports are also
 * re-downloaded for days ATTRIBUTION_WINDOW_DAYS+1 .. ADV_RESTATEMENT_DAYS ago.
 *
 * Amazon credits invalid clicks back weeks after the fact: on account 192 Sep 28's SP spend
 * dropped $4.12 well after its last download, and ZZcellular's Oct 11 / 14 / 20 each lost a
 * click and $0.19-0.48, so every month read slightly above the console. 59 because Amazon
 * keeps campaign reports for 60 days (a request starting earlier is refused). Weekly, not
 * nightly: about a seventh of the cost of a 60-day nightly window.
 */
const ADV_RESTATEMENT_DAYS = 59;

/** Whether `today` (YYYY-MM-DD) is this account's weekly restatement day. */
export function isRestatementDay(today: string, weeklyKey: string): boolean {
  return new Date(`${today}T00:00:00Z`).getUTCDay() === jitterDay(`restate:${weeklyKey}`);
}

const ADV_DEFAULT_CONFIGS: ReadonlyArray<{ event_type: string; event_name: string }> = [
  { event_type: ADV_REPORT, event_name: 'SP Campaigns' },
  { event_type: ADV_REPORT, event_name: 'SP Keywords' },
  { event_type: ADV_REPORT, event_name: 'SP Search Term' },
  { event_type: ADV_REPORT, event_name: 'SP Targets' },
  { event_type: ADV_REPORT, event_name: 'SP Product Ads' },
  { event_type: ADV_REPORT, event_name: 'SP Advertised ASINs' },
  { event_type: ADV_REPORT, event_name: 'SP Placement' },
  { event_type: ADV_REPORT, event_name: 'SB Campaigns' },
  { event_type: ADV_REPORT, event_name: 'SB Keywords' },
  // SB Targeting → sb_targeting_report, the table the SB AI-strategy rule engine reads.
  // Distinct from SB Keywords (→ sb_keywords_report); without this the SB rule engine
  // finds 0 rows and never applies bids or writes logs.
  { event_type: ADV_REPORT, event_name: 'SB Targeting' },
  { event_type: ADV_REPORT, event_name: 'SB Search Term' },
  { event_type: ADV_REPORT, event_name: 'SB Advertised ASINs' },
  { event_type: ADV_REPORT, event_name: 'SBV Campaigns' },
  { event_type: ADV_REPORT, event_name: 'SD Campaigns' },
  { event_type: ADV_REPORT, event_name: 'SD Ad Group' },
  { event_type: ADV_REPORT, event_name: 'SD Targets' },
  // SD Targeting → sd_targeting_report (rich v3 columns the SD AI-strategy engine reads).
  // Distinct from 'SD Targets' (→ sd_targets_report). Without this the SD engine finds no data.
  { event_type: ADV_REPORT, event_name: 'SD Targeting' },
  { event_type: ADV_REPORT, event_name: 'SD Advertised ASINs' },
  { event_type: ADV_REPORT, event_name: 'SD Purchased Product' },
  { event_type: ADV_REPORT, event_name: 'ST Campaigns' },
  { event_type: ADV_REPORT, event_name: 'ST Targets' },
];

// ── ADV event_name → { campaign_type, record_type } lookup table ───────────────
//
// Each entry's `match` regexp is tested case-insensitively against the
// user_data_scheduler.event_name value.  Add rows if your DB has additional
// naming patterns not covered here.
//
interface AdvEntry {
  match:          RegExp;
  campaign_type:  string;
  record_type:    string;
  is_search_term?: true;
}

const ADV_MAP: AdvEntry[] = [
  // ── Sponsored Products ─────────────────────────────────────────────────────
  {
    match: /\bsp\b.*(campaigns?)|sponsored_products.*(campaigns?)/i,
    campaign_type: 'SPONSORED_PRODUCTS', record_type: 'campaigns',
  },
  {
    match: /\bsp\b.*(keywords?)|sponsored_products.*(keywords?)/i,
    campaign_type: 'SPONSORED_PRODUCTS', record_type: 'keywords',
  },
  {
    match: /\bsp\b.*search.?term|sponsored_products.*search.?term/i,
    campaign_type: 'SPONSORED_PRODUCTS', record_type: 'spSearchTerm',
    is_search_term: true,
  },
  {
    match: /\bsp\b.*(targets?|targeting)|sponsored_products.*(targets?|targeting)/i,
    campaign_type: 'SPONSORED_PRODUCTS', record_type: 'targets',
  },
  {
    match: /\bsp\b.*product.?ad|sponsored_products.*product.?ad/i,
    campaign_type: 'SPONSORED_PRODUCTS', record_type: 'product_ads',
  },
  {
    match: /\bsp\b.*(asins?|advertised)|sponsored_products.*(asins?|advertised)/i,
    campaign_type: 'SPONSORED_PRODUCTS', record_type: 'asins',
  },
  {
    match: /\bsp\b.*placement|sponsored_products.*placement/i,
    campaign_type: 'SPONSORED_PRODUCTS', record_type: 'campaignPlacement',
  },

  // ── Sponsored Brands ───────────────────────────────────────────────────────
  {
    match: /\bsb\b.*(campaigns?)|sponsored_brands.*(campaigns?)/i,
    campaign_type: 'SPONSORED_BRANDS', record_type: 'campaigns',
  },
  {
    match: /\bsb\b.*(keywords?)|sponsored_brands.*(keywords?)/i,
    campaign_type: 'SPONSORED_BRANDS', record_type: 'keywords',
  },
  {
    // record_type MUST be 'sbTargeting' — the pipeline key is `${campaign_type}/${record_type}`
    // = 'SPONSORED_BRANDS/sbTargeting', which is the only key that saves into sb_targeting_report
    // (the table the SB AI-strategy rule engine reads). 'targets' would resolve to a non-existent
    // key and silently do nothing.
    match: /\bsb\b.*(targets?|targeting)|sponsored_brands.*(targets?|targeting)/i,
    campaign_type: 'SPONSORED_BRANDS', record_type: 'sbTargeting',
  },
  {
    match: /\bsb\b.*search.?term|sponsored_brands.*search.?term/i,
    campaign_type: 'SPONSORED_BRANDS', record_type: 'sbSearchTerm',
    is_search_term: true,
  },
  {
    match: /\bsb\b.*(asins?|advertised)|sponsored_brands.*(asins?|advertised)/i,
    campaign_type: 'SPONSORED_BRANDS', record_type: 'asins',
  },
  {
    match: /\bsbv\b.*(campaigns?)|sponsoredbrandsvideo.*(campaigns?)/i,
    campaign_type: 'sponsoredBrandsVideo', record_type: 'campaigns',
  },

  // ── Sponsored Display ──────────────────────────────────────────────────────
  {
    match: /\bsd\b.*(campaigns?)|sponsored_display.*(campaigns?)/i,
    campaign_type: 'SPONSORED_DISPLAY', record_type: 'campaigns',
  },
  {
    match: /\bsd\b.*ad.?group|sponsored_display.*ad.?group/i,
    campaign_type: 'SPONSORED_DISPLAY', record_type: 'sdAdGroup',
  },
  {
    // MUST precede the generic SD targets matcher below: "SD Targeting" resolves here to
    // record_type 'sdTargeting' → SPONSORED_DISPLAY/sdTargeting → sd_targeting_report (the
    // rich table the SD rule engine reads). "SD Targets" (no "targeting") falls through to
    // the generic entry → record_type 'targets' → sd_targets_report (unchanged).
    match: /\bsd\b.*targeting|sponsored_display.*targeting/i,
    campaign_type: 'SPONSORED_DISPLAY', record_type: 'sdTargeting',
  },
  {
    match: /\bsd\b.*(targets?|targeting)|sponsored_display.*(targets?|targeting)/i,
    campaign_type: 'SPONSORED_DISPLAY', record_type: 'targets',
  },
  {
    match: /\bsd\b.*(asins?|advertised)|sponsored_display.*(asins?|advertised)/i,
    campaign_type: 'SPONSORED_DISPLAY', record_type: 'asins',
  },
  {
    match: /\bsd\b.*purchased.?product|sponsored_display.*purchased.?product/i,
    campaign_type: 'SPONSORED_DISPLAY', record_type: 'sdPurchasedProduct',
  },

  // ── Sponsored TV ───────────────────────────────────────────────────────────
  {
    match: /\bst\b.*(campaigns?)|sponsored_tv.*(campaigns?)/i,
    campaign_type: 'SPONSORED_TV', record_type: 'campaigns',
  },
  {
    match: /\bst\b.*(targets?|targeting)|sponsored_tv.*(targets?|targeting)/i,
    campaign_type: 'SPONSORED_TV', record_type: 'targets',
  },

  // ── All Campaign List (SP Exports API) ────────────────────────────────────
  {
    match: /all.?campaign.?list/i,
    campaign_type: 'All Campaign List', record_type: 'All Campaign List',
  },
];

// ── Ad-type gate helpers ──────────────────────────────────────────────────────

/**
 * Normalise an ad-type / campaign-type string to lowercase with underscores
 * stripped so 'SPONSORED_DISPLAY' and 'sponsoredDisplay' both become
 * 'sponsoreddisplay'.  Used to compare ADV_MAP campaign_type values against
 * all_campaign_list.ad_type values regardless of how Amazon formatted them.
 */
function normAdType(s: string): string {
  return s.toLowerCase().replace(/_/g, '');
}

/**
 * Campaign types gated by all_campaign_list.
 *
 * Only SPONSORED_BRANDS is gated here because all_campaign_list is populated
 * by the SP Exports API, which only surfaces SP and SB campaign types.
 * SD and SBV are managed through the Advertising API and never appear in
 * all_campaign_list, so gating them here would silently block all SD/SBV
 * downloads for every user.
 *
 * SD and SBV self-regulate instead: if an account doesn't support them Amazon
 * returns a 400, the event reaches retry_count >= 3 (permanently FAILED), and
 * getExistingEventDates blocks that date from being re-seeded — no manual
 * intervention needed and no infinite retry loop.
 */
const GATEABLE_CAMPAIGN_TYPES = new Set([
  'sponsoredbrands',
]);

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Resolve ADV event_details from an event_name string.
 * Falls back gracefully if no mapping is found — passes event_name as
 * record_type so the Lambda can still attempt processing.
 */
function resolveAdvDetails(
  eventName: string,
  startDate: string,
  endDate: string,
): Record<string, unknown> {
  for (const entry of ADV_MAP) {
    if (entry.match.test(eventName)) {
      const d: Record<string, unknown> = {
        campaign_type:   entry.campaign_type,
        record_type:     entry.record_type,
        data_start_time: startDate,
        data_end_time:   endDate,
      };
      if (entry.is_search_term) d['is_search_term'] = true;
      return d;
    }
  }

  logger.warn(`eventSeeder: no ADV mapping for event_name "${eventName}", using raw fallback`);
  return {
    campaign_type:   '',
    record_type:     eventName,
    data_start_time: startDate,
    data_end_time:   endDate,
  };
}

/**
 * Build the event_details JSON string for a config row + a specific date.
 * The format must match exactly what the Lambda functions expect.
 */
function buildEventDetails(cfg: SchedulerConfig, date: string): string {
  const et = (cfg.event_type ?? '').trim();
  const en = (cfg.event_name ?? '').trim();

  let details: Record<string, unknown>;

  if (et === ADV_REPORT) {
    details = resolveAdvDetails(en, date, date);
  } else if (et === SP_REPORT || et === FINANCIAL_REPORT || et === CATALOG_REPORT) {
    // For SP/Financial/Catalog the event_name IS the report_name the SP-API uses
    details = { report_name: en, data_start_time: date, data_end_time: date };
  } else {
    // Generic fallback for any other event type
    details = { report_name: en, data_start_time: date, data_end_time: date };
  }

  return JSON.stringify(details);
}

/** Today's date in UTC, 'YYYY-MM-DD' — the reference day for SP-API reports. */
function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/** 'YYYY-MM-DD' for the date `daysAgo` days before `today` ('YYYY-MM-DD'). */
function isoDateDaysAgo(daysAgo: number, today: string = utcToday()): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

// ── Seeding clock: which day is "yesterday", and when a date may be re-fetched ──

/**
 * Hours after a marketplace's local midnight before its new "yesterday" is
 * fetched, and the hour of the local day at which the advertising window is
 * re-fetched.
 *
 * WHY. Amazon Ads buckets report dates in the PROFILE's timezone, but the seeder
 * used to pick "yesterday" in UTC at 01:00 UTC. For a US profile that is 18:00
 * Pacific on the day being fetched: the report came back with the day six hours
 * short, and stayed short until the next night's run. Measured on a live
 * account: Oct 1–6 matched Amazon exactly while Oct 7 read 54 clicks against
 * Amazon's 68. The few hours of margin let Amazon finish posting the day before
 * the first fetch; the attribution re-sync corrects whatever lands later.
 */
const ADV_SETTLE_HOURS = Math.min(
  23,
  Math.max(0, Number.parseInt(process.env['ADV_REPORT_SETTLE_HOURS'] ?? '', 10) || 3),
);

/**
 * When and from which day a config row seeds.
 *
 *  • `today` — the reference "today": every date strictly before it is complete
 *    and may be seeded. For advertising reports it is the profile-local date
 *    ADV_SETTLE_HOURS ago (so yesterday only appears once it has ended locally
 *    and settled); for SP-API reports it is the UTC date, because the pipeline
 *    sends SP-API date ranges as UTC days.
 *  • `boundary` — Unix seconds of the start of the current seeding day (local
 *    midnight + settle for ADV, UTC midnight for SP-API). A re-seedable row
 *    created after it already covers its date, so each date is re-fetched at
 *    most once per seeding day however often the seeder runs.
 *
 * Exported for tests; not part of the service's public API.
 */
export function seedClock(
  cfg: Pick<SchedulerConfig, 'event_type' | 'marketplace_id'>,
  nowMs: number = Date.now(),
): { today: string; boundary: number } {
  const isAdv = (cfg.event_type ?? '').trim() === ADV_REPORT;
  const tz = isAdv ? (TIMEZONE_BY_MARKETPLACE[cfg.marketplace_id ?? ''] ?? 'UTC') : 'UTC';
  const settleMs = isAdv ? ADV_SETTLE_HOURS * 3_600_000 : 0;

  const today = ymdInZone(nowMs - settleMs, tz);
  const boundaryMs = zoneMidnightMs(today, tz) + settleMs;
  return { today, boundary: Math.floor(boundaryMs / 1000) };
}

/**
 * Build the list of event_date strings a config row should cover.
 *
 * user_data_scheduler semantics:
 *   previous_days  + previous_status  = 'active' → historical backfill window
 *   update_daily_days + update_daily_status = 'active' → rolling daily window
 *
 * Caps:
 *   previous_days    capped at 90 to prevent accidental 365-day backfills.
 *   update_daily_days capped at 30.
 *
 * If neither feature is active the seeder still seeds yesterday so
 * there is always at least one event row for the scheduler to drain.
 */
export function buildDateRange(cfg: SchedulerConfig, today: string = utcToday(), weeklyKey?: string): string[] {
  // A snapshot report says nothing about past days: yesterday only (see SNAPSHOT_SP_REPORTS).
  if (isLatestOnlySnapshot(cfg)) return [isoDateDaysAgo(1, today)];

  const dates = new Set<string>();

  const prevActive  = (cfg.previous_status    ?? '').toLowerCase() === 'active';
  const dailyActive = (cfg.update_daily_status ?? '').toLowerCase() === 'active';

  if (prevActive && cfg.previous_days > 0) {
    const cap = Math.min(cfg.previous_days, 90);
    for (let i = 1; i <= cap; i++) dates.add(isoDateDaysAgo(i, today));
  }

  if (dailyActive && cfg.update_daily_days > 0) {
    const cap = Math.min(cfg.update_daily_days, 30);
    for (let i = 1; i <= cap; i++) dates.add(isoDateDaysAgo(i, today));
  }

  // Advertising reports: once a week, the days Amazon may still restate beyond the nightly window.
  if (dailyActive && weeklyKey && (cfg.event_type ?? '').trim() === ADV_REPORT && isRestatementDay(today, weeklyKey)) {
    for (let i = 1; i <= ADV_RESTATEMENT_DAYS; i++) dates.add(isoDateDaysAgo(i, today));
  }

  // Always include at least yesterday
  if (dates.size === 0) dates.add(isoDateDaysAgo(1, today));

  return [...dates].sort();
}

/**
 * The dates a config row may re-download even though an event already covers
 * them — see the 'refresh' rule on getExistingEventDates for which existing
 * states that reopens.
 *
 * Scoped to the rolling `update_daily_days` window and never to `previous_days`:
 * the rolling window is by definition the stretch we promise to keep current,
 * while previous_days is a one-time historical backfill that would otherwise be
 * re-requested from Amazon every single night. Yesterday is always included —
 * it is both the day most likely to still be moving and the one date
 * buildDateRange guarantees.
 *
 * Exported for tests; not part of the service's public API.
 */
export function refreshableDates(cfg: SchedulerConfig, today: string = utcToday()): Set<string> {
  const out = new Set<string>();

  if ((cfg.event_type ?? '').trim() !== SP_REPORT) return out;
  if (!REFRESHABLE_SP_REPORTS.has((cfg.event_name ?? '').trim())) return out;

  const dailyActive = (cfg.update_daily_status ?? '').toLowerCase() === 'active';
  const cap  = dailyActive ? Math.min(cfg.update_daily_days || 0, REFRESH_WINDOW_DAYS) : 0;
  const days = Math.max(cap, 1);

  for (let i = 1; i <= days; i++) out.add(isoDateDaysAgo(i, today));
  return out;
}

// ── Public service ─────────────────────────────────────────────────────────────

export const eventSeederService = {

  /**
   * Seed default `user_data_scheduler` config rows the first time a user
   * connects an Amazon credential for a marketplace, then immediately seed
   * `system_event_processes` events so the Python scheduler doesn't have to
   * wait until the 01:00 AM daily job.
   *
   * Idempotent — `insertDefaultSchedulerConfigs` skips rows that already exist,
   * so reconnecting or re-saving credentials never duplicates config rows.
   *
   * @param credentialType  'SP-API' → SP + Financial defaults;
   *                        'Advertising-API' → ADV report defaults.
   * @param marketplaceId   Amazon marketplace string ID.
   * @param marketplace     Human-readable marketplace name (e.g. 'usa').
   * @param region          AWS region string (e.g. 'us-east-1').
   * @param profileId       Advertising profile ID — required for Advertising-API,
   *                        ignored for SP-API.
   */
  async seedDefaultConfigs(
    userId:         string,
    dbName:         string,
    credentialType: 'SP-API' | 'Advertising-API',
    marketplaceId:  string,
    marketplace:    string | null,
    region:         string | null,
    profileId?:     string | null,
  ): Promise<void> {
    const templates = credentialType === 'SP-API' ? spDefaultConfigs() : ADV_DEFAULT_CONFIGS;
    // The returns report needs its table; a tenant provisioned before it existed does not have it yet.
    if (credentialType === 'SP-API' && returnsReportEnabled()) {
      await returnsSchemaService.ensureForTenant(dbName)
        .catch((err: Error) => logger.warn(`eventSeeder: returns table for ${dbName} failed: ${err.message}`));
    }

    const configs: DefaultSchedulerConfigRow[] = templates.map((t) => ({
      event_type:          t.event_type,
      event_name:          t.event_name,
      marketplace_id:      marketplaceId,
      marketplace,
      region,
      profile_id:          credentialType === 'Advertising-API' ? (profileId ?? null) : null,
      // New user: seed 30 days of history immediately.
      // Daily cron: idempotency skips existing dates → only adds yesterday each day.
      previous_days:       30,
      previous_status:     'active',
      // Each family keeps re-syncing for as long as Amazon keeps restating it:
      // the orders report over the window a seller looks at, the advertising
      // reports over their 14-day attribution window. The snapshot reports have
      // nothing to restate and only ever need yesterday onward.
      update_daily_days:
        REFRESHABLE_SP_REPORTS.has(t.event_name) ? REFRESH_WINDOW_DAYS
        : t.event_type === ADV_REPORT            ? ATTRIBUTION_WINDOW_DAYS
        : 7,
      update_daily_status: 'active',
    }));

    const inserted = await eventSeederRepository
      .insertDefaultSchedulerConfigs(dbName, configs)
      .catch((err: Error) => {
        logger.warn(`eventSeeder: insertDefaultSchedulerConfigs failed userId=${userId}: ${err.message}`);
        return 0;
      });

    if (inserted > 0) {
      logger.info(
        `eventSeeder: userId=${userId} +${inserted} default scheduler configs ` +
        `(${credentialType} marketplace=${marketplaceId})`,
      );
    }

    // Re-enable 30-day backfill for this specific profile on every connect
    // (new account OR re-connect). insertDefaultSchedulerConfigs is idempotent
    // so reconnects skip insertion — we must explicitly reset previous_status
    // back to 'active' so seedForUser picks up the full 30-day window again.
    await eventSeederRepository
      .reactivateBackfillForProfile(
        dbName,
        marketplaceId,
        credentialType === 'Advertising-API' ? (profileId ?? null) : null,
      )
      .catch((err: Error) =>
        logger.warn(`eventSeeder: reactivateBackfill failed userId=${userId}: ${err.message}`),
      );

    // Seed events immediately — don't wait for the 01:00 AM cron
    await this.seedForUser(userId, dbName).catch((err: Error) =>
      logger.warn(`eventSeeder: seedForUser after defaults failed userId=${userId}: ${err.message}`),
    );

    // For Advertising-API: also trigger an immediate campaign list sync so
    // all_campaign_list is populated right away instead of waiting for the 9 AM cron.
    if (credentialType === 'Advertising-API') {
      const jobId = `campaign-sync_connect_${userId}_${marketplaceId}_${Date.now()}`;
      await campaignSyncQueue
        .add('on-connect', { userId, dbName, marketplaceId }, { jobId })
        .catch((err: Error) =>
          logger.warn(`eventSeeder: campaignSync on-connect failed userId=${userId}: ${err.message}`),
        );
    }
  },

  /**
   * Seed `system_event_processes` rows for ALL active provisioned users.
   *
   * Runs hourly via the BullMQ event-seeder repeat job (EVENT_SEEDER_CRON); each
   * date is seeded or re-fetched at most once per seeding day — see seedClock.
   * Safe to call multiple times — completely idempotent.
   *
   * @returns Total new event rows created across all users.
   */
  async seedAll(): Promise<number> {
    await this.repairManagedPlans().catch((err: Error) =>
      logger.warn(`eventSeeder: ESF Pro plan repair failed: ${err.message}`),
    );
    const users = await userRepository.findActiveWithDb().catch(() => []);
    logger.info(`eventSeeder: seedAll starting for ${users.length} active users`);

    let totalCreated = 0;

    for (const user of users) {
      try {
        // The day-30 no-card cut-off is a pure passage of time — no event marks
        // it — so this nightly pass is where it gets latched. It also catches a
        // resume the Stripe webhook missed.
        const allowed = await this.reconcileFetchState(String(user.id)).catch((err: Error) => {
          logger.warn(`eventSeeder: reconcileFetchState failed userId=${user.id}: ${err.message}`);
          return true;
        });
        if (!allowed) continue;

        const n = await this.seedForUser(String(user.id), user.db_name);
        totalCreated += n;
      } catch (err) {
        // Log and continue — one bad user must not block all others
        logger.warn(`eventSeeder: seedAll skipped userId=${user.id}`, { err: String(err) });
      }
    }

    logger.info(
      `eventSeeder: seedAll complete - ${totalCreated} new events across ${users.length} users`,
    );
    return totalCreated;
  },

  /**
   * ESF Pro plan accounts whose stripe_status was moved off 'active' by a leftover Stripe write are put back, and their
   * data fetching is reopened (reconcileFetchState clears the cut-off and back-fills the gap). Runs at boot and nightly.
   * -> the repaired user ids.
   */
  async repairManagedPlans(): Promise<number[]> {
    const ids = await subscriptionRepository.repairManagedPlanStatus();
    for (const id of ids) {
      logger.warn(`eventSeeder: ESF Pro plan account userId=${id} was not active, set back to active`);
      await this.reconcileFetchState(String(id)).catch((err: Error) =>
        logger.warn(`eventSeeder: reconcileFetchState after plan repair failed userId=${id}: ${err.message}`),
      );
    }
    return ids;
  },

  /**
   * Seed `system_event_processes` for a single user.
   *
   * Called by:
   *  1. seedAll() (daily cron)
   *  2. schedulerService.registerForUser() (immediately after onboarding so
   *     the Python scheduler doesn't have to wait until 01:00 AM)
   *
   * Steps per config row:
   *  a. Compute date range (previous_days + update_daily_days).
   *  b. Query which dates already have a valid event (idempotency guard).
   *  c. Build event rows for missing dates.
   *  d. Bulk-insert.
   *  e. After all configs: re-sync users.pending_reports on master DB.
   *
   * @returns Number of new event rows created for this user.
   */
  async seedForUser(userId: string, dbName: string): Promise<number> {
    // Checked here rather than only in seedAll so a credential (re)connect —
    // user-setting routes stay reachable on a locked account — cannot restart
    // fetching for a seller who is past the no-card window.
    // Reports only: an account linked to eStore Factory is seeded whatever its Bid Bison plan (isReportFetchAllowedRow).
    if (!(await dataFetchGate.isReportFetchAllowed(userId))) {
      logger.info(`eventSeeder: seedForUser skipped userId=${userId}, no card, data fetching paused`);
      return 0;
    }

    // Retired reports (constants/sp-reports.ts) are never seeded; their events still queued at
    // the pipeline are switched off once per process and tenant.
    const allConfigs = await eventSeederRepository.getActiveConfigs(dbName);
    if (!retiredClosed.has(dbName)) {
      const closed = await Promise.resolve()
        .then(() => eventSeederRepository.disableQueuedEvents(dbName, [...RETIRED_SP_EVENT_NAMES]))
        .catch((err: Error) => {
        logger.warn(`eventSeeder: closing retired report events failed userId=${userId}: ${err.message}`);
        return null;
      });
      if (closed !== null) {
        retiredClosed.add(dbName);
        if (closed > 0) logger.info(`eventSeeder: userId=${userId} switched off ${closed} queued events of retired reports`);
      }
    }
    const configs = allConfigs.filter((c) => !RETIRED_SP_EVENT_NAMES.has(String(c.event_name ?? '').trim()));
    if (!configs.length) return 0;

    // Pre-fetch active campaign ad types once per marketplace (one query each).
    // Used below to skip ADV events for ad types the profile doesn't support.
    // An empty Set means all_campaign_list has no rows yet (first onboarding),
    // so the gate is skipped and all ad types are allowed during the initial run.
    const adTypeCache = new Map<string, Set<string>>();
    // An account linked to eStore Factory (users.sf_user_id) is never gated by ad type: SellerQI reads all its Ads days from
    // here (central fetch), and an empty Sponsored Brands report is a measured zero for it, not a day to fetch again itself.
    const esfLinked = !!(await userRepository.findFetchGateRow(userId).catch(() => undefined))?.sf_user_id;
    for (const cfg of configs) {
      if (cfg.event_type === ADV_REPORT && cfg.marketplace_id && !adTypeCache.has(cfg.marketplace_id)) {
        adTypeCache.set(
          cfg.marketplace_id,
          await eventSeederRepository
            .getActiveCampaignAdTypes(dbName, cfg.marketplace_id)
            .catch(() => new Set<string>()),
        );
      }
    }

    // Profiles whose seller must reconnect (lost profile access, or a refused token). Their
    // reports fail every time, so only yesterday is seeded as a probe: the flag is cleared when
    // Amazon accepts again (pipeline) or the token refreshes again (token refresh), and the full
    // window comes back the next run. Before this, four accounts sent ~500 refused requests a
    // day each (Nov 2026), and a refused token (Rich Turner) still got the whole window.
    const accessLost = await eventSeederRepository.getReconnectRequiredProfiles(dbName);

    let inserted = 0;

    for (const cfg of configs) {
      // Skip incomplete / misconfigured rows
      if (!cfg.event_type || !cfg.event_name || !cfg.marketplace_id) continue;

      // Gate: skip SB events for profiles that don't have SB campaigns.
      // all_campaign_list is populated by the SP Exports API (SP + SB only).
      // SD and SBV are NOT gated here — they self-regulate: unsupported types
      // reach retry_count >= 3 and getExistingEventDates blocks re-seeding.
      // Gate is bypassed when all_campaign_list is empty (first onboarding).
      if (cfg.event_type === ADV_REPORT) {
        const activeAdTypes = adTypeCache.get(cfg.marketplace_id) ?? new Set<string>();
        if (activeAdTypes.size > 0 && !esfLinked) {
          const details      = resolveAdvDetails(cfg.event_name, '', '');
          const campaignType = normAdType(String(details['campaign_type'] ?? ''));
          if (GATEABLE_CAMPAIGN_TYPES.has(campaignType) && !activeAdTypes.has(campaignType)) {
            continue;
          }
        }
      }

      // Reference day + re-fetch boundary for this row (see seedClock): ADV dates
      // follow the profile's own calendar, and any date is re-fetched at most once
      // per seeding day — which is what makes running this hourly safe.
      const clock = seedClock(cfg);
      const dates = cfg.event_type === ADV_REPORT && cfg.profile_id && accessLost.has(String(cfg.profile_id))
        ? [isoDateDaysAgo(1, clock.today)]
        : buildDateRange(cfg, clock.today, `${userId}:${cfg.marketplace_id}`);

      // Which dates may be re-downloaded after they already have an event.
      //
      // Advertising reports: all of them, on the 'attribution' rule — Amazon
      // keeps updating past days inside the attribution window, so a DONE date
      // is re-seeded nightly while unsupported ad types stay blocked.
      // SP-API reports: 'strict' skip, EXCEPT the rolling window of the reports
      // whose past days genuinely restate (see REFRESHABLE_SP_REPORTS), which
      // use 'refresh' — see that method for why it cannot reuse 'attribution'.
      //
      // Two groups needing different rules over different dates, so the lookup
      // is split in two rather than switched on a single flag.
      const [reopened, reopenMode]: [Set<string>, EventDateSkipMode] =
        cfg.event_type === ADV_REPORT
          ? [new Set(dates), 'attribution']
          : [refreshableDates(cfg, clock.today), 'refresh'];

      const reopenable = dates.filter((d) => reopened.has(d));
      const settled    = dates.filter((d) => !reopened.has(d));

      const [reopenableExisting, settledExisting] = await Promise.all([
        eventSeederRepository.getExistingEventDates(dbName, cfg.id, reopenable, reopenMode, clock.boundary),
        eventSeederRepository.getExistingEventDates(dbName, cfg.id, settled,    'strict',   clock.boundary),
      ]);

      const missing = [
        ...reopenable.filter((d) => !reopenableExisting.has(d)),
        ...settled.filter((d) => !settledExisting.has(d)),
      ].sort();

      if (!missing.length) continue;

      const rows: SeedEventRow[] = missing.map((date) => ({
        user_data_scheduler_id: cfg.id,
        event_date:             date,
        event_name:             cfg.event_name!,
        event_type:             cfg.event_type!,
        event_details:          buildEventDetails(cfg, date),
        priority:               1,
        marketplace:            cfg.marketplace    ?? '',
        marketplace_id:         cfg.marketplace_id!,
        region:                 cfg.region         ?? '',
        profile_id:             cfg.profile_id     ?? '',
        status:                 1,  // status=1 is required for Python scheduler to pick up
      }));

      const count = await eventSeederRepository.bulkInsertEvents(dbName, rows);
      inserted += count;

      if (count > 0) {
        logger.debug(
          `eventSeeder: userId=${userId} cfgId=${cfg.id} "${cfg.event_name}" +${count}/${rows.length}`,
        );
      }
    }

    if (inserted > 0) {
      logger.info(`eventSeeder: userId=${userId} +${inserted} events`);
    }

    // Always re-sync so pending_reports on master DB reflects the true queue
    // depth — even when 0 new events were inserted the count may be non-zero
    // from a previous seed run, and the pipeline gate requires it to be > 0.
    await eventSeederRepository.syncPendingReportsCount(userId, dbName);

    // Flip previous_status 'active' → 'inactive' so the 30-day historical
    // backfill only fires once (at onboarding).  Nightly runs then use only the
    // update_daily_days rolling window — 7 days for most reports, REFRESH_WINDOW_DAYS
    // for the ones that restate.  No-op if already inactive, and it touches
    // previous_status alone, so it never narrows a widened refresh window.
    await eventSeederRepository.deactivatePreviousStatus(dbName);

    return inserted;
  },

  /**
   * Apply the no-card data-fetch rule (data-fetch-gate.service.ts) to one user
   * and act on a change:
   *  - newly disallowed → latch users.data_fetch_paused_at. Nothing else to do:
   *    every fetch path checks the gate itself.
   *  - allowed again after a cut-off → release the latch, re-open the backfill
   *    at RESUME_BACKFILL_DAYS on every scheduler row and seed now. Each report
   *    keeps its usual skip rule inside that window: the snapshot SP reports
   *    fetch only the missed days, while the advertising and orders reports —
   *    which re-seed DONE dates anyway — re-download the whole window once,
   *    overwriting rather than duplicating.
   *
   * Called nightly by seedAll and from the Stripe webhook, so a new card starts
   * the gap filling within seconds rather than at the next 01:00 run.
   *
   * @returns Whether background fetching is allowed for this user.
   */
  async reconcileFetchState(userId: string): Promise<boolean> {
    const row = await userRepository.findFetchGateRow(userId);
    if (!row) return true;

    if (!isReportFetchAllowedRow(row)) {
      if (row.data_fetch_paused_at == null && (await userRepository.markDataFetchPaused(userId))) {
        logger.info(`eventSeeder: data fetching paused userId=${userId}, no card after ${NO_CARD_FETCH_DAYS} days`);
      }
      return false;
    }

    if (row.data_fetch_paused_at == null || !row.db_name) return true;
    // Only the caller that clears the latch runs the backfill — a webhook and
    // the nightly pass racing each other must not both seed it.
    if (!(await userRepository.clearDataFetchPaused(userId))) return true;

    try {
      await eventSeederRepository.reactivateBackfillForUser(row.db_name, RESUME_BACKFILL_DAYS);
    } catch (err) {
      // Re-latch so the next reconcile retries: with the latch gone and the
      // window never opened, the gap would silently never be filled.
      await userRepository.markDataFetchPaused(userId).catch(() => false);
      throw err;
    }

    const pausedDays = Math.round((Date.now() / 1000 - row.data_fetch_paused_at) / 86_400);
    logger.info(
      `eventSeeder: data fetching resumed userId=${userId} after ${pausedDays}d, ` +
      `back-filling up to ${RESUME_BACKFILL_DAYS} days`,
    );
    await this.seedForUser(userId, row.db_name);
    return true;
  },
};

/**
 * One-time-per-tenant backfill that adds the 'SB Targeting' and 'SD Targeting'
 * Advertising-Report config rows to every already-onboarded tenant.
 *
 * Why this exists: the SB and SD AI-strategy rule engines read `sb_targeting_report`
 * / `sd_targeting_report`, populated only by the `sbTargeting` / `sdTargeting` record
 * types (event_names 'SB Targeting' / 'SD Targeting'). Those reports were added to
 * ADV_DEFAULT_CONFIGS, but defaults are only inserted on credential connect — so
 * existing users would never get the rows without this backfill, leaving SB/SD
 * strategies with no data (no bids applied, no logs). New/reconnecting users get them
 * automatically via seedDefaultConfigs.
 *
 * Mirrors the credentialConstraintService / schemaIndexBackfillService pattern:
 * runs once at startup, fully idempotent (insertDefaultSchedulerConfigs skips the
 * existing (event_type, event_name, profile_id) triple), non-fatal per tenant.
 *
 * Scoping is derived from the tenant's existing Advertising-Report config rows so
 * each (marketplace_id, profile_id) combo that already pulls ADV reports also gets
 * the new rows. seedForUser's ad-type gate still prevents seeding for marketplaces
 * with no SB/SD campaigns, so this never creates dead events.
 */
const MISSING_ADV_REPORTS = ['SB Targeting', 'SD Targeting'] as const;

export const aiStrategyReportBackfillService = {
  async ensureForAllTenants(): Promise<void> {
    const tenants = await userRepository.findActiveWithDb().catch(() => []);
    if (!tenants.length) return;

    let tenantsWithNewRows = 0;
    let totalRowsInserted  = 0;
    let tenantsFailed      = 0;

    for (const tenant of tenants) {
      if (!tenant.db_name) continue;
      try {
        const configs = await eventSeederRepository.getActiveConfigs(tenant.db_name);

        // Distinct (marketplace_id, profile_id) combos from existing ADV rows,
        // carrying marketplace/region so the new rows match their siblings.
        const combos = new Map<string, { marketplace_id: string; marketplace: string | null; region: string | null; profile_id: string | null }>();
        for (const c of configs) {
          if (c.event_type !== ADV_REPORT || !c.marketplace_id) continue;
          const key = `${c.marketplace_id}::${c.profile_id ?? ''}`;
          if (!combos.has(key)) {
            combos.set(key, { marketplace_id: c.marketplace_id, marketplace: c.marketplace, region: c.region, profile_id: c.profile_id });
          }
        }
        if (!combos.size) continue;

        // Build every missing-report row per combo, grouped by marketplace_id
        // (insertDefaultSchedulerConfigs dedupes against existing rows for
        // configs[0].marketplace_id only, so call it once per marketplace group).
        const byMarketplace = new Map<string, DefaultSchedulerConfigRow[]>();
        for (const combo of combos.values()) {
          for (const eventName of MISSING_ADV_REPORTS) {
            const row: DefaultSchedulerConfigRow = {
              event_type:          ADV_REPORT,
              event_name:          eventName,
              marketplace_id:      combo.marketplace_id,
              marketplace:         combo.marketplace,
              region:              combo.region,
              profile_id:          combo.profile_id,
              // Backfill ~30 days once so existing strategies have a full lookback
              // window immediately; deactivatePreviousStatus flips this off after the
              // first seed so it never re-runs. Rolling window matches the defaults.
              previous_days:       30,
              previous_status:     'active',
              update_daily_days:   ATTRIBUTION_WINDOW_DAYS,
              update_daily_status: 'active',
            };
            const list = byMarketplace.get(combo.marketplace_id) ?? [];
            list.push(row);
            byMarketplace.set(combo.marketplace_id, list);
          }
        }

        let insertedForTenant = 0;
        for (const rows of byMarketplace.values()) {
          insertedForTenant += await eventSeederRepository.insertDefaultSchedulerConfigs(tenant.db_name, rows);
        }

        if (insertedForTenant > 0) {
          tenantsWithNewRows += 1;
          totalRowsInserted  += insertedForTenant;
          // Seed events immediately so SB/SD data lands without waiting for the 01:00 cron.
          await eventSeederService.seedForUser(String(tenant.id), tenant.db_name).catch((err: Error) =>
            logger.warn(`aiStrategyReportBackfill: seedForUser failed for tenant ${tenant.db_name} - ${err.message}`),
          );
        }
      } catch (err) {
        tenantsFailed += 1;
        logger.warn(`aiStrategyReportBackfill: failed for tenant ${tenant.db_name} - ${(err as Error).message}`);
      }
    }

    const summary = `aiStrategyReportBackfill: added SB/SD Targeting configs to ${tenantsWithNewRows}/${tenants.length} tenants (${totalRowsInserted} rows)`;
    // Elevate to error when any tenant failed — these tenants' SB/SD rules will match 0 rows
    // silently until the next successful pass, so the failure must be visible.
    if (tenantsFailed > 0) logger.error(`${summary}; ${tenantsFailed} tenant(s) FAILED, their SB/SD reports may be empty`);
    else logger.info(summary);
  },
};

/**
 * Gives already-onboarded tenants the FBA customer-returns report (list #63 / #64). New and
 * reconnecting accounts get it through spDefaultConfigs(); this is the same thing for the
 * accounts connected before. It adds one SP report request per day per marketplace (about 30 on
 * the first pass, then one a day), so, like new connections, it is OFF until RETURNS_REPORT_ENABLED=true.
 * Idempotent (insertDefaultSchedulerConfigs skips existing rows); per-tenant failures are logged.
 */
export const returnsReportBackfillService = {
  async ensureForAllTenants(): Promise<void> {
    if (!returnsReportEnabled()) return;
    const tenants = await userRepository.findActiveWithDb().catch(() => []);
    let added = 0;
    let failed = 0;
    for (const tenant of tenants) {
      if (!tenant.db_name) continue;
      try {
        const configs = await eventSeederRepository.getActiveConfigs(tenant.db_name);
        const markets = new Map<string, DefaultSchedulerConfigRow>();
        for (const c of configs) {
          if (c.event_type !== SP_REPORT || !c.marketplace_id || markets.has(c.marketplace_id)) continue;
          markets.set(c.marketplace_id, {
            event_type: SP_REPORT, event_name: RETURNS_REPORT, marketplace_id: c.marketplace_id,
            marketplace: c.marketplace, region: c.region, profile_id: null,
            previous_days: 30, previous_status: 'active', update_daily_days: 7, update_daily_status: 'active',
          });
        }
        if (markets.size) await returnsSchemaService.ensureForTenant(tenant.db_name);
        let inserted = 0;
        for (const row of markets.values()) inserted += await eventSeederRepository.insertDefaultSchedulerConfigs(tenant.db_name, [row]);
        if (inserted > 0) {
          added += inserted;
          await eventSeederService.seedForUser(String(tenant.id), tenant.db_name).catch((err: Error) =>
            logger.warn(`returnsReportBackfill: seedForUser failed for ${tenant.db_name} - ${err.message}`));
        }
      } catch (err) {
        failed += 1;
        logger.warn(`returnsReportBackfill: failed for tenant ${tenant.db_name} - ${(err as Error).message}`);
      }
    }
    logger.info(`returnsReportBackfill: added ${added} returns configs across ${tenants.length} tenants (${failed} failed)`);
  },
};

/**
 * One-time-per-tenant backfill that widens the refresh window of every report
 * family whose already-downloaded days keep changing at Amazon's end.
 *
 * WHY THIS EXISTS. Making a report refreshable only heals data forward: a date
 * is re-downloaded solely while it sits inside `update_daily_days`, so a tenant
 * still on the old default of 7 leaves everything older frozen at whatever state
 * it was first fetched in. seedDefaultConfigs now writes the wider windows, but
 * defaults are only written on credential connect, so already-onboarded tenants
 * would never get them.
 *
 * Two families, two periods, for two different reasons:
 *
 *  • the ORDERS report → REFRESH_WINDOW_DAYS. Order state settles over days
 *    (Pending → Shipped, or Cancelled with item_price dropping to 0), and at a
 *    7-day window a live account still read 67% Pending three weeks on, with
 *    Total Sales 15% above Amazon's own figure.
 *
 *  • the ADVERTISING reports → ATTRIBUTION_WINDOW_DAYS (30). Amazon attributes a
 *    conversion to a click for 14 days, so a 7-day window silently dropped every
 *    conversion attributed on days 8-14 — ad sales 3.5% low, and sales7d equal
 *    to sales14d on every single date.
 *
 * Mirrors aiStrategyReportBackfillService: runs once at startup, idempotent
 * (widenRefreshWindow only ever widens), non-fatal per tenant. Nothing is
 * re-downloaded by this call itself — it changes config rows, and the next
 * nightly seeding pass creates the events.
 */
export const refreshWindowBackfillService = {
  async ensureForAllTenants(): Promise<void> {
    const tenants = await userRepository.findActiveWithDb().catch(() => []);
    if (!tenants.length) return;

    const families: ReadonlyArray<{
      label:  string;
      target: { eventNames?: readonly string[]; eventType?: string };
      days:   number;
    }> = [
      { label: 'orders',      target: { eventNames: [...REFRESHABLE_SP_REPORTS] }, days: REFRESH_WINDOW_DAYS },
      { label: 'advertising', target: { eventType: ADV_REPORT },                   days: ATTRIBUTION_WINDOW_DAYS },
    ];

    const widened = new Map<string, number>(families.map(f => [f.label, 0]));
    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    let tenantsFailed = 0;

    for (const tenant of tenants) {
      if (!tenant.db_name) continue;

      // ONE borrowed main-pool connection per tenant, switched with USE — the same
      // discipline every other cross-tenant backfill follows, and for a concrete
      // reason. The first version called getTenantPool(db) instead, which caches a
      // pool PER DATABASE: sweeping 196 tenants left 196 pools alive at once and
      // took the RDS instance past its 630-connection ceiling (peak 633), after
      // which every query in the process failed with ECONNRESET — this backfill,
      // token-refresh, and the workers alike.
      const connection = await pool.getConnection().catch((err: Error) => {
        tenantsFailed += 1;
        logger.warn(`refreshWindowBackfill: no connection for ${tenant.db_name}: ${err.message}`);
        return null;
      });
      if (!connection) continue;

      try {
        await connection.query(`USE ${quoteIdentifier(tenant.db_name)}`);
        for (const family of families) {
          const changed = await eventSeederRepository.widenRefreshWindow(
            connection, family.target, family.days,
          );
          widened.set(family.label, (widened.get(family.label) ?? 0) + changed);
        }
      } catch (err) {
        tenantsFailed += 1;
        logger.warn(
          `refreshWindowBackfill: tenant ${tenant.db_name} failed: ${(err as Error).message}`,
        );
      } finally {
        await releaseOnMainDb(connection, mainDb, 'refreshWindowBackfill');
      }
    }

    const summary = families
      .map(f => `${f.label}=${widened.get(f.label) ?? 0} rows → ${f.days}d`)
      .join(', ');

    if ([...widened.values()].some(n => n > 0) || tenantsFailed) {
      logger.info(
        `refreshWindowBackfill: ${summary} across ${tenants.length} tenants` +
        (tenantsFailed ? `, ${tenantsFailed} failures` : ''),
      );
    }
  },
};
