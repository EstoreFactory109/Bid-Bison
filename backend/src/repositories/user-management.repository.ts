import { asc, desc, and, eq, gte, inArray, isNotNull, isNull, lte, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { AnyMySqlColumn } from 'drizzle-orm/mysql-core';
import { db } from '../config/db.js';
import { agencySellerMapping, users } from '../db/schema.js';
import type { User } from '../models/user.model.js';
import { parseUserId } from '../lib/user-id.js';
import { userRepository } from './user.repository.js';
import { INTERNAL_USER_TYPES, USER_TYPE, userTypeFromBody } from '../constants/user-types.js';
import { SEARCH_SEPARATORS, likeContains, normaliseSearch, squashSeparators } from '../utils/search-text.util.js';

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function clampPage(p: number): number { return Math.max(1, p); }

/**
 * Not a client of a live agency: the same mapping the agency row's expand reads
 * (getSellerIdsForAgency), counted only while that agency exists, so a client of a deleted
 * agency stays visible.
 */
const NOT_AGENCY_CLIENT = sql`${users.id} NOT IN (
  SELECT m.seller_id FROM agency_seller_mapping m
    JOIN users a ON a.id = m.agency_id AND a.deleted_at IS NULL AND a.user_type = ${USER_TYPE.ROLE_USER}
   WHERE m.seller_id IS NOT NULL AND m.seller_id <> 0)`;
/** A client of a live agency: listed under the "Agency clients" pill, never under Paid. */
const AGENCY_CLIENT = sql`${users.id} IN (
  SELECT m.seller_id FROM agency_seller_mapping m
    JOIN users a ON a.id = m.agency_id AND a.deleted_at IS NULL AND a.user_type = ${USER_TYPE.ROLE_USER}
   WHERE m.seller_id IS NOT NULL AND m.seller_id <> 0)`;

/** Billed through Stripe: not an agency client and not on the ESF Pro plan (paid to ESF). */
const STRIPE_BILLED = sql`(${users.managed_plan_at} IS NULL AND ${NOT_AGENCY_CLIENT})`;

/**
 * A real paying customer: a self-serve seller/organization on an active Stripe plan with a
 * card Stripe can charge or a payment already taken. Agency clients and ESF Pro accounts
 * carry a made-up "active" plan and are counted under their own pills. Trials stay under
 * Trial even with a card; a plan set to cancel stays under Cancelled.
 */
const REAL_PAID = sql`(${users.user_type} IN (${USER_TYPE.ROLE_SELLER}, ${USER_TYPE.ROLE_ORGANIZATION})
  AND ${users.stripe_status} = 'active'
  AND (${users.card_on_file_at} IS NOT NULL OR ${users.first_paid_at} IS NOT NULL)
  AND ${STRIPE_BILLED})`;

/** The Manage Users plan pill / plan_status param as a WHERE condition. Null = no filter. */
export function planStatusCondition(status: string | undefined): SQL | null {
  if (!status || status === 'all') return null;
  switch (status) {
    // 'Autopilot' chip: Autopilot set up and switched on (auto or ask-first, not paused).
    case 'autopilot':     return inArray(users.autopilot_status, ['auto', 'suggest']);
    // 'ESF client' chip: on the ESF Pro plan (paid to eStore Factory, the ★ Pro (ESF) badge).
    case 'esf':           return isNotNull(users.managed_plan_at);
    case 'agency_client': return AGENCY_CLIENT;
    // 'Paid' chip: real paying customers only (see REAL_PAID).
    case 'active':        return REAL_PAID;
    // 'canceling' chip: all cancelled variants including legacy 'inactive'.
    case 'canceling':
      return and(inArray(users.stripe_status, ['canceling', 'canceled', 'inactive']), STRIPE_BILLED) ?? null;
    // 'expired' chip: plan lapsed due to non-payment (not explicitly canceled).
    case 'expired':
      return and(inArray(users.stripe_status, ['past_due', 'incomplete_expired', 'unpaid']), STRIPE_BILLED) ?? null;
    case 'trialing':
      return and(eq(users.stripe_status, 'trialing'), STRIPE_BILLED) ?? null;
    default:              return eq(users.stripe_status, status);
  }
}

function clampSize(s: number): number { return Math.min(Math.max(1, s), MAX_PAGE_SIZE); }

/** Columns the admin Manage Users search reads: name, email, phone, campaign and every brand. */
const ADMIN_SEARCH_COLUMNS = [
  users.name, users.email, users.contact_no, users.acq_campaign,
  users.seller_name, users.company_name, users.brand_names,
];
/** The agency's own client list: name, email and brand. */
const AGENCY_CLIENT_SEARCH_COLUMNS = [
  users.name, users.email, users.seller_name, users.company_name, users.brand_names,
];

/** `column` with the search separators removed, the SQL side of `squashSeparators`. */
function squashedColumn(column: AnyMySqlColumn): SQL {
  return SEARCH_SEPARATORS.reduce<SQL>((expr, sep) => sql`REPLACE(${expr}, ${sep}, '')`, sql`${column}`);
}

/**
 * The typed text, as one phrase (spaces included, LIKE wildcards escaped), found in any of
 * `columns`; also with spaces, hyphens and underscores ignored on both sides, so "sleep mate"
 * finds "Sleep-Mate" and "that mouse" finds "ThatMouse". Undefined for an empty search.
 */
export function searchCondition(raw: string | undefined, columns: AnyMySqlColumn[]): SQL | undefined {
  const term = normaliseSearch(raw);
  if (!term) return undefined;
  const phrase = likeContains(term);
  const squashed = squashSeparators(term);
  const squashedPattern = squashed ? likeContains(squashed) : null;
  return or(...columns.flatMap((col) => [
    sql`${col} LIKE ${phrase}`,
    ...(squashedPattern ? [sql`${squashedColumn(col)} LIKE ${squashedPattern}`] : []),
  ]));
}

export interface CreateUserData {
  name: string;
  email: string;
  hashedPassword: string;
  contact_no?: string;
  country_code?: string | null;
  user_type?: string;
  seller_name?: string;
  company_name?: string;
  stripe_status?: string;
}

export interface UpdateUserData {
  name?: string;
  email?: string;
  contact_no?: string;
  country_code?: string | null;
  user_type?: string;
  seller_name?: string;
  company_name?: string;
  stripe_status?: string;
  email_subscribed?: number;
}

// Columns returned for list views — excludes credentials and large TEXT blobs that
// sanitize() would null out anyway, keeping each row significantly smaller.
const listColumns = {
  id:                          users.id,
  stripe_id:                   users.stripe_id,
  rds_credential_id:           users.rds_credential_id,
  server_credential_id:        users.server_credential_id,
  parent:                      users.parent,
  name:                        users.name,
  seller_name:                 users.seller_name,
  user_type:                   users.user_type,
  email:                       users.email,
  photo:                       users.photo,
  contact_no:                  users.contact_no,
  country_code:                users.country_code,
  first_name:                  users.first_name,
  last_name:                   users.last_name,
  country:                     users.country,
  state:                       users.state,
  city:                        users.city,
  zip_code:                    users.zip_code,
  address:                     users.address,
  email_verify:                users.email_verify,
  migration_status:            users.migration_status,
  company_registration_number: users.company_registration_number,
  company_name:                users.company_name,
  status:                      users.status,
  pending_reports:             users.pending_reports,
  sales_30d:                   users.sales_30d,
  sales_30d_marketplace_id:    users.sales_30d_marketplace_id,
  products_count:              users.products_count,
  sales_snapshot_at:           users.sales_snapshot_at,
  managed_plan_at:             users.managed_plan_at,
  card_on_file_at:             users.card_on_file_at,
  first_paid_at:               users.first_paid_at,
  // 1 = client of a live agency (the "Agency clients" pill), shown as such instead of "Paid".
  is_agency_client:            sql<number>`(${AGENCY_CLIENT})`.as('is_agency_client'),
  weekly_report_subscribed:    users.weekly_report_subscribed,
  autopilot_status:            users.autopilot_status,
  autopilot_on_at:             users.autopilot_on_at,
  autopilot_v2_at:             users.autopilot_v2_at,
  user_status:                users.user_status,
  first_analysis_email_sent_at: users.first_analysis_email_sent_at,
  default_marketplace:         users.default_marketplace,
  campaign_filter:             users.campaign_filter,
  created_at:                  users.created_at,
  updated_at:                  users.updated_at,
  deleted_at:                  users.deleted_at,
  deleted_by:                  users.deleted_by,
  stripe_status:               users.stripe_status,
  stripe_renewal_date:         users.stripe_renewal_date,
  email_subscribed:            users.email_subscribed,
  // Where the signup came from (last touch). NULL for accounts that predate tracking.
  acq_source:                  users.acq_source,
  acq_campaign:                users.acq_campaign,
  // Excluded: password, verification_code, all amazon_advertising_* TEXT columns
};

// Export adds db_name so the controller can query tenant DBs for connection status.
// db_name is never written to the CSV — it's internal-only.
const exportInternalColumns = {
  ...listColumns,
  db_name: users.db_name,
};

export type UserSortKey = 'updated_at' | 'pending_reports' | 'stripe_status' | 'created_at' | 'sales_30d';

// Sorts on the USD figure so marketplaces in different currencies compare fairly.
// Accounts with no snapshot go last in both directions — they are "unknown", not zero.
function salesOrder(d: typeof asc | typeof desc) {
  return sql`${users.sales_30d_usd} IS NULL, ${d(users.sales_30d_usd)}`;
}

export const userManagementRepository = {
  async findAll(opts: {
    page?: number;
    pageSize?: number;
    search?: string;
    /** Column to sort by (server-side). Default: updated_at DESC. */
    sortBy?: UserSortKey | null;
    sortOrder?: 'asc' | 'desc' | null;
    /** Filter by stripe_status value. Pass 'all' or omit to return all statuses. */
    stripeStatus?: string;
    /** Restrict to a single user_type (e.g. agencies only). Omit for all non-admin types. */
    userType?: number;
    /** Inclusive lower bound on created_at (unix seconds) — joining-date range filter. */
    createdFrom?: number;
    /** Inclusive upper bound on created_at (unix seconds) — joining-date range filter. */
    createdTo?: number;
    /** Acquisition source (users.acq_source). 'unknown' = signed up before tracking existed. */
    source?: string;
    /**
     * Leave out clients of a live agency: they are listed under their agency's row (the
     * expand shows `getSellerIdsForAgency`), and listing them at the top too showed them twice.
     */
    hideAgencyClients?: boolean;
  }): Promise<{ data: User[]; total: number }> {
    const page   = clampPage(opts.page ?? 1);
    const size   = clampSize(opts.pageSize ?? DEFAULT_PAGE_SIZE);
    const offset = (page - 1) * size;

    const conditions = [isNull(users.deleted_at), notInArray(users.user_type, INTERNAL_USER_TYPES)];
    if (opts.userType !== undefined) {
      conditions.push(eq(users.user_type, opts.userType));
    }
    const searchCond = searchCondition(opts.search, ADMIN_SEARCH_COLUMNS);
    if (searchCond) conditions.push(searchCond);
    const planCond = planStatusCondition(opts.stripeStatus);
    if (planCond) conditions.push(planCond);
    if (opts.createdFrom !== undefined) {
      conditions.push(gte(users.created_at, opts.createdFrom));
    }
    if (opts.createdTo !== undefined) {
      conditions.push(lte(users.created_at, opts.createdTo));
    }
    if (opts.source) {
      conditions.push(opts.source === 'unknown' ? isNull(users.acq_source) : eq(users.acq_source, opts.source));
    }
    if (opts.hideAgencyClients) conditions.push(NOT_AGENCY_CLIENT);
    const where = and(...conditions);

    // Build a single order expression; default to newest-first
    const orderExpr = (() => {
      if (opts.sortBy && opts.sortOrder) {
        const d = opts.sortOrder === 'asc' ? asc : desc;
        if (opts.sortBy === 'updated_at')       return d(users.updated_at);
        if (opts.sortBy === 'pending_reports')  return d(users.pending_reports);
        if (opts.sortBy === 'sales_30d')        return salesOrder(d);
        if (opts.sortBy === 'stripe_status')    return d(users.stripe_status);
        if (opts.sortBy === 'created_at')       return d(users.created_at);
      }
      return desc(users.updated_at);
    })();

    const [data, countRows] = await Promise.all([
      db.select(listColumns).from(users).where(where).orderBy(orderExpr).limit(size).offset(offset),
      db.select({ count: sql<number>`COUNT(*)` }).from(users).where(where),
    ]);

    return { data: data as unknown as User[], total: Number(countRows[0]?.count ?? 0) };
  },

  async findAllForExport(opts: {
    search?: string;
    sortBy?: UserSortKey | null;
    sortOrder?: 'asc' | 'desc' | null;
    stripeStatus?: string;
    userType?: number;
    /** Inclusive lower bound on created_at (unix seconds) — joining-date range filter. */
    createdFrom?: number;
    /** Inclusive upper bound on created_at (unix seconds) — joining-date range filter. */
    createdTo?: number;
    /** Acquisition source (users.acq_source). 'unknown' = signed up before tracking existed. */
    source?: string;
  }): Promise<User[]> {
    const conditions = [isNull(users.deleted_at), notInArray(users.user_type, INTERNAL_USER_TYPES)];
    if (opts.userType !== undefined) {
      conditions.push(eq(users.user_type, opts.userType));
    }
    const searchCond = searchCondition(opts.search, ADMIN_SEARCH_COLUMNS);
    if (searchCond) conditions.push(searchCond);
    const planCond = planStatusCondition(opts.stripeStatus);
    if (planCond) conditions.push(planCond);
    if (opts.createdFrom !== undefined) {
      conditions.push(gte(users.created_at, opts.createdFrom));
    }
    if (opts.createdTo !== undefined) {
      conditions.push(lte(users.created_at, opts.createdTo));
    }
    if (opts.source) {
      conditions.push(opts.source === 'unknown' ? isNull(users.acq_source) : eq(users.acq_source, opts.source));
    }
    const where = and(...conditions);
    const orderExpr = (() => {
      if (opts.sortBy && opts.sortOrder) {
        const d = opts.sortOrder === 'asc' ? asc : desc;
        if (opts.sortBy === 'updated_at')      return d(users.updated_at);
        if (opts.sortBy === 'pending_reports') return d(users.pending_reports);
        if (opts.sortBy === 'sales_30d')       return salesOrder(d);
        if (opts.sortBy === 'stripe_status')   return d(users.stripe_status);
        if (opts.sortBy === 'created_at')      return d(users.created_at);
      }
      return desc(users.updated_at);
    })();
    const data = await db.select(exportInternalColumns).from(users).where(where).orderBy(orderExpr);
    return data as unknown as User[];
  },

  /** Tenants the sales-snapshot sweep covers: every live non-admin account with a schema. */
  async findForSalesSnapshot(): Promise<Array<{ id: number; db_name: string }>> {
    const rows = await db
      .select({ id: users.id, db_name: users.db_name })
      .from(users)
      .where(and(
        isNull(users.deleted_at),
        notInArray(users.user_type, INTERNAL_USER_TYPES),
        eq(users.migration_status, 1),
        isNotNull(users.db_name),
      ));
    return rows.filter((r): r is { id: number; db_name: string } => Boolean(r.db_name));
  },

  /**
   * Stores one account's Sales (30d) / Products figures. Raw SQL on purpose: it must
   * not bump updated_at, which is the list's default sort.
   */
  /**
   * Mirrors one account's Autopilot state for the admin list. on_at keeps the first moment it
   * was switched on while it stays on or paused, and clears when it is switched off.
   */
  async setAutopilotStatus(id: number, status: 'auto' | 'suggest' | 'paused' | null, at: number): Promise<void> {
    const on = status === 'auto' || status === 'suggest';
    await db.execute(sql`
      UPDATE users
         SET autopilot_status = ${status},
             autopilot_on_at  = ${on ? sql`COALESCE(autopilot_on_at, ${at})` : status === 'paused' ? sql`autopilot_on_at` : sql`NULL`}
       WHERE id = ${id}`);
  },

  async saveSalesSnapshot(
    id: number,
    snap: { sales_30d: number; sales_30d_usd: number; sales_30d_marketplace_id: string; products_count: number } | null,
    at: number,
  ): Promise<void> {
    await db.execute(sql`
      UPDATE users
         SET sales_30d                = ${snap?.sales_30d ?? null},
             sales_30d_usd            = ${snap?.sales_30d_usd ?? null},
             sales_30d_marketplace_id = ${snap?.sales_30d_marketplace_id ?? null},
             products_count           = ${snap?.products_count ?? null},
             sales_snapshot_at        = ${at}
       WHERE id = ${id}`);
  },

  /**
   * Stores the account's connected brand names for the search. Raw SQL so updated_at (the
   * list's default sort) does not move.
   */
  async setBrandNames(id: number, names: string | null): Promise<void> {
    await db.execute(sql`UPDATE users SET brand_names = ${names} WHERE id = ${id}`);
  },

  async hasAnySalesSnapshot(): Promise<boolean> {
    const rows = await db
      .select({ id: users.id })
      .from(users)
      .where(isNotNull(users.sales_snapshot_at))
      .limit(1);
    return rows.length > 0;
  },

  /** Same lookup as userRepository.findById (one copy of the query). */
  async findById(id: string | number): Promise<User | undefined> {
    return userRepository.findById(id);
  },

  async findByEmailNotDeleted(email: string): Promise<User | undefined> {
    const rows = await db
      .select()
      .from(users)
      .where(and(eq(users.email, email), isNull(users.deleted_at)))
      .limit(1);
    return rows[0];
  },

  async create(data: CreateUserData): Promise<User> {
    const now = Math.floor(Date.now() / 1000);
    const userType = userTypeFromBody(data.user_type);

    await db.insert(users).values({
      name:             data.name,
      email:            data.email,
      password:         data.hashedPassword,
      contact_no:       data.contact_no   ?? null,
      country_code:     data.country_code ?? null,
      user_type:        userType,
      seller_name:      data.seller_name  ?? data.name,
      company_name:     data.company_name ?? null,
      stripe_status:    data.stripe_status ?? null,
      email_verify:     1,
      verification_code: null,
      migration_status:  0,
      // Explicit, because the column defaults to 1 (so existing tenants need no
      // backfill) and this is the riskiest row to get wrong: an admin- or
      // agency-created user has email_verify = 1 and can sign in straight away.
      // Provisioning here is best-effort — the caller swallows its failure — so a
      // row left at the default would send someone with no tenant DB at all past
      // the setup gate and into onboarding.
      core_migration_status: 0,
      created_at:       now,
      updated_at:       now,
    });

    const user = await this.findByEmailNotDeleted(data.email);
    if (!user) throw new Error('Failed to create user');
    return user;
  },

  async update(id: string | number, data: UpdateUserData): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    const patch: Record<string, unknown> = {
      updated_at: Math.floor(Date.now() / 1000),
    };
    if (data.name         !== undefined) patch['name']         = data.name;
    if (data.email        !== undefined) patch['email']        = data.email;
    if (data.contact_no   !== undefined) patch['contact_no']   = data.contact_no;
    if (data.country_code !== undefined) patch['country_code'] = data.country_code;
    if (data.user_type    !== undefined) patch['user_type']    = userTypeFromBody(data.user_type);
    if (data.seller_name  !== undefined) patch['seller_name']  = data.seller_name;
    if (data.company_name !== undefined) patch['company_name'] = data.company_name;
    if (data.stripe_status     !== undefined) patch['stripe_status']     = data.stripe_status;
    if (data.email_subscribed  !== undefined) patch['email_subscribed']  = data.email_subscribed;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await db.update(users).set(patch as any).where(eq(users.id, n));
  },

  async softDelete(id: string | number): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    const now = Math.floor(Date.now() / 1000);
    await db.update(users).set({ status: 0, deleted_at: now, updated_at: now }).where(eq(users.id, n));
  },

  async setDefaultMarketplace(id: string | number, marketplaceId: string): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    await db
      .update(users)
      .set({ default_marketplace: marketplaceId, updated_at: Math.floor(Date.now() / 1000) })
      .where(eq(users.id, n));
  },

  async findSellersByIds(ids: Array<string | number>): Promise<User[]> {
    const nums = ids.map(id => parseUserId(id)).filter((x): x is number => x !== null);
    if (nums.length === 0) return [];
    return db.select().from(users).where(and(inArray(users.id, nums), isNull(users.deleted_at)));
  },

  /** Paginated + searchable variant of findSellersByIds, for the agency's own client list UI. */
  async findSellersByIdsPaginated(
    ids: Array<string | number>,
    opts: { page?: number; pageSize?: number; search?: string } = {},
  ): Promise<{ data: User[]; total: number }> {
    const nums = ids.map(id => parseUserId(id)).filter((x): x is number => x !== null);
    if (nums.length === 0) return { data: [], total: 0 };

    const page   = clampPage(opts.page ?? 1);
    const size   = clampSize(opts.pageSize ?? DEFAULT_PAGE_SIZE);
    const offset = (page - 1) * size;

    const conditions = [inArray(users.id, nums), isNull(users.deleted_at)];
    const searchCond = searchCondition(opts.search, AGENCY_CLIENT_SEARCH_COLUMNS);
    if (searchCond) conditions.push(searchCond);
    const where = and(...conditions);

    const [data, countRows] = await Promise.all([
      db.select().from(users).where(where).orderBy(desc(users.created_at)).limit(size).offset(offset),
      db.select({ count: sql<number>`COUNT(*)` }).from(users).where(where),
    ]);

    return { data, total: Number(countRows[0]?.count ?? 0) };
  },

  async findAllSellers(): Promise<Pick<User, 'id' | 'name' | 'email'>[]> {
    return db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(and(
        isNull(users.deleted_at),
        or(
          eq(users.user_type, USER_TYPE.ROLE_SELLER),
          eq(users.user_type, USER_TYPE.ROLE_ORGANIZATION),
        )!,
      ));
  },

  async getSellerIdsForAgency(agencyId: string | number): Promise<number[]> {
    const aid = parseUserId(agencyId);
    if (aid === null) return [];
    const rows = await db
      .select({ seller_id: agencySellerMapping.seller_id })
      .from(agencySellerMapping)
      .where(and(eq(agencySellerMapping.agency_id, aid), ne(agencySellerMapping.seller_id, 0)));
    return rows.map(r => r.seller_id).filter((sid): sid is number => sid !== null && sid !== undefined);
  },

  /** Reverse lookup: which agencies manage this seller/client (active mappings). */
  async getAgencyIdsForSeller(sellerId: string | number): Promise<number[]> {
    const sid = parseUserId(sellerId);
    if (sid === null) return [];
    const rows = await db
      .select({ agency_id: agencySellerMapping.agency_id })
      .from(agencySellerMapping)
      .where(and(eq(agencySellerMapping.seller_id, sid), ne(agencySellerMapping.agency_id, 0)));
    return rows.map(r => r.agency_id).filter((aid): aid is number => aid !== null && aid !== undefined);
  },

  /** Remove a single agency↔seller mapping (used when an agency deletes a client). */
  async removeSellerMapping(agencyId: string | number, sellerId: string | number): Promise<void> {
    const aid = parseUserId(agencyId);
    const sid = parseUserId(sellerId);
    if (aid === null || sid === null) return;
    await db
      .delete(agencySellerMapping)
      .where(and(eq(agencySellerMapping.agency_id, aid), eq(agencySellerMapping.seller_id, sid)));
  },

  async getAllMappings(): Promise<{ agency_id: number; seller_id: number }[]> {
    const rows = await db
      .select({
        agency_id: agencySellerMapping.agency_id,
        seller_id: agencySellerMapping.seller_id,
      })
      .from(agencySellerMapping)
      .where(ne(agencySellerMapping.seller_id, 0));
    return rows
      .filter((r): r is { agency_id: number; seller_id: number } =>
        r.agency_id != null && r.seller_id != null && r.seller_id !== 0,
      )
      .map(r => ({ agency_id: r.agency_id!, seller_id: r.seller_id! }));
  },

  /** Fetch mappings only for the given agency IDs — much cheaper than getAllMappings() for paged lists. */
  async getMappingsByAgencyIds(agencyIds: number[]): Promise<{ agency_id: number; seller_id: number }[]> {
    if (agencyIds.length === 0) return [];
    const rows = await db
      .select({
        agency_id: agencySellerMapping.agency_id,
        seller_id: agencySellerMapping.seller_id,
      })
      .from(agencySellerMapping)
      .where(
        and(
          inArray(agencySellerMapping.agency_id, agencyIds),
          ne(agencySellerMapping.seller_id, 0),
        ),
      );
    return rows.filter(
      (r): r is { agency_id: number; seller_id: number } =>
        r.agency_id != null && r.seller_id != null,
    );
  },

  /**
   * Global member counts for the Manage Users pills, always from the full DB (not filtered).
   * Each pill counts what its filter (planStatusCondition) lists: `active` is real paying
   * customers only, `agency_clients` the clients of live agencies, and trial / expired /
   * cancelled leave agency clients and ESF Pro accounts out.
   */
  async getStatusCounts(): Promise<{
    total: number;
    active: number;
    trialing: number;
    canceling: number;
    canceled: number;
    expired: number;
    agencies: number;
    agency_clients: number;
    autopilot: number;
    esf: number;
  }> {
    const n = (v: unknown): number => Number(v ?? 0);
    const [totalRows, agencyRows, extraRows, planRows] = await Promise.all([
      db.select({ count: sql<number>`COUNT(*)` })
        .from(users)
        .where(isNull(users.deleted_at)),
      db.select({ count: sql<number>`COUNT(*)` })
        .from(users)
        .where(and(isNull(users.deleted_at), eq(users.user_type, USER_TYPE.ROLE_USER))),
      // Autopilot on / ESF Pro plan. Fails soft until the boot-time schema sync adds the column.
      db.select({
          autopilot: sql<number>`SUM(${users.autopilot_status} IN ('auto','suggest'))`,
          esf: sql<number>`SUM(${users.managed_plan_at} IS NOT NULL)`,
        })
        .from(users)
        .where(and(isNull(users.deleted_at), notInArray(users.user_type, INTERNAL_USER_TYPES)))
        .catch(() => [{ autopilot: 0, esf: 0 }]),
      // Plan pills, each the same condition its filter uses. Fails soft (zeros) until the
      // boot-time schema sync adds the payment columns.
      db.select({
          active:         sql<number>`SUM(${REAL_PAID})`,
          agency_clients: sql<number>`SUM(${AGENCY_CLIENT})`,
          trialing:       sql<number>`SUM(${users.stripe_status} = 'trialing' AND ${STRIPE_BILLED})`,
          canceling:      sql<number>`SUM(${users.stripe_status} = 'canceling' AND ${STRIPE_BILLED})`,
          canceled:       sql<number>`SUM(${users.stripe_status} IN ('canceled','inactive') AND ${STRIPE_BILLED})`,
          expired:        sql<number>`SUM(${users.stripe_status} IN ('past_due','incomplete_expired','unpaid') AND ${STRIPE_BILLED})`,
        })
        .from(users)
        .where(and(isNull(users.deleted_at), notInArray(users.user_type, INTERNAL_USER_TYPES)))
        .catch(() => [{ active: 0, agency_clients: 0, trialing: 0, canceling: 0, canceled: 0, expired: 0 }]),
    ]);

    const p = planRows[0];
    return {
      total:          n(totalRows[0]?.count),
      active:         n(p?.active),
      trialing:       n(p?.trialing),
      canceling:      n(p?.canceling),
      canceled:       n(p?.canceled),
      expired:        n(p?.expired),
      agencies:       n(agencyRows[0]?.count),
      agency_clients: n(p?.agency_clients),
      autopilot:      n(extraRows[0]?.autopilot),
      esf:            n(extraRows[0]?.esf),
    };
  },

  /** Live self-serve accounts with a Stripe customer: the ones whose payment state is stored. */
  async findForPaymentStatus(): Promise<Array<{ id: number; stripe_id: string }>> {
    const rows = await db
      .select({ id: users.id, stripe_id: users.stripe_id })
      .from(users)
      .where(and(
        isNull(users.deleted_at),
        inArray(users.user_type, [USER_TYPE.ROLE_SELLER, USER_TYPE.ROLE_ORGANIZATION]),
        isNotNull(users.stripe_id),
        ne(users.stripe_id, ''),
      ));
    return rows.filter((r): r is { id: number; stripe_id: string } => !!r.stripe_id);
  },

  /**
   * Stores what Stripe said about the account's payments. `undefined` = Stripe was not
   * answered for that part: the stored value stays. first_paid_at only ever moves earlier.
   * Raw SQL so updated_at (the list's default sort) does not move.
   */
  async savePaymentStatus(
    id: number,
    status: { cardOnFile?: boolean; firstPaidAt?: number | null },
    at: number,
  ): Promise<void> {
    const sets: SQL[] = [sql`payment_checked_at = ${at}`];
    if (status.cardOnFile !== undefined) {
      sets.push(status.cardOnFile
        ? sql`card_on_file_at = COALESCE(card_on_file_at, ${at})`
        : sql`card_on_file_at = NULL`);
    }
    if (status.firstPaidAt) {
      sets.push(sql`first_paid_at = LEAST(COALESCE(first_paid_at, ${status.firstPaidAt}), ${status.firstPaidAt})`);
    }
    await db.execute(sql`UPDATE users SET ${sql.join(sets, sql`, `)} WHERE id = ${id}`);
  },

  /** Signup counts per acquisition source, for the admin Source filter. NULL → 'unknown'. */
  async getSourceStats(): Promise<{ source: string; count: number }[]> {
    const sourceExpr = sql<string>`COALESCE(NULLIF(${users.acq_source}, ''), 'unknown')`;
    const rows = await db
      .select({ source: sourceExpr, count: sql<number>`COUNT(*)` })
      .from(users)
      .where(and(isNull(users.deleted_at), notInArray(users.user_type, INTERNAL_USER_TYPES)))
      .groupBy(sourceExpr)
      .orderBy(desc(sql<number>`COUNT(*)`));
    return rows.map(r => ({ source: String(r.source), count: Number(r.count ?? 0) }));
  },

  async getCountryStats(): Promise<{ country_code: string; count: number }[]> {
    const rows = await db
      .select({
        country_code: sql<string>`COALESCE(NULLIF(${users.country_code}, ''), 'Unknown')`,
        count: sql<number>`COUNT(*)`,
      })
      .from(users)
      .where(isNull(users.deleted_at))
      .groupBy(sql`COALESCE(NULLIF(${users.country_code}, ''), 'Unknown')`)
      .orderBy(desc(sql<number>`COUNT(*)`));

    return rows.map(r => ({
      country_code: r.country_code === 'Unknown' ? 'Unknown' : String(r.country_code).toUpperCase(),
      count: Number(r.count ?? 0),
    }));
  },

  async addSellerMappings(agencyId: string | number, sellerIds: Array<string | number>): Promise<void> {
    const aid = parseUserId(agencyId);
    if (aid === null) return;
    const nums = sellerIds.map(s => parseUserId(s)).filter((x): x is number => x !== null);
    if (nums.length === 0) return;
    const now = Math.floor(Date.now() / 1000);
    await db.insert(agencySellerMapping).values(
      nums.map(sid => ({ agency_id: aid, seller_id: sid, created_at: now, updated_at: now })),
    );
  },

  async replaceSellerMappings(agencyId: string | number, sellerIds: Array<string | number>): Promise<void> {
    const aid = parseUserId(agencyId);
    if (aid === null) return;
    await db.delete(agencySellerMapping).where(eq(agencySellerMapping.agency_id, aid));
    await this.addSellerMappings(aid, sellerIds);
  },
};
