import { db } from '../config/db.js';
import { users, subscriptionPlans, subscriptionCancellations, subscriptionPauses } from '../db/schema.js';
import { eq, and, or, ne, inArray, isNotNull, notInArray, gt, desc, isNull, count } from 'drizzle-orm';
import { getTenantPool } from '../lib/tenant-db.js';
import { parseUserId } from '../lib/user-id.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import type {
  SubscriptionPlan,
  UserSubscriptionRecord,
  SubscriptionStatus,
  BillingInterval,
  UsageFeature,
} from '../types/advertising.types.js';

// ── Main DB (Drizzle) ────────────────────────────────────────────────────────

/**
 * Append one cancellation record. Never updates or deletes: a user who cancels,
 * resubscribes and cancels again is two rows, which is what churn reporting wants.
 */
async function insertCancellation(
  data: typeof subscriptionCancellations.$inferInsert,
): Promise<void> {
  await db.insert(subscriptionCancellations).values(data);
}

/**
 * Whether a cancellation has already been recorded for this Stripe subscription.
 *
 * The in-app cancel writes its row (and sends the team notification) up front;
 * Stripe then fires customer.subscription.deleted for the same subscription —
 * immediately, or at period end. This is what lets the webhook notify only for
 * cancellations that did NOT come through the app (Stripe billing portal, Stripe
 * dashboard) instead of double-notifying every cancellation.
 */
async function hasCancellationRecord(stripeSubscriptionId: string): Promise<boolean> {
  if (!stripeSubscriptionId) return false;
  const rows = await db
    .select({ id: subscriptionCancellations.id })
    .from(subscriptionCancellations)
    .where(eq(subscriptionCancellations.stripe_subscription_id, stripeSubscriptionId))
    .limit(1);
  return rows.length > 0;
}

async function insertPause(data: typeof subscriptionPauses.$inferInsert): Promise<void> {
  await db.insert(subscriptionPauses).values(data);
}

/** Pauses this user started strictly after `sinceUnix` — the rolling-window count. */
async function countPausesSince(userId: string | number, sinceUnix: number): Promise<number> {
  const id = parseUserId(userId);
  if (id === null) return 0;
  const rows = await db
    .select({ n: count() })
    .from(subscriptionPauses)
    .where(and(eq(subscriptionPauses.user_id, id), gt(subscriptionPauses.paused_at, sinceUnix)));
  return Number(rows[0]?.n ?? 0);
}

/** Stamp the most recent still-open pause as resumed early. */
async function markLatestPauseResumed(userId: string | number, at: number): Promise<void> {
  const id = parseUserId(userId);
  if (id === null) return;
  const rows = await db
    .select({ id: subscriptionPauses.id })
    .from(subscriptionPauses)
    .where(and(
      eq(subscriptionPauses.user_id, id),
      isNull(subscriptionPauses.resumed_early_at),
      gt(subscriptionPauses.resumes_at, at),
    ))
    .orderBy(desc(subscriptionPauses.paused_at))
    .limit(1);
  const pauseId = rows[0]?.id;
  if (!pauseId) return;
  await db
    .update(subscriptionPauses)
    .set({ resumed_early_at: at })
    .where(eq(subscriptionPauses.id, pauseId));
}

async function setUserPausedUntil(userId: string | number, pausedUntil: number | null): Promise<void> {
  const id = parseUserId(userId);
  if (id === null) return;
  await db.update(users).set({ subscription_paused_until: pausedUntil }).where(eq(users.id, id));
}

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

