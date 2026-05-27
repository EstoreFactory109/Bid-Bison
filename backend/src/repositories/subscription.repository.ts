import { db } from '../config/db.js';
import { users, subscriptionPlans } from '../db/schema.js';
import { eq } from 'drizzle-orm';
import { getTenantPool } from '../lib/tenant-db.js';
import { parseUserId } from '../lib/user-id.js';
import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import type {
  SubscriptionPlan,
  UserSubscriptionRecord,
  SubscriptionStatus,
  BillingInterval,
  UsageFeature,
} from '../types/advertising.types.js';

// ── Main DB (Drizzle) ────────────────────────────────────────────────────────

async function getPlans(): Promise<SubscriptionPlan[]> {
  const rows = await db
    .select()
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.is_active, true))
    .orderBy(subscriptionPlans.sort_order);
  return rows as SubscriptionPlan[];
}

async function getPlanByStripePrice(priceId: string): Promise<SubscriptionPlan | null> {
  const rows = await db
    .select()
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.stripe_price_id, priceId))
    .limit(1);
  return (rows[0] as SubscriptionPlan) ?? null;
}

async function getPlanById(id: number): Promise<SubscriptionPlan | null> {
  const rows = await db
    .select()
    .from(subscriptionPlans)
    .where(eq(subscriptionPlans.id, id))
    .limit(1);
  return (rows[0] as SubscriptionPlan) ?? null;
}

async function getUserStripeInfo(
  userId: string | number,
): Promise<{ stripe_id: string | null; stripe_status: string | null } | null> {
  const id = parseUserId(userId);
  if (id === null) return null;
  const rows = await db
    .select({ stripe_id: users.stripe_id, stripe_status: users.stripe_status })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  return rows[0] ?? null;
}

async function updateUserStripeInfo(
  userId: string | number,
  stripeId: string,
  stripeStatus: string,
): Promise<void> {
  const id = parseUserId(userId);
  if (id === null) return;
  await db
    .update(users)
    .set({ stripe_id: stripeId, stripe_status: stripeStatus })
    .where(eq(users.id, id));
}

async function updateUserStripeStatus(userId: string | number, stripeStatus: string): Promise<void> {
  const id = parseUserId(userId);
  if (id === null) return;
  await db.update(users).set({ stripe_status: stripeStatus }).where(eq(users.id, id));
}

// ── Tenant DB (pool queries) ──────────────────────────────────────────────────

async function getSubscription(
  dbName: string,
  userId: string,
): Promise<UserSubscriptionRecord | null> {
  const pool = getTenantPool(dbName);
  const result = await pool
    .query<RowDataPacket[]>(
      `SELECT * FROM user_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`,
      [userId],
    )
    .catch(() => null);
  if (!result) return null;
  const row = result[0][0];
  return (row as UserSubscriptionRecord) ?? null;
}

async function upsertSubscription(
  dbName: string,
  data: {
    user_id: string;
    plan_id: number;
    stripe_subscription_id: string;
    stripe_customer_id: string;
    status: SubscriptionStatus;
    current_period_start: number;
    current_period_end: number;
    trial_start?: number | null;
    trial_end?: number | null;
    cancel_at_period_end?: boolean;
    billing_interval: BillingInterval;
    amount: string;
    currency: string;
    metadata?: string | null;
  },
): Promise<number | null> {
  const pool = getTenantPool(dbName);
  const now = Math.floor(Date.now() / 1000);
  const result = await pool
    .query<ResultSetHeader>(
      `INSERT INTO user_subscriptions
         (user_id, plan_id, stripe_subscription_id, stripe_customer_id, status,
          current_period_start, current_period_end, trial_start, trial_end,
          cancel_at_period_end, billing_interval, amount, currency, metadata,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         status = VALUES(status),
         plan_id = VALUES(plan_id),
         current_period_start = VALUES(current_period_start),
         current_period_end = VALUES(current_period_end),
         trial_start = VALUES(trial_start),
         trial_end = VALUES(trial_end),
         cancel_at_period_end = VALUES(cancel_at_period_end),
         billing_interval = VALUES(billing_interval),
         amount = VALUES(amount),
         metadata = VALUES(metadata),
         updated_at = VALUES(updated_at)`,
      [
        data.user_id,
        data.plan_id,
        data.stripe_subscription_id,
        data.stripe_customer_id,
        data.status,
        data.current_period_start,
        data.current_period_end,
        data.trial_start ?? null,
        data.trial_end ?? null,
        data.cancel_at_period_end ? 1 : 0,
        data.billing_interval,
        data.amount,
        data.currency,
        data.metadata ?? null,
        now,
        now,
      ],
    )
    .catch(() => null);
  return result ? result[0].insertId : null;
}

async function updateSubscriptionStatus(
  dbName: string,
  stripeSubscriptionId: string,
  status: SubscriptionStatus,
  extra?: { cancel_at_period_end?: boolean; canceled_at?: number | null },
): Promise<void> {
  const pool = getTenantPool(dbName);
  const now = Math.floor(Date.now() / 1000);
  if (extra) {
    await pool
      .query(
        `UPDATE user_subscriptions
         SET status = ?, cancel_at_period_end = ?, canceled_at = ?, updated_at = ?
         WHERE stripe_subscription_id = ?`,
        [
          status,
          extra.cancel_at_period_end ? 1 : 0,
          extra.canceled_at ?? null,
          now,
          stripeSubscriptionId,
        ],
      )
      .catch(() => null);
  } else {
    await pool
      .query(
        `UPDATE user_subscriptions SET status = ?, updated_at = ? WHERE stripe_subscription_id = ?`,
        [status, now, stripeSubscriptionId],
      )
      .catch(() => null);
  }
}

