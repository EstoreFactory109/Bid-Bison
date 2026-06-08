import { stripeClient } from './stripe.client.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import { logger } from '../utils/logger.js';
import type { FormattedPlan } from '../types/advertising.types.js';

/**
 * Env-driven plan registry.
 *
 * The two purchasable packages (PRO and MANAGEMENT) are defined by environment
 * variables, not by hand-edited DB rows:
 *   STRIPE_PRO_PRICE_ID / STRIPE_PRO_PRODUCT_ID                 — 14-day free trial
 *   STRIPE_MANAGEMENT_PRICE_ID / STRIPE_MANAGEMENT_PRODUCT_ID   — no trial
 *
 * The registry is still mirrored into the `subscription_plans` table (see
 * ensureDbPlans) so webhook handlers can keep resolving plan_id foreign keys
 * via getPlanByStripePrice without any schema changes.
 */

export interface EnvPlan {
  key: 'pro' | 'management';
  name: string;
  priceId: string;
  productId: string;
  trialPeriodDays: number;
  sortOrder: number;
}

function buildEnvPlans(): EnvPlan[] {
  const defs: Array<Omit<EnvPlan, 'priceId' | 'productId'> & { priceEnv: string; productEnv: string }> = [
    { key: 'pro', name: 'Pro', trialPeriodDays: 14, sortOrder: 1, priceEnv: 'STRIPE_PRO_PRICE_ID', productEnv: 'STRIPE_PRO_PRODUCT_ID' },
    { key: 'management', name: 'Management', trialPeriodDays: 0, sortOrder: 2, priceEnv: 'STRIPE_MANAGEMENT_PRICE_ID', productEnv: 'STRIPE_MANAGEMENT_PRODUCT_ID' },
  ];

  const plans: EnvPlan[] = [];
  for (const def of defs) {
    const priceId = process.env[def.priceEnv];
    const productId = process.env[def.productEnv];
    if (!priceId || !productId) {
      logger.warn(`stripe-plans: ${def.priceEnv}/${def.productEnv} not set — "${def.name}" plan unavailable`);
      continue;
    }
    plans.push({
      key: def.key,
      name: def.name,
      priceId,
      productId,
      trialPeriodDays: def.trialPeriodDays,
      sortOrder: def.sortOrder,
    });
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

export function isEnvPlanPrice(priceId: string): boolean {
  return getEnvPlanByPriceId(priceId) !== null;
}

// ── Formatted plans (client display shape) ────────────────────────────────────

const PLAN_CACHE_TTL_MS = 10 * 60 * 1000;
let cachedPlans: FormattedPlan[] | null = null;
let cachedAt = 0;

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
  const now = Date.now();
  if (cachedPlans && now - cachedAt < PLAN_CACHE_TTL_MS) return cachedPlans;

  const envPlans = getEnvPlans();
  const plans: FormattedPlan[] = [];

  for (const envPlan of envPlans) {
    try {
      const [price, product] = await Promise.all([
        stripeClient.getPrice(envPlan.priceId),
        stripeClient.getProduct(envPlan.productId),
      ]);

      const interval = price.recurring?.interval ?? 'month';
      const amount = (price.unit_amount ?? 0) / 100;
      const currency = (price.currency ?? 'usd').toUpperCase();
      const dbPlan = await subscriptionRepository.getPlanByStripePrice(envPlan.priceId);

      plans.push({
        id: dbPlan?.id ?? 0,
        name: product.name || envPlan.name,
        stripe_price_id: envPlan.priceId,
        billing_interval: interval,
        billing_interval_description: billingIntervalDescription(interval),
        price: amount,
        formatted_price: currency === 'USD' ? `$${amount.toFixed(2)}` : `${amount.toFixed(2)} ${currency}`,
        currency,
        trial_period_days: envPlan.trialPeriodDays,
        has_trial: envPlan.trialPeriodDays > 0,
        features: extractFeatures(product),
      });
    } catch (err) {
      logger.error(`stripe-plans: failed to load "${envPlan.name}" from Stripe: ${String(err)}`);
      // Fallback: serve from the mirrored DB row so the page still renders
      const dbPlan = await subscriptionRepository.getPlanByStripePrice(envPlan.priceId);
      if (dbPlan) {
        const interval = dbPlan.billing_interval ?? 'month';
        const amount = Number(
          (interval === 'year' ? dbPlan.price_yearly : dbPlan.price_monthly) ?? 0,
        );
        plans.push({
          id: dbPlan.id,
          name: dbPlan.name,
          stripe_price_id: envPlan.priceId,
          billing_interval: interval,
          billing_interval_description: billingIntervalDescription(interval),
          price: amount,
          formatted_price: `$${amount.toFixed(2)}`,
          currency: dbPlan.currency ?? 'USD',
          trial_period_days: envPlan.trialPeriodDays,
          has_trial: envPlan.trialPeriodDays > 0,
          features: extractFeatures({ metadata: { features: dbPlan.features ?? '' } }),
        });
      }
    }
  }

  if (plans.length > 0) {
    cachedPlans = plans;
    cachedAt = now;
  }
  return plans;
}

// ── DB mirroring ──────────────────────────────────────────────────────────────

let dbPlansSeeded = false;

/**
 * Mirror the env-defined plans into `subscription_plans` (keyed by
 * stripe_price_id) so webhook handlers resolve plan_id FKs and trial days from
 * the DB exactly as before. Idempotent; runs once per process (re-runs after a
 * failure).
 */
export async function ensureDbPlans(): Promise<void> {
  if (dbPlansSeeded) return;

  const envPlans = getEnvPlans();
  if (envPlans.length === 0) return;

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

    for (const envPlan of envPlans) {
      let interval = 'month';
      let amount = 0;
      let currency = 'USD';
      let name = envPlan.name;
      let features: string | null = null;
      try {
        const [price, product] = await Promise.all([
          stripeClient.getPrice(envPlan.priceId),
          stripeClient.getProduct(envPlan.productId),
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

      await subscriptionRepository.upsertPlanByStripePrice({
        name,
        stripe_price_id: envPlan.priceId,
        stripe_product_id: envPlan.productId,
        price_monthly: interval === 'month' ? amount.toFixed(2) : null,
        price_yearly: interval === 'year' ? amount.toFixed(2) : null,
        currency,
        billing_interval: interval,
        trial_period_days: envPlan.trialPeriodDays,
        features,
        is_active: true,
        sort_order: envPlan.sortOrder,
      });
    }
    dbPlansSeeded = true;
    logger.info(`stripe-plans: mirrored ${envPlans.length} env plan(s) into subscription_plans`);
  } catch (err) {
    logger.error(`stripe-plans: failed to mirror plans into DB: ${String(err)}`);
  }
}