/** Insert-or-update a plan row keyed by stripe_price_id (env-plan mirroring). */
async function upsertPlanByStripePrice(data: {
  name: string;
  stripe_price_id: string;
  stripe_product_id: string;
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
  const existing = await getPlanByStripePrice(data.stripe_price_id);
  const now = Math.floor(Date.now() / 1000);
  if (existing) {
    await db
      .update(subscriptionPlans)
      .set({
        name: data.name,
        stripe_product_id: data.stripe_product_id,
        // Never null — same NOT NULL constraint as on insert.
        price_monthly: data.price_monthly ?? '0.00',
        price_yearly: data.price_yearly ?? '0.00',
        currency: data.currency ?? 'USD',
        billing_interval: data.billing_interval ?? null,
        trial_period_days: data.trial_period_days ?? 0,
        features: data.features ?? existing.features,
        // max_users / max_projects intentionally omitted — see insertPlan.
        is_active: data.is_active !== false,
        sort_order: data.sort_order ?? 0,
        updated_at: now,
      })
      .where(eq(subscriptionPlans.id, existing.id));
  } else {
    await insertPlan(data);
  }
}

/**
 * Mark every plan row whose price ID is NOT in `activePriceIds` as inactive.
 *
 * Retired packages must stop being offered, but the rows themselves are kept so
 * that grandfathered subscriptions can still resolve their plan_id foreign key.
 * No-op when the list is empty, so a misconfigured env can never blank the
 * catalogue.
 */
async function deactivatePlansNotIn(activePriceIds: string[]): Promise<void> {
  const priceIds = activePriceIds.filter(Boolean);
  if (priceIds.length === 0) return;
  try {
    await db
      .update(subscriptionPlans)
      .set({ is_active: false, updated_at: Math.floor(Date.now() / 1000) })
      .where(
        and(
          eq(subscriptionPlans.is_active, true),
          notInArray(subscriptionPlans.stripe_price_id, priceIds),
        ),
      );
  } catch (err) {
    logger.warn(`[subscription_plans] deactivating retired plans failed: ${String(err)}`);
  }
}

/** Full main-DB user row (for building sanitized user_data responses). */
async function getUserRow(userId: string | number): Promise<Record<string, unknown> | null> {
  const id = parseUserId(userId);
  if (id === null) return null;
  const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return (rows[0] as Record<string, unknown> | undefined) ?? null;
}

/** Sets or clears users.managed_plan_at (the admin-granted ESF Pro plan). */
async function setManagedPlanAt(userId: string | number, at: number | null): Promise<void> {
  const id = parseUserId(userId);
  if (id === null) return;
  await db.update(users).set({ managed_plan_at: at }).where(eq(users.id, id));
}

/** True when the Stripe customer belongs to an account on the admin-granted ESF plan. */
async function isManagedPlanCustomer(customerId: string): Promise<boolean> {
  const rows = await db
    .select({ managed_plan_at: users.managed_plan_at })
    .from(users)
    .where(eq(users.stripe_id, customerId))
    .limit(1);
  return rows[0]?.managed_plan_at != null;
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

/**
 * An account on the admin-granted ESF Pro plan (users.managed_plan_at) is always 'active'. A Stripe-side write must never
 * move it: the plan is not in Stripe, and a 'canceled' written by a leftover Stripe event locked the customer out and
 * cut off their data (That Mouse, 16 Dec 2026). Only a write of 'active' (granting the plan, repairing it) passes; ending
 * the plan clears the latch first (revokeManagedPlan), after which any status may be written.
 */
const notOnManagedPlanUnlessActive = (stripeStatus: string) =>
  stripeStatus === 'active' ? undefined : isNull(users.managed_plan_at);

async function updateUserStripeInfo(
  userId: string | number,
  stripeId: string,
  stripeStatus: string,
): Promise<void> {
  const id = parseUserId(userId);
  if (id === null) return;
  // The customer id is always recorded; the status only when the account is not on the ESF Pro plan.
  await db.update(users).set({ stripe_id: stripeId }).where(eq(users.id, id));
  await db
    .update(users)
    .set({ stripe_status: stripeStatus })
    .where(and(eq(users.id, id), notOnManagedPlanUnlessActive(stripeStatus)));
}

async function updateUserStripeStatus(userId: string | number, stripeStatus: string, renewalDate?: number | null): Promise<void> {
  const id = parseUserId(userId);
  if (id === null) return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const patch: any = { stripe_status: stripeStatus };
  if (renewalDate !== undefined) patch.stripe_renewal_date = renewalDate ?? null;
  await db.update(users).set(patch).where(and(eq(users.id, id), notOnManagedPlanUnlessActive(stripeStatus)));
}

/**
 * Accounts on the ESF Pro plan whose stripe_status is not 'active' (a leftover write from before the guard above).
 * Sets them back to 'active' and returns their ids so the caller can reopen their data fetching.
 */
async function repairManagedPlanStatus(): Promise<number[]> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(
      isNotNull(users.managed_plan_at),
      isNull(users.deleted_at),
      or(isNull(users.stripe_status), ne(users.stripe_status, 'active')),
    ));
  const ids = rows.map((r) => r.id);
  if (ids.length) await db.update(users).set({ stripe_status: 'active' }).where(inArray(users.id, ids));
  return ids;
}