async function saveInvoice(
  dbName: string,
  data: {
    user_id: string;
    subscription_id: number;
    stripe_invoice_id: string;
    stripe_payment_intent_id?: string | null;
    number?: string | null;
    amount_due: number;
    amount_paid: number;
    currency: string;
    status: string;
    billing_reason?: string | null;
    due_date?: number | null;
    paid_at?: number | null;
    metadata?: string | null;
  },
): Promise<void> {
  const pool = getTenantPool(dbName);
  const now = Math.floor(Date.now() / 1000);
  await pool
    .query(
      `INSERT INTO subscription_invoices
         (user_id, subscription_id, stripe_invoice_id, stripe_payment_intent_id,
          number, amount_due, amount_paid, currency, status, billing_reason,
          due_date, paid_at, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         status = VALUES(status),
         amount_paid = VALUES(amount_paid),
         paid_at = VALUES(paid_at),
         updated_at = VALUES(updated_at)`,
      [
        data.user_id,
        data.subscription_id,
        data.stripe_invoice_id,
        data.stripe_payment_intent_id ?? null,
        data.number ?? null,
        data.amount_due,
        data.amount_paid,
        data.currency,
        data.status,
        data.billing_reason ?? null,
        data.due_date ?? null,
        data.paid_at ?? null,
        data.metadata ?? null,
        now,
        now,
      ],
    )
    .catch(() => null);
}

async function getUsageRows(
  dbName: string,
  userId: string,
): Promise<RowDataPacket[]> {
  const pool = getTenantPool(dbName);
  const result = await pool
    .query<RowDataPacket[]>(
      `SELECT feature, usage_count, \`limit\`, period_start, period_end
       FROM subscription_usage WHERE user_id = ?`,
      [userId],
    )
    .catch(() => null);
  return result ? (result[0] as RowDataPacket[]) : [];
}

async function upsertUsage(
  dbName: string,
  data: {
    user_id: string;
    subscription_id: number;
    feature: UsageFeature;
    usage_count: number;
    limit: number;
    period_start: number;
    period_end: number;
  },
): Promise<void> {
  const pool = getTenantPool(dbName);
  const now = Math.floor(Date.now() / 1000);
  await pool
    .query(
      `INSERT INTO subscription_usage
         (user_id, subscription_id, feature, usage_count, \`limit\`, period_start, period_end, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         usage_count = VALUES(usage_count),
         \`limit\` = VALUES(\`limit\`),
         period_start = VALUES(period_start),
         period_end = VALUES(period_end),
         updated_at = ?`,
      [
        data.user_id,
        data.subscription_id,
        data.feature,
        data.usage_count,
        data.limit,
        data.period_start,
        data.period_end,
        now,
        now,
        now,
      ],
    )
    .catch(() => null);
}

async function incrementUsage(
  dbName: string,
  userId: string,
  feature: UsageFeature,
  amount = 1,
): Promise<void> {
  const pool = getTenantPool(dbName);
  const now = Math.floor(Date.now() / 1000);
  await pool
    .query(
      `UPDATE subscription_usage SET usage_count = usage_count + ?, updated_at = ?
       WHERE user_id = ? AND feature = ?`,
      [amount, now, userId, feature],
    )
    .catch(() => null);
}

async function insertPlan(data: {
  name: string;
  stripe_price_id?: string | null;
  stripe_product_id?: string | null;
  description?: string | null;
  price_monthly?: string | null;
  price_yearly?: string | null;
  currency?: string;
  billing_interval?: string | null;
  trial_period_days?: number;
  features?: string | null;
  max_users?: number;
  max_projects?: number;
  is_active?: boolean;
  sort_order?: number;
}): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db.insert(subscriptionPlans).values({
    name: data.name,
    stripe_price_id: data.stripe_price_id ?? null,
    stripe_product_id: data.stripe_product_id ?? null,
    description: data.description ?? null,
    price_monthly: data.price_monthly ?? null,
    price_yearly: data.price_yearly ?? null,
    currency: data.currency ?? 'USD',
    billing_interval: data.billing_interval ?? null,
    trial_period_days: data.trial_period_days ?? 0,
    features: data.features ?? null,
    max_users: data.max_users ?? 1,
    max_projects: data.max_projects ?? 10,
    is_active: data.is_active !== false,
    sort_order: data.sort_order ?? 0,
    created_at: now,
    updated_at: now,
  });
}

export const subscriptionRepository = {
  // Main DB
  getPlans,
  getPlanByStripePrice,
  getPlanById,
  getUserStripeInfo,
  updateUserStripeInfo,
  updateUserStripeStatus,
  insertPlan,
  // Tenant DB
  getSubscription,
  upsertSubscription,
  updateSubscriptionStatus,
  saveInvoice,
  getUsageRows,
  upsertUsage,
  incrementUsage,
};
