import { stripeClient } from './stripe.client.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import { getPlanLimits } from '../utils/plan-access.util.js';
import { logger } from '../utils/logger.js';
import type { BillingInterval, FormattedPlan, PlanName } from '../types/advertising.types.js';

/**
 * Env-driven plan registry.
 *
 * The four purchasable packages are defined by environment variables, not by
 * hand-edited DB rows. Every tier ships the full platform — they are priced on
 * how many Amazon marketplaces they include:
 *
 *   STRIPE_STARTER_PRICE_ID   / STRIPE_STARTER_PRODUCT_ID     $49  — 1 marketplace
 *   STRIPE_GROWTH_PRICE_ID    / STRIPE_GROWTH_PRODUCT_ID      $79  — 2 marketplaces
 *   STRIPE_SCALE_PRICE_ID     / STRIPE_SCALE_PRODUCT_ID       $129 — 3 marketplaces
 *   STRIPE_UNLIMITED_PRICE_ID / STRIPE_UNLIMITED_PRODUCT_ID   $179 — unlimited
 *
 * Each tier may also have a yearly Price on the same Product
 * (STRIPE_<TIER>_YEARLY_PRICE_ID, priced at monthly × 10 in Stripe). A tier's
 * monthly and yearly entries share its `key`, so limits never depend on interval.
 *
 * Trial length depends on the interval and the admin card-collection mode:
 * TRIAL_PERIOD_DAYS / YEARLY_TRIAL_PERIOD_DAYS (card collected) or
 * NO_CARD_TRIAL_DAYS (no card, any interval).
 *
 * The registry is still mirrored into the `subscription_plans` table (see
 * ensureDbPlans) so webhook handlers can keep resolving plan_id foreign keys
 * via getPlanByStripePrice without any schema changes.
 */

/**
 * Trial length, in days, when a card IS collected up front — the admin
 * "collect card at checkout" toggle is ON. Stripe holds the card and charges
 * automatically when the trial ends.
 */
export const TRIAL_PERIOD_DAYS = 14;

/**
 * Trial length, in days, when NO card is collected — the toggle is OFF.
 *
 * Longer on purpose: without a payment method Stripe cannot charge at trial end,
 * so it pauses the subscription and the account locks until the user subscribes.
 * The extra runway is the whole point of the no-card offer.
 *
 * This overrides each plan's `trialPeriodDays`; it is not a per-tier value.
 */
export const NO_CARD_TRIAL_DAYS = 90;

/** Card-collected trial for a yearly price — "2 months free" on top of the ×10 annual price. */
export const YEARLY_TRIAL_PERIOD_DAYS = 60;

/** Effective trial length for the current card-collection mode. */
export function effectiveTrialDays(collectCard: boolean, planTrialDays: number): number {
  return collectCard ? planTrialDays : NO_CARD_TRIAL_DAYS;
}

/**
 * Tier a no-card auto-trial is provisioned on when the admin "collect card at
 * checkout" toggle is OFF. Cheapest tier — the user upgrades from there.
 */
export const DEFAULT_TRIAL_PLAN_KEY: PlanName = 'starter';

/** Tier granted to agency-created clients, who are billed outside Stripe. */
export const MANAGED_PLAN_KEY: PlanName = 'unlimited';

export interface EnvPlan {
  key: PlanName;
  name: string;
  priceId: string;
  productId: string;
  interval: BillingInterval;
  trialPeriodDays: number;
  sortOrder: number;
  /** Connected Amazon marketplaces included. -1 = unlimited. */
  maxMarketplaces: number;
}

