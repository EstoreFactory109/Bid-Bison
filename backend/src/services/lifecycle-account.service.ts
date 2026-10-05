/**
 * Account facts the lifecycle flows decide on: which marketplace a user's
 * numbers come from, whether they have a card and automation on (flow 2's exit,
 * flow 3's entry), their target ACoS, and what BidBison costs them.
 *
 * Every "is it true?" answer is three-valued. null means "could not tell" (a
 * tenant DB or Stripe call failed), and callers treat it as "send nothing this
 * time" rather than guessing — a nudge to add a card, sent to someone who has
 * one because Stripe timed out, is the kind of email the spec exists to prevent.
 */

import type { RowDataPacket } from 'mysql2/promise';
import type { User } from '../models/user.model.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { stripeClient } from '../lib/stripe.client.js';
import { getFormattedPlans, DEFAULT_TRIAL_PLAN_KEY } from '../lib/stripe-plans.js';
import { getExchangeRates } from '../lib/exchange-rate.client.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { USER_TYPE } from '../constants/user-types.js';
import { logger } from '../utils/logger.js';

const STRATEGY_RULE_MODE = 'AI_STRATEGY';

/** 30% — the default target ACoS the agency strategy broadcast already uses. */
export const DEFAULT_TARGET_ACOS = 30;

/**
 * Self-serve sellers only. Admins and agencies have no flow of their own, and
 * agency-managed clients (parent != 0) are connected and paid for by their
 * agency, so "add a card" and "your trial" emails are wrong for them.
 */
export function isLifecycleAccount(user: Pick<User, 'user_type' | 'parent' | 'deleted_at'>): boolean {
  if (user.deleted_at) return false;
  if (Number(user.parent ?? 0) !== 0) return false;
  return user.user_type === USER_TYPE.ROLE_SELLER || user.user_type === USER_TYPE.ROLE_ORGANIZATION;
}

/**
 * The marketplace whose numbers a user's emails quote: the one they chose as
 * default, else their first connected ads marketplace.
 */
export async function primaryMarketplace(user: Pick<User, 'default_marketplace' | 'db_name'>): Promise<string | null> {
  if (user.default_marketplace && getMarketplaceById(user.default_marketplace)) return user.default_marketplace;
  if (!user.db_name) return null;
  try {
    const [rows] = await getTenantPool(user.db_name).query<RowDataPacket[]>(
      `SELECT marketplace_id FROM user_credentials
        WHERE status = 1 AND credential_type = 'Advertising-API' AND marketplace_id IS NOT NULL
        ORDER BY id ASC LIMIT 1`,
    );
    const id = rows[0]?.['marketplace_id'];
    return id ? String(id) : null;
  } catch {
    return null;
  }
}

export function currencyFor(marketplaceId: string): string | null {
  return getMarketplaceById(marketplaceId)?.currency_code ?? null;
}

export async function hasCardOnFile(user: Pick<User, 'stripe_id'>): Promise<boolean | null> {
  if (!user.stripe_id) return false;
  return stripeClient.hasPaymentMethodOrUnknown(user.stripe_id);
}

/**
 * Whether BidBison is managing anything: Autopilot in auto mode and not paused,
 * or any scheduled rule / AI strategy switched on (manual rules run only on
 * demand, so they do not count). The same set rule evaluation actually runs.
 */
