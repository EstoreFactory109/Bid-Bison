import crypto from 'node:crypto';
import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { db } from '../config/db.js';
import { users } from '../db/schema.js';
import { USER_TYPE } from '../constants/user-types.js';
import { hashPassword } from '../utils/hash.js';
import { parseUserId } from '../lib/user-id.js';

/**
 * Main-DB `users` rows that eStore Factory created or linked (the account push, internal.routes.ts).
 * These people sign in on eStore Factory, so the password set here is random and never shown to anyone.
 */

export type EsfUserRow = { id: number; name: string; email: string; db_name: string | null; billing_owner: string | null };

const columns = { id: users.id, name: users.name, email: users.email, db_name: users.db_name, billing_owner: users.billing_owner };

function isDuplicateKeyError(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === 'ER_DUP_ENTRY' || e?.cause?.code === 'ER_DUP_ENTRY';
}

async function findBySfUserId(sfUserId: string): Promise<EsfUserRow | undefined> {
  const rows = await db.select(columns).from(users).where(and(eq(users.sf_user_id, sfUserId), isNull(users.deleted_at))).limit(1);
  return rows[0];
}

export type EsfEmailRow = EsfUserRow & { sf_user_id: string | null; stripe_status: string | null; stripe_renewal_date: number | null };

async function findByEmail(email: string): Promise<EsfEmailRow | undefined> {
  const rows = await db.select({ ...columns, sf_user_id: users.sf_user_id, stripe_status: users.stripe_status, stripe_renewal_date: users.stripe_renewal_date }).from(users)
    .where(and(eq(users.email, email), isNull(users.deleted_at))).limit(1);
  return rows[0];
}

/** An existing Bid Bison account with the same email now belongs to that eStore Factory person, billed by eStore Factory. */
async function link(id: number, sfUserId: string): Promise<void> {
  await db.update(users)
    .set({ sf_user_id: sfUserId, billing_owner: 'esf', email_verify: 1, updated_at: Math.floor(Date.now() / 1000) })
    .where(eq(users.id, id));
}

async function create(input: {
  sfUserId: string; email: string; firstName: string; lastName: string; phone: string | null;
}): Promise<EsfUserRow> {
  const now = Math.floor(Date.now() / 1000);
  const name = `${input.firstName} ${input.lastName}`.trim() || input.email;
  try {
    await db.insert(users).values({
      name,
      first_name:            input.firstName || null,
      last_name:             input.lastName || null,
      seller_name:           name,
      email:                 input.email,
      password:              await hashPassword(crypto.randomBytes(32).toString('base64url')),
      contact_no:            input.phone,
      user_type:             USER_TYPE.ROLE_SELLER,
      email_verify:          1,
      migration_status:      0,
      core_migration_status: 0,
      sf_user_id:            input.sfUserId,
      billing_owner:         'esf',
      created_at:            now,
      updated_at:            now,
    });
  } catch (err) {
    // Two deliveries of the same push at once: the other one created the row.
    if (!isDuplicateKeyError(err)) throw err;
  }
  const row = (await findBySfUserId(input.sfUserId)) ?? (await findByEmail(input.email));
  if (!row) throw new Error('Could not create the account');
  return row;
}

/**
 * Applies eStore Factory's billing state to users.stripe_* only when `seq` is newer than the last one applied, in one
 * conditional UPDATE so two deliveries racing cannot apply an older state last. Returns false for a stale message.
 * `stripe_id` is deliberately NOT set: Bid Bison's own Stripe webhook finds people by it, and it must not act on
 * subscriptions eStore Factory runs.
 */
async function applyBilling(
  userId: number,
  seq: number,
  state: { stripeStatus: string; renewalDate: number | null; cardOnFile: boolean },
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const [result] = await db.update(users)
    .set({
      stripe_status:       state.stripeStatus,
      stripe_renewal_date: state.renewalDate,
      esf_billing_seq:     seq,
      billing_owner:       'esf',
      // eStore Factory only starts a plan on a saved card, so a live plan means a card Stripe can charge.
      ...(state.cardOnFile ? { card_on_file_at: now } : {}),
      updated_at:          now,
    })
    .where(and(eq(users.id, userId), or(isNull(users.esf_billing_seq), lt(users.esf_billing_seq, seq))));
  return (result as { affectedRows?: number }).affectedRows === 1;
}

/** True when eStore Factory runs this account's billing. */
async function isEsfBilled(userId: string | number): Promise<boolean> {
  const id = parseUserId(userId);
  if (id === null) return false;
  const rows = await db.select({ billing_owner: users.billing_owner }).from(users).where(eq(users.id, id)).limit(1);
  return rows[0]?.billing_owner === 'esf';
}

/** True when the Stripe customer belongs to an account eStore Factory bills (linked accounts keep an old stripe_id). */
async function isEsfBilledCustomer(customerId: string): Promise<boolean> {
  const rows = await db.select({ billing_owner: users.billing_owner }).from(users).where(eq(users.stripe_id, customerId)).limit(1);
  return rows[0]?.billing_owner === 'esf';
}

export const esfAccountRepository = { findBySfUserId, findByEmail, link, create, applyBilling, isEsfBilled, isEsfBilledCustomer };