function buildEnvPlans(): EnvPlan[] {
  const defs: Array<{
    key: PlanName;
    name: string;
    sortOrder: number;
    maxMarketplaces: number;
    priceEnv: string;
    yearlyPriceEnv: string;
    productEnv: string;
  }> = [
    { key: 'starter',   name: 'Starter',   sortOrder: 1, maxMarketplaces:  1, priceEnv: 'STRIPE_STARTER_PRICE_ID',   yearlyPriceEnv: 'STRIPE_STARTER_YEARLY_PRICE_ID',   productEnv: 'STRIPE_STARTER_PRODUCT_ID' },
    { key: 'growth',    name: 'Growth',    sortOrder: 2, maxMarketplaces:  2, priceEnv: 'STRIPE_GROWTH_PRICE_ID',    yearlyPriceEnv: 'STRIPE_GROWTH_YEARLY_PRICE_ID',    productEnv: 'STRIPE_GROWTH_PRODUCT_ID' },
    { key: 'scale',     name: 'Scale',     sortOrder: 3, maxMarketplaces:  3, priceEnv: 'STRIPE_SCALE_PRICE_ID',     yearlyPriceEnv: 'STRIPE_SCALE_YEARLY_PRICE_ID',     productEnv: 'STRIPE_SCALE_PRODUCT_ID' },
    { key: 'unlimited', name: 'Unlimited', sortOrder: 4, maxMarketplaces: -1, priceEnv: 'STRIPE_UNLIMITED_PRICE_ID', yearlyPriceEnv: 'STRIPE_UNLIMITED_YEARLY_PRICE_ID', productEnv: 'STRIPE_UNLIMITED_PRODUCT_ID' },
  ];

  const plans: EnvPlan[] = [];
  for (const def of defs) {
    const priceId = process.env[def.priceEnv];
    const productId = process.env[def.productEnv];
    if (!priceId || !productId) {
      logger.warn(`stripe-plans: ${def.priceEnv}/${def.productEnv} not set — "${def.name}" plan unavailable`);
      continue;
    }
    const base = { key: def.key, name: def.name, productId, sortOrder: def.sortOrder, maxMarketplaces: def.maxMarketplaces };
    plans.push({ ...base, priceId, interval: 'month', trialPeriodDays: TRIAL_PERIOD_DAYS });

    // Yearly is a second Price on the same Product; optional per tier.
    const yearlyPriceId = process.env[def.yearlyPriceEnv];
    if (yearlyPriceId) {
      plans.push({ ...base, priceId: yearlyPriceId, interval: 'year', trialPeriodDays: YEARLY_TRIAL_PERIOD_DAYS });
    }
  }
  return plans;
}

export function getEnvPlans(): EnvPlan[] {
  // Re-read each call so tests/env reloads are picked up; trivial cost.
  return buildEnvPlans();
}

export function getEnvPlanByPriceId(priceId: string): EnvPlan | null {
  return getEnvPlans().find((p) => p.priceId === priceId) ?? null;
}

export function getEnvPlanByKey(key: PlanName, interval: BillingInterval = 'month'): EnvPlan | null {
  return getEnvPlans().find((p) => p.key === key && p.interval === interval) ?? null;
}

export function isEnvPlanPrice(priceId: string): boolean {
  return getEnvPlanByPriceId(priceId) !== null;
}

/**
 * Retired price IDs (the old Pro / Management packages) that existing customers
 * may still be subscribed to. They are not purchasable, but they must still
 * resolve to a tier so a grandfathered subscriber is never under-provisioned.
 *
 * Set STRIPE_LEGACY_PRICE_IDS to a comma-separated list; all of them map to the
 * top tier.
 */