export async function isAutomationOn(dbName: string | null | undefined): Promise<boolean | null> {
  if (!dbName) return false;
  const pool = getTenantPool(dbName);
  try {
    const [autopilot] = await pool.query<RowDataPacket[]>(
      `SELECT 1 FROM autopilot_settings WHERE mode = 'auto' AND paused_at IS NULL LIMIT 1`,
    ).catch((err: { code?: string }) => {
      if (err?.code === 'ER_NO_SUCH_TABLE') return [[] as RowDataPacket[]];
      throw err;
    });
    if ((autopilot as RowDataPacket[]).length) return true;

    const [rules] = await pool.query<RowDataPacket[]>(
      `SELECT 1 FROM master_rule_data
        WHERE deleted_at IS NULL AND rule_status = 'ACTIVE' AND COALESCE(rule_mode, '') <> 'manual'
        LIMIT 1`,
    );
    return rules.length > 0;
  } catch (err) {
    logger.warn(`lifecycle: automation check failed for ${dbName}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** Flow 2's goal and flow 3's entry: a card on file AND automation switched on. */
export async function isActivated(user: Pick<User, 'stripe_id' | 'db_name'>): Promise<boolean | null> {
  const card = await hasCardOnFile(user);
  if (card === false) return false;
  const automation = await isAutomationOn(user.db_name);
  if (automation === false) return false;
  return card === null || automation === null ? null : true;
}

/**
 * The seller's target ACoS (percent) for a marketplace: Autopilot's setting,
 * else their most recently changed active AI strategy's, else the default —
 * LIFECYCLE_DEFAULT_TARGET_ACOS when set, otherwise DEFAULT_TARGET_ACOS.
 */
export async function targetAcos(dbName: string, marketplaceId: string): Promise<number | null> {
  const pool = getTenantPool(dbName);
  try {
    const [autopilot] = await pool.query<RowDataPacket[]>(
      'SELECT target_acos FROM autopilot_settings WHERE marketplace_id = ? LIMIT 1',
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[]]);
    const fromAutopilot = Number((autopilot as RowDataPacket[])[0]?.['target_acos']);
    if (fromAutopilot > 0) return fromAutopilot;

    const [strategies] = await pool.query<RowDataPacket[]>(
      `SELECT description FROM master_rule_data
        WHERE marketplace_id = ? AND rule_mode = ? AND rule_status = 'ACTIVE' AND deleted_at IS NULL
        ORDER BY updated_at DESC`,
      [marketplaceId, STRATEGY_RULE_MODE],
    ).catch(() => [[] as RowDataPacket[]]);
    for (const row of strategies as RowDataPacket[]) {
      try {
        const t = Number((JSON.parse(String(row['description'] ?? '{}')) as { target_acos?: unknown }).target_acos);
        if (t > 0) return t;
      } catch { /* not a strategy description */ }
    }
  } catch { /* fall through to the default */ }

  const configured = Number(process.env['LIFECYCLE_DEFAULT_TARGET_ACOS']);
  return configured > 0 ? configured : DEFAULT_TARGET_ACOS;
}

/** `usd` converted into `currency` at the day's rate; null when there is no rate. */
export async function fromUsd(usd: number, currency: string): Promise<number | null> {
  const target = currency.toUpperCase();
  if (target === 'USD') return usd;
  const rates = await getExchangeRates({ USD: 1 });
  const rate = rates[target];
  return rate ? usd * rate : null;
}

/**
 * Whether the seller uses FBA — for the Refunzo cross sell (an FBA product).
 * Same signal the inventory guard uses: a listing whose fulfillment channel is
 * Amazon's ("AMAZON_NA", "AMAZON_EU", …), or an order fulfilled by Amazon.
 * null when the tenant DB cannot be read.
 */
export async function usesFba(dbName: string | null | undefined): Promise<boolean | null> {
  if (!dbName) return false;
  const pool = getTenantPool(dbName);
  try {
    const [listings] = await pool.query<RowDataPacket[]>(
      `SELECT 1 FROM product_report_data WHERE UPPER(fulfillment_channel) LIKE 'AMAZON%' LIMIT 1`,
    );
    if (listings.length) return true;
    const [orders] = await pool.query<RowDataPacket[]>(
      `SELECT 1 FROM order_report_data WHERE UPPER(fulfillment_channel) IN ('AMAZON', 'AFN') LIMIT 1`,
    );
    return orders.length > 0;
  } catch (err) {
    logger.warn(`lifecycle: FBA check failed for ${dbName}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * What BidBison costs this user per month, in `currency`: their own
 * subscription's price, else the tier a new trial starts on. Converted from the
 * billing currency at the day's rate, because the email sets it next to ad
 * spend in the marketplace's currency. null when the price or rate is unknown.
 */
export async function planMonthlyPrice(
  user: Pick<User, 'id' | 'db_name'>,
  currency: string,
): Promise<number | null> {
  let amount: number | null = null;
  let billedIn = 'USD';

  if (user.db_name) {
    const sub = await subscriptionRepository.getSubscription(user.db_name, String(user.id)).catch(() => null);
    const subAmount = Number(sub?.amount);
    if (subAmount > 0) {
      amount = String(sub?.billing_interval ?? '').toLowerCase() === 'year' ? subAmount / 12 : subAmount;
      billedIn = String(sub?.currency ?? 'usd').toUpperCase();
    }
  }
  if (amount === null) {
    const plans = await getFormattedPlans().catch(() => []);
    const plan = plans.find((p) => p.key === DEFAULT_TRIAL_PLAN_KEY && p.billing_interval === 'month')
      ?? plans.find((p) => p.key === DEFAULT_TRIAL_PLAN_KEY);
    if (plan && plan.price > 0) {
      amount = plan.billing_interval === 'year' ? plan.price / 12 : plan.price;
      billedIn = String(plan.currency || 'usd').toUpperCase();
    }
  }
  if (amount === null) return null;

  const target = currency.toUpperCase();
  if (billedIn === target) return amount;
  const rates = await getExchangeRates({ USD: 1 });
  const from = rates[billedIn];
  const to = rates[target];
  return from && to ? (amount / from) * to : null;
}
