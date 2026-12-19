import crypto from 'node:crypto';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from '../config/db.js';
import { users } from '../db/schema.js';
import { USER_TYPE } from '../constants/user-types.js';
import { hashPassword } from '../utils/hash.js';
import { parseUserId } from '../lib/user-id.js';

/**
 * Main-DB `users` rows that eStore Factory created or linked (the account push, internal.routes.ts).
 * These people sign in on eStore Factory, so the password set here is random and never shown to anyone.
 */

export type EsfUserRow = { id: number; name: string; email: string; db_name: string | null; billing_owner: string | null; data_only?: number };

const columns = { id: users.id, name: users.name, email: users.email, db_name: users.db_name, billing_owner: users.billing_owner, data_only: users.data_only };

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
  sfUserId: string; email: string; firstName: string; lastName: string; phone: string | null; dataOnly?: boolean;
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
      data_only:             input.dataOnly ? 1 : 0,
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

/** A data-only account (central fetch) gets a live plan: it is now the person's own. -> true when this call converted it. */
async function convertDataOnly(id: number): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const [result] = await db.update(users)
    .set({ data_only: 0, data_only_converted_at: now, updated_at: now })
    .where(and(eq(users.id, id), eq(users.data_only, 1)));
  return (result as { affectedRows?: number }).affectedRows === 1;
}

/**
 * eStore Factory deleted the person: a data-only account stops being fetched. Soft delete only (status 0, deleted_at), with
 * stripe_status 'canceled' and data_only 0 so FETCH_ALLOWED_SQL / the data-fetch gate block it. Nothing is deleted.
 * -> true when this call closed it.
 */
async function closeDataOnly(id: number): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const [result] = await db.update(users)
    .set({ data_only: 0, stripe_status: 'canceled', status: 0, deleted_at: now, updated_at: now })
    .where(and(eq(users.id, id), eq(users.data_only, 1)));
  return (result as { affectedRows?: number }).affectedRows === 1;
}

/**
 * eStore Factory starts or stops serving this account (users.esf_served_at). While set, its reports are fetched whatever its
 * Bid Bison plan says (isReportFetchAllowedRow). updated_at is left alone (it orders the admin list and the report crons).
 * -> true when this call changed it.
 */
async function setServed(id: number, served: boolean): Promise<boolean> {
  const [result] = await db.update(users)
    .set({ esf_served_at: served ? Math.floor(Date.now() / 1000) : null })
    .where(and(eq(users.id, id), served ? isNull(users.esf_served_at) : isNotNull(users.esf_served_at)));
  return (result as { affectedRows?: number }).affectedRows === 1;
}

/** True for a data-only account (eStore Factory's central fetch): fetched, but not a Bid Bison customer. */
async function isDataOnly(userId: string | number): Promise<boolean> {
  const id = parseUserId(userId);
  if (id === null) return false;
  const rows = await db.select({ data_only: users.data_only }).from(users).where(eq(users.id, id)).limit(1);
  return Number(rows[0]?.data_only ?? 0) === 1;
}

/** True when any of these addresses belongs to a data-only account (lower-cased compare). */
async function anyDataOnlyEmail(emails: string[]): Promise<boolean> {
  const list = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))];
  if (list.length === 0) return false;
  const rows = await db.select({ id: users.id }).from(users)
    .where(and(inArray(sql`LOWER(${users.email})`, list), eq(users.data_only, 1))).limit(1);
  return rows.length > 0;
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

/** One account the move to eStore Factory copies (sign-in details only: the password is the stored bcrypt hash). */
export type MoveAccountRow = {
  id: number; email: string; name: string; first_name: string | null; last_name: string | null; country_code: string | null;
  password: string; user_type: number; sf_user_id: string | null; billing_owner: string | null; stripe_status: string | null;
};

/**
 * The customers who sign in themselves: verified, not deleted sellers / organizations / agencies, minus an agency's
 * clients (the agency works for them inside Bid Bison). Paged by id.
 */
async function listForMove(afterId: number, limit: number): Promise<MoveAccountRow[]> {
  return db.select({
    id: users.id, email: users.email, name: users.name, first_name: users.first_name, last_name: users.last_name,
    country_code: users.country_code, password: users.password, user_type: users.user_type,
    sf_user_id: users.sf_user_id, billing_owner: users.billing_owner, stripe_status: users.stripe_status,
  }).from(users)
    .where(and(
      gt(users.id, afterId),
      inArray(users.user_type, [USER_TYPE.ROLE_USER, USER_TYPE.ROLE_SELLER, USER_TYPE.ROLE_ORGANIZATION]),
      eq(users.email_verify, 1),
      isNull(users.deleted_at),
      sql`COALESCE(${users.parent}, 0) = 0`,
      sql`NOT EXISTS (SELECT 1 FROM agency_seller_mapping m WHERE m.seller_id = ${users.id} AND m.agency_id <> 0)`,
    ))
    .orderBy(asc(users.id))
    .limit(limit) as Promise<MoveAccountRow[]>;
}

export type LinkOnlyResult = 'linked' | 'already' | 'not_found' | 'email_mismatch' | 'other_account' | 'sf_in_use';

/**
 * Links an account to its eStore Factory person and nothing else: billing stays with whoever bills it today.
 * The conditional UPDATE never overwrites another person's link.
 */
async function linkOnly(id: number, email: string, sfUserId: string): Promise<LinkOnlyResult> {
  const rows = await db.select({ email: users.email, sf_user_id: users.sf_user_id }).from(users)
    .where(and(eq(users.id, id), isNull(users.deleted_at))).limit(1);
  const row = rows[0];
  if (!row) return 'not_found';
  if (row.email.trim().toLowerCase() !== email.trim().toLowerCase()) return 'email_mismatch';
  if (row.sf_user_id === sfUserId) return 'already';
  if (row.sf_user_id) return 'other_account';
  const holder = await findBySfUserId(sfUserId);
  if (holder && holder.id !== id) return 'sf_in_use';
  const [result] = await db.update(users)
    .set({ sf_user_id: sfUserId })
    .where(and(eq(users.id, id), isNull(users.sf_user_id)));
  return (result as { affectedRows?: number })?.affectedRows ? 'linked' : 'other_account';
}

export const esfAccountRepository = { findBySfUserId, findByEmail, link, linkOnly, listForMove, create, applyBilling, isEsfBilled, isEsfBilledCustomer, convertDataOnly, closeDataOnly, setServed, isDataOnly, anyDataOnlyEmail };