function getLegacyPriceIds(): string[] {
  return (process.env['STRIPE_LEGACY_PRICE_IDS'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Authoritative tier resolver: a Stripe price ID always identifies exactly one
 * package. Prefer this over normalizePlanName(), which matches on the Stripe
 * product's display name and therefore breaks whenever that name is edited.
 */
export function resolvePlanKeyByPriceId(priceId: string | null | undefined): PlanName | null {
  if (!priceId) return null;
  const envPlan = getEnvPlanByPriceId(priceId);
  if (envPlan) return envPlan.key;
  if (getLegacyPriceIds().includes(priceId)) return 'unlimited';
  return null;
}

/** Marketplaces included in a tier. -1 = unlimited. */
export function getMaxMarketplaces(plan: PlanName): number {
  return getPlanLimits(plan).max_marketplaces;
}

// ── Formatted plans (client display shape) ────────────────────────────────────

const PLAN_CACHE_TTL_MS = 10 * 60 * 1000;
let cachedPlans: FormattedPlan[] | null = null;
let cachedAt = 0;
// Single-flight: concurrent cache misses (the billing page, the onboarding step
// and the pricing page can all ask at once) share one Stripe round instead of
// each starting their own.
let plansInFlight: Promise<FormattedPlan[]> | null = null;

/**
 * Stripe Price/Product reads for the catalogue, memoised for the plan-cache TTL.
 *
 * ensureDbPlans and getFormattedPlans both need the same objects for every
 * registry entry; without the memo a cold start fetched each one twice, one
 * plan at a time. Only successful reads are kept — a failed read is retried on
 * the next call.
 */
const stripeObjectCache = new Map<string, { at: number; value: Promise<unknown> }>();

function memoStripe<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = stripeObjectCache.get(key);
  if (hit && Date.now() - hit.at < PLAN_CACHE_TTL_MS) return hit.value as Promise<T>;
  const value = load();
  stripeObjectCache.set(key, { at: Date.now(), value });
  value.catch(() => {
    if (stripeObjectCache.get(key)?.value === value) stripeObjectCache.delete(key);
  });
  return value;
}

const getPriceCached = (priceId: string) =>
  memoStripe(`price:${priceId}`, () => stripeClient.getPrice(priceId));
const getProductCached = (productId: string) =>
  memoStripe(`product:${productId}`, () => stripeClient.getProduct(productId));

/**
 * Drop the formatted-plan cache and the ensureDbPlans latch so the next call
 * re-reads Stripe. Without this a price/product edit takes up to 10 minutes (or
 * a process restart) to surface.
 */
export function invalidatePlanCache(): void {
  cachedPlans = null;
  cachedAt = 0;
  dbPlansSeeded = false;
  dbPlansLastAttemptAt = 0;
  stripeObjectCache.clear();
}

function billingIntervalDescription(interval: string): string {
  return interval === 'year' ? 'Yearly' : 'Monthly';
}

function extractFeatures(product: {
  marketing_features?: Array<{ name?: string | null }>;
  metadata?: Record<string, string>;
}): string[] {
  const marketing = (product.marketing_features ?? [])
    .map((f) => f.name ?? '')
    .filter(Boolean);
  if (marketing.length > 0) return marketing;

  const raw = product.metadata?.['features'];
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // metadata.features may be a plain comma-separated string
      return raw.split(',').map((s) => s.trim()).filter(Boolean);
    }
  }
  return [];
}

/**
 * Build the plan list the client renders, with live pricing from Stripe.
 * Results are cached for 10 minutes. Falls back to DB rows if Stripe is down.
 */
export async function getFormattedPlans(): Promise<FormattedPlan[]> {
  if (cachedPlans && Date.now() - cachedAt < PLAN_CACHE_TTL_MS) return cachedPlans;
  if (plansInFlight) return plansInFlight;
  plansInFlight = loadFormattedPlans().finally(() => {
    plansInFlight = null;
  });
  return plansInFlight;
}

/**
 * Every registry entry is loaded concurrently. This used to walk the (up to
 * eight) entries one at a time — two Stripe calls plus a DB read each — so a
 * cold cache alone cost several seconds of Settings → Subscription Plan load.
 */
async function loadFormattedPlans(): Promise<FormattedPlan[]> {
  const now = Date.now();
  const envPlans = getEnvPlans();

  const loaded = await Promise.all(envPlans.map((envPlan) => loadFormattedPlan(envPlan)));
  const plans = loaded.filter((p): p is FormattedPlan => p !== null);

  plans.sort(
    (a, b) =>
      (a.billing_interval === b.billing_interval ? 0 : a.billing_interval === 'month' ? -1 : 1) ||
      a.price - b.price,
  );

  // Only cache a complete list — a partial result (some tiers failed to load
  // from Stripe and had no DB row to fall back on) would otherwise be served as
  // the whole catalogue for the next 10 minutes.
  if (plans.length === envPlans.length && plans.length > 0) {
    cachedPlans = plans;
    cachedAt = now;
  }
  return plans;
}