// ── Tenant DB (pool queries) ──────────────────────────────────────────────────

// Tenant subscription tables are self-provisioned (CREATE TABLE IF NOT EXISTS)
// because existing tenant databases predate them and tenant migrations only
// run at signup provisioning. Cached per dbName for the process lifetime.
const tenantTablesEnsured = new Set<string>();

async function ensureTenantTables(dbName: string): Promise<void> {
  if (tenantTablesEnsured.has(dbName)) return;
  const pool = getTenantPool(dbName);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_subscriptions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id VARCHAR(50) NOT NULL,
      plan_id INT NOT NULL,
      stripe_subscription_id VARCHAR(100) NOT NULL,
      stripe_customer_id VARCHAR(100) NOT NULL,
      status VARCHAR(50) NOT NULL,
      current_period_start INT NULL,
      current_period_end INT NULL,
      trial_start INT NULL,
      trial_end INT NULL,
      cancel_at_period_end TINYINT(1) NOT NULL DEFAULT 0,
      canceled_at INT NULL,
      billing_interval VARCHAR(20) NULL,
      amount DECIMAL(12,2) NULL,
      currency VARCHAR(10) NULL,
      metadata TEXT NULL,
      created_at INT NOT NULL,
      updated_at INT NOT NULL,
      UNIQUE KEY uq_user_subs_stripe_id (stripe_subscription_id),
      KEY idx_user_subs_user_id (user_id),
      KEY idx_user_subs_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS subscription_invoices (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id VARCHAR(50) NOT NULL,
      subscription_id INT NOT NULL,
      stripe_invoice_id VARCHAR(100) NOT NULL,
      stripe_payment_intent_id VARCHAR(100) NULL,
      number VARCHAR(100) NULL,
      amount_due INT NOT NULL DEFAULT 0,
      amount_paid INT NOT NULL DEFAULT 0,
      currency VARCHAR(10) NULL,
      status VARCHAR(50) NOT NULL,
      billing_reason VARCHAR(100) NULL,
      due_date INT NULL,
      paid_at INT NULL,
      metadata TEXT NULL,
      created_at INT NOT NULL,
      updated_at INT NOT NULL,
      UNIQUE KEY uq_sub_invoices_stripe_id (stripe_invoice_id),
      KEY idx_sub_invoices_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS subscription_usage (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id VARCHAR(50) NOT NULL,
      subscription_id INT NOT NULL,
      feature VARCHAR(100) NOT NULL,
      usage_count INT NOT NULL DEFAULT 0,
      \`limit\` INT NOT NULL DEFAULT 0,
      period_start INT NULL,
      period_end INT NULL,
      created_at INT NOT NULL,
      updated_at INT NOT NULL,
      UNIQUE KEY uq_sub_usage_user_feature (user_id, feature),
      KEY idx_sub_usage_user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  tenantTablesEnsured.add(dbName);
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** ensureTenantTables is best-effort everywhere; a failure is logged, never thrown. */
async function ensureTablesQuietly(dbName: string): Promise<void> {
  await ensureTenantTables(dbName).catch((err: unknown) => {
    logger.warn(`subscription: ensureTenantTables failed db=${dbName}: ${errText(err)}`);
  });
}

/**
 * Reads the newest tenant subscription row and says whether the read itself failed,
 * so a caller that must not mistake "DB error" for "no subscription" (checkout's
 * double-subscription guard) can tell the two apart.
 */
async function readSubscription(
  dbName: string,
  userId: string,
): Promise<{ record: UserSubscriptionRecord | null; readFailed: boolean }> {
  await ensureTablesQuietly(dbName);
  const pool = getTenantPool(dbName);
  const result = await pool
    .query<RowDataPacket[]>(
      `SELECT * FROM user_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1`,
      [userId],
    )
    .catch((err: unknown) => {
      logger.error(`subscription: read failed db=${dbName} userId=${userId}: ${errText(err)}`);
      return null;
    });
  if (!result) return { record: null, readFailed: true };
  const row = result[0][0];
  return { record: (row as UserSubscriptionRecord) ?? null, readFailed: false };
}

async function getSubscription(
  dbName: string,
  userId: string,
): Promise<UserSubscriptionRecord | null> {
  return (await readSubscription(dbName, userId)).record;
}

/**
 * Sets one tenant subscription row's status. `makeCurrent` also moves its created_at to
 * now: getSubscription reads the newest row, and a re-activated row must win over a
 * Stripe row written after it was first created.
 */
async function setSubscriptionRowStatus(
  dbName: string,
  stripeSubscriptionId: string,
  status: SubscriptionStatus,
  makeCurrent = false,
): Promise<void> {
  await ensureTablesQuietly(dbName);
  const now = Math.floor(Date.now() / 1000);
  await getTenantPool(dbName).query(
    `UPDATE user_subscriptions
        SET status = ?, updated_at = ?${makeCurrent ? ', created_at = ?' : ''}
      WHERE stripe_subscription_id = ?`,
    makeCurrent ? [status, now, now, stripeSubscriptionId] : [status, now, stripeSubscriptionId],
  );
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
  await ensureTablesQuietly(dbName);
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
    .catch((err: unknown) => {
      logger.error(`subscription upsert failed for db=${dbName}: ${String(err)}`);
      return null;
    });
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
      .catch((err: unknown) => {
        logger.error(`subscription: status update failed db=${dbName} sub=${stripeSubscriptionId}: ${errText(err)}`);
        return null;
      });
  } else {
    await pool
      .query(
        `UPDATE user_subscriptions SET status = ?, updated_at = ? WHERE stripe_subscription_id = ?`,
        [status, now, stripeSubscriptionId],
      )
      .catch((err: unknown) => {
        logger.error(`subscription: status update failed db=${dbName} sub=${stripeSubscriptionId}: ${errText(err)}`);
        return null;
      });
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
  await ensureTablesQuietly(dbName);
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
    .catch((err: unknown) => {
      logger.error(`subscription: invoice save failed db=${dbName} invoice=${data.stripe_invoice_id}: ${errText(err)}`);
      return null;
    });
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
    .catch((err: unknown) => {
      logger.warn(`subscription: usage read failed db=${dbName}: ${errText(err)}`);
      return null;
    });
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
  await ensureTablesQuietly(dbName);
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
    .catch((err: unknown) => {
      logger.warn(`subscription: usage upsert failed db=${dbName} feature=${data.feature}: ${errText(err)}`);
      return null;
    });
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
    .catch((err: unknown) => {
      logger.warn(`subscription: usage increment failed db=${dbName} feature=${feature}: ${errText(err)}`);
      return null;
    });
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
    // Never null: both price columns are NOT NULL in the production table, so a
    // null here fails the whole insert (ER_BAD_NULL_ERROR). A plan only carries
    // a price for its own interval; the other one is legitimately zero.
    price_monthly: data.price_monthly ?? '0.00',
    price_yearly: data.price_yearly ?? '0.00',
    currency: data.currency ?? 'USD',
    billing_interval: data.billing_interval ?? null,
    trial_period_days: data.trial_period_days ?? 0,
    features: data.features ?? null,
    // max_users / max_projects are deliberately NOT written. They are vestigial:
    // nothing reads them — the authoritative per-tier limits live in PLAN_LIMITS
    // (utils/plan-access.util.ts). The columns exist and carry DB defaults, so
    // leaving them alone keeps this insert independent of dead schema.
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
  getUserRow,
  updateUserStripeInfo,
  updateUserStripeStatus,
  repairManagedPlanStatus,
  insertPlan,
  upsertPlanByStripePrice,
  deactivatePlansNotIn,
  insertCancellation,
  hasCancellationRecord,
  insertPause,
  countPausesSince,
  markLatestPauseResumed,
  setUserPausedUntil,
  // Tenant DB
  getSubscription,
  readSubscription,
  upsertSubscription,
  setSubscriptionRowStatus,
  setManagedPlanAt,
  isManagedPlanCustomer,
  updateSubscriptionStatus,
  saveInvoice,
  getUsageRows,
  upsertUsage,
  incrementUsage,
};