/** One registry entry with live Stripe pricing, or its mirrored DB row as a fallback. */
async function loadFormattedPlan(envPlan: EnvPlan): Promise<FormattedPlan | null> {
    try {
      const [price, product] = await Promise.all([
        getPriceCached(envPlan.priceId),
        getProductCached(envPlan.productId),
      ]);

      // The registry's interval decides which toggle a price appears under, so a
      // price pasted into the wrong env var is surfaced rather than mis-shelved silently.
      const interval = envPlan.interval;
      const stripeInterval = price.recurring?.interval ?? 'month';
      if (stripeInterval !== interval) {
        logger.error(
          `stripe-plans: ${envPlan.priceId} is billed per ${stripeInterval} in Stripe but configured as ` +
            `the ${interval}ly "${envPlan.name}" price — check the env vars.`,
        );
      }
      const amount = (price.unit_amount ?? 0) / 100;
      const currency = (price.currency ?? 'usd').toUpperCase();
      const dbPlan = await subscriptionRepository.getPlanByStripePrice(envPlan.priceId);

      return {
        id: dbPlan?.id ?? 0,
        key: envPlan.key,
        name: product.name || envPlan.name,
        stripe_price_id: envPlan.priceId,
        billing_interval: interval,
        billing_interval_description: billingIntervalDescription(interval),
        price: amount,
        formatted_price: currency === 'USD' ? `$${amount.toFixed(2)}` : `${amount.toFixed(2)} ${currency}`,
        currency,
        trial_period_days: envPlan.trialPeriodDays,
        has_trial: envPlan.trialPeriodDays > 0,
        max_marketplaces: envPlan.maxMarketplaces,
        features: extractFeatures(product),
      };
    } catch (err) {
      logger.error(`stripe-plans: failed to load "${envPlan.name}" from Stripe: ${String(err)}`);
      // Fallback: serve from the mirrored DB row so the page still renders
      const dbPlan = await subscriptionRepository.getPlanByStripePrice(envPlan.priceId);
      if (dbPlan) {
        const interval = envPlan.interval;
        const amount = Number(
          (interval === 'year' ? dbPlan.price_yearly : dbPlan.price_monthly) ?? 0,
        );
        return {
          id: dbPlan.id,
          key: envPlan.key,
          name: dbPlan.name,
          stripe_price_id: envPlan.priceId,
          billing_interval: interval,
          billing_interval_description: billingIntervalDescription(interval),
          price: amount,
          formatted_price: `$${amount.toFixed(2)}`,
          currency: dbPlan.currency ?? 'USD',
          trial_period_days: envPlan.trialPeriodDays,
          has_trial: envPlan.trialPeriodDays > 0,
          max_marketplaces: envPlan.maxMarketplaces,
          features: extractFeatures({ metadata: { features: dbPlan.features ?? '' } }),
        };
      }
      return null;
    }
}

// ── DB mirroring ──────────────────────────────────────────────────────────────

/**
 * Unwrap a database error into something diagnosable.
 *
 * Drizzle wraps driver errors and its `message` shows only the SQL text — so a
 * log line tells you a query failed but never why. The mysql2 error hangs off
 * `cause` and carries the fields that actually identify the problem
 * (`ER_BAD_FIELD_ERROR`, `ER_DUP_ENTRY`, `ER_NO_DEFAULT_FOR_FIELD`, …).
 */
function describeDbError(err: unknown): string {
  const cause = (err as { cause?: unknown })?.cause as
    | { code?: string; errno?: number; sqlMessage?: string }
    | undefined;
  if (cause?.sqlMessage || cause?.code) {
    return `${cause.code ?? 'DB_ERROR'}${cause.errno ? ` (${cause.errno})` : ''}: ${cause.sqlMessage ?? ''}`.trim();
  }
  return err instanceof Error ? err.message : String(err);
}

let dbPlansSeeded = false;
// Concurrent callers share one mirroring pass instead of each running their own.
let dbPlansInFlight: Promise<void> | null = null;
// When the last pass started; only consulted by the display path (below).
let dbPlansLastAttemptAt = 0;
const DB_PLANS_DISPLAY_RETRY_MS = 60 * 1000;

/**
 * Mirror the env-defined plans into `subscription_plans` (keyed by
 * stripe_price_id) so webhook handlers resolve plan_id FKs and trial days from
 * the DB exactly as before. Idempotent; runs once per process (re-runs after a
 * failure).
 */
export async function ensureDbPlans(): Promise<void> {
  if (dbPlansSeeded) return;
  if (dbPlansInFlight) return dbPlansInFlight;
  dbPlansLastAttemptAt = Date.now();
  dbPlansInFlight = mirrorDbPlans().finally(() => {
    dbPlansInFlight = null;
  });
  return dbPlansInFlight;
}

/**
 * ensureDbPlans for the plan-catalogue READ path (GET /subscription/plans).
 *
 * When the mirror cannot complete (one tier's row keeps failing), the latch never
 * sets and every call re-runs the whole pass — Stripe reads for every tier plus a
 * DB upsert each — which put that cost on every billing-page load. Here a failed
 * pass is retried at most once a minute. Billing paths (checkout, webhooks, trial
 * start) keep calling ensureDbPlans directly, so their retry behaviour is unchanged.
 */
export async function ensureDbPlansForDisplay(): Promise<void> {
  if (dbPlansSeeded) return;
  if (dbPlansInFlight) return dbPlansInFlight;
  if (dbPlansLastAttemptAt && Date.now() - dbPlansLastAttemptAt < DB_PLANS_DISPLAY_RETRY_MS) return;
  return ensureDbPlans();
}

async function mirrorDbPlans(): Promise<void> {
  const envPlans = getEnvPlans();
  if (envPlans.length === 0) return;

  let seeded = 0;

  try {
    // Self-provision the main-DB table — startup schema sync is not wired in,
    // so older databases may predate it. No-op when the table exists.
    const { pool } = await import('../config/db.js');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS subscription_plans (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        stripe_price_id VARCHAR(100) NULL,
        stripe_product_id VARCHAR(100) NULL,
        description TEXT NULL,
        price_monthly DECIMAL(10,2) NULL,
        price_yearly DECIMAL(10,2) NULL,
        currency VARCHAR(3) DEFAULT 'USD',
        billing_interval VARCHAR(20) NULL,
        trial_period_days INT DEFAULT 0,
        features TEXT NULL,
        max_users INT DEFAULT 1,
        max_projects INT DEFAULT 10,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        sort_order INT DEFAULT 0,
        created_at INT NOT NULL,
        updated_at INT NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // Tiers are mirrored concurrently (each upserts its own stripe_price_id row);
    // one at a time, a cold start spent several seconds here.
    await Promise.all(envPlans.map(async (envPlan) => {
      let interval = 'month';
      let amount = 0;
      let currency = 'USD';
      let name = envPlan.name;
      let features: string | null = null;
      try {
        const [price, product] = await Promise.all([
          getPriceCached(envPlan.priceId),
          getProductCached(envPlan.productId),
        ]);
        interval = price.recurring?.interval ?? 'month';
        amount = (price.unit_amount ?? 0) / 100;
        currency = (price.currency ?? 'usd').toUpperCase();
        name = product.name || envPlan.name;
        const featureList = extractFeatures(product);
        features = featureList.length > 0 ? JSON.stringify(featureList) : null;
      } catch (err) {
        logger.warn(`stripe-plans: seeding "${envPlan.name}" without live Stripe data: ${String(err)}`);
      }
      // Both prices share one Product name; tell the two catalogue rows apart.
      if (envPlan.interval === 'year') name = `${name} (Yearly)`;

      const limits = getPlanLimits(envPlan.key);
      // Per-plan try/catch: one bad row must not abort the other three. The old
      // shared try meant a single failure left the catalogue completely empty,
      // which in turn made every new subscription fall back to a wrong plan_id.
      try {
        await subscriptionRepository.upsertPlanByStripePrice({
          name,
          stripe_price_id: envPlan.priceId,
          stripe_product_id: envPlan.productId,
          // 0.00 rather than null for the unused interval: both columns are
          // NOT NULL in the production table (created by the legacy PHP app),
          // even though the Drizzle model declares them nullable. Since every
          // package is monthly, passing null for price_yearly failed every
          // insert with ER_BAD_NULL_ERROR and left the catalogue empty.
          price_monthly: interval === 'month' ? amount.toFixed(2) : '0.00',
          price_yearly: interval === 'year' ? amount.toFixed(2) : '0.00',
          currency,
          billing_interval: interval,
          trial_period_days: envPlan.trialPeriodDays,
          features,
          max_users: limits.max_users,
          max_projects: limits.max_projects,
          is_active: true,
          sort_order: envPlan.interval === 'year' ? envPlan.sortOrder + 10 : envPlan.sortOrder,
        });
        seeded++;
      } catch (err) {
        // Drizzle wraps the driver error and its message shows only the SQL, so
        // unwrap `cause` for the MySQL code/message that says what's actually
        // wrong (unknown column, duplicate key, bad default…).
        logger.error(
          `stripe-plans: could not mirror "${envPlan.name}" (${envPlan.priceId}): ${describeDbError(err)}`,
        );
      }
    }));

    // Mirror the RETIRED prices too, marked inactive.
    //
    // A grandfathered subscription needs a real row to resolve against. Without
    // one, getPlanByStripePrice returns null, plan_id falls back to the "unknown"
    // sentinel, and getSubscriptionDetails then computes is_legacy_plan = false —
    // silently hiding the "move to a current plan" prompt from exactly the
    // customers it exists for. Inactive keeps them out of the purchasable
    // catalogue while still resolving.
    await Promise.all(getLegacyPriceIds().map(async (priceId) => {
      let name = 'Legacy plan';
      let amount = 0;
      let interval = 'month';
      let currency = 'USD';
      let productId = '';
      try {
        const price = await getPriceCached(priceId);
        interval = price.recurring?.interval ?? 'month';
        amount = (price.unit_amount ?? 0) / 100;
        currency = (price.currency ?? 'usd').toUpperCase();
        productId = typeof price.product === 'string' ? price.product : (price.product?.id ?? '');
        if (productId) name = (await getProductCached(productId)).name || name;
      } catch (err) {
        logger.warn(`stripe-plans: legacy price ${priceId} not readable from Stripe: ${String(err)}`);
      }
      try {
        await subscriptionRepository.upsertPlanByStripePrice({
          name,
          stripe_price_id: priceId,
          stripe_product_id: productId || 'unknown',
          price_monthly: interval === 'month' ? amount.toFixed(2) : '0.00',
          price_yearly: interval === 'year' ? amount.toFixed(2) : '0.00',
          currency,
          billing_interval: interval,
          trial_period_days: 0,
          features: null,
          is_active: false,
          sort_order: 99,
        });
      } catch (err) {
        logger.error(`stripe-plans: could not mirror legacy price ${priceId}: ${describeDbError(err)}`);
      }
    }));

    // Retire any plan row that is no longer in the registry (the old Pro /
    // Management packages). Grandfathered subscribers keep their subscription —
    // the row stays for FK resolution, it just stops being offered.
    await subscriptionRepository.deactivatePlansNotIn(envPlans.map((p) => p.priceId));

    // Only latch when every plan actually landed. Latching on a partial result
    // would freeze the broken catalogue in place until the next restart.
    if (seeded === envPlans.length) {
      dbPlansSeeded = true;
      logger.info(`stripe-plans: mirrored ${seeded} env plan(s) into subscription_plans`);
    } else {
      logger.error(
        `stripe-plans: only ${seeded}/${envPlans.length} plans mirrored — subscriptions on the ` +
          'missing plans cannot resolve a plan_id. Will retry on the next call.',
      );
    }
  } catch (err) {
    logger.error(`stripe-plans: failed to mirror plans into DB: ${describeDbError(err)}`);
  }
}
