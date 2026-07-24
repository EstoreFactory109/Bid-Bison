import { asc, desc, and, eq, inArray, isNull, like, ne, or, sql } from 'drizzle-orm';
import { db } from '../config/db.js';
import { agencySellerMapping, users } from '../db/schema.js';
import type { User } from '../models/user.model.js';
import { parseUserId } from '../lib/user-id.js';
import { USER_TYPE, userTypeFromBody } from '../constants/user-types.js';

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function clampPage(p: number): number { return Math.max(1, p); }
function clampSize(s: number): number { return Math.min(Math.max(1, s), MAX_PAGE_SIZE); }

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
  contact_no?: string;
  country_code?: string | null;
  user_type?: string;
  seller_name?: string;
  company_name?: string;
  stripe_status?: string;
  email_subscribed?: number;
}

export const userManagementRepository = {
  async findAll(opts: {
    page?: number;
    pageSize?: number;
    search?: string;
    /** Column to sort by (server-side). Default: updated_at DESC. */
    sortBy?: 'updated_at' | 'pending_reports' | 'stripe_status' | 'created_at' | null;
    sortOrder?: 'asc' | 'desc' | null;
    /** Filter by stripe_status value. Pass 'all' or omit to return all statuses. */
    stripeStatus?: string;
    /** Restrict to a single user_type (e.g. agencies only). Omit for all non-admin types. */
    userType?: number;
  }): Promise<{ data: User[]; total: number }> {
    const page   = clampPage(opts.page ?? 1);
    const size   = clampSize(opts.pageSize ?? DEFAULT_PAGE_SIZE);
    const offset = (page - 1) * size;

    const conditions = [isNull(users.deleted_at), ne(users.user_type, USER_TYPE.ROLE_SUPER_ADMIN)];
    if (opts.userType !== undefined) {
      conditions.push(eq(users.user_type, opts.userType));
    }
    if (opts.search) {
      conditions.push(
        or(
          like(users.name,       `%${opts.search}%`),
          like(users.email,      `%${opts.search}%`),
          like(users.contact_no, `%${opts.search}%`),
        )!,
      );
    }
    if (opts.stripeStatus && opts.stripeStatus !== 'all') {
      // 'canceling' chip means "all cancelled variants" — include hard-canceled + legacy inactive
      if (opts.stripeStatus === 'canceling') {
        conditions.push(inArray(users.stripe_status, ['canceling', 'canceled', 'inactive']));
      } else {
        conditions.push(eq(users.stripe_status, opts.stripeStatus));
      }
    }
    const where = and(...conditions);

    // Build a single order expression; default to newest-first
    const orderExpr = (() => {
      if (opts.sortBy && opts.sortOrder) {
        const d = opts.sortOrder === 'asc' ? asc : desc;
        if (opts.sortBy === 'updated_at')       return d(users.updated_at);
        if (opts.sortBy === 'pending_reports')  return d(users.pending_reports);
        if (opts.sortBy === 'stripe_status')    return d(users.stripe_status);
        if (opts.sortBy === 'created_at')       return d(users.created_at);
      }
      return desc(users.updated_at);
    })();

    const [data, countRows] = await Promise.all([
      db.select().from(users).where(where).orderBy(orderExpr).limit(size).offset(offset),
      db.select({ count: sql<number>`COUNT(*)` }).from(users).where(where),
    ]);

    return { data, total: Number(countRows[0]?.count ?? 0) };
  },

  async findById(id: string | number): Promise<User | undefined> {
    const n = parseUserId(id);
    if (n === null) return undefined;
    const rows = await db.select().from(users).where(eq(users.id, n)).limit(1);
    return rows[0];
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

  /** Global member counts by stripe_status + agency count — always from the full DB (not filtered). */
  async getStatusCounts(): Promise<{
    total: number;
    active: number;
    trialing: number;
    canceling: number;
    canceled: number;
    agencies: number;
  }> {
    const [rows, agencyRows] = await Promise.all([
      db.select({
          stripe_status: users.stripe_status,
          count: sql<number>`COUNT(*)`,
        })
        .from(users)
        .where(isNull(users.deleted_at))
        .groupBy(users.stripe_status),
      db.select({ count: sql<number>`COUNT(*)` })
        .from(users)
        .where(and(isNull(users.deleted_at), eq(users.user_type, USER_TYPE.ROLE_USER))),
    ]);

    let total = 0, active = 0, trialing = 0, canceling = 0, canceled = 0;
    for (const row of rows) {
      const n = Number(row.count ?? 0);
      total += n;
      const s = (row.stripe_status ?? '').toLowerCase();
      if (s === 'active')          active    += n;
      else if (s === 'trialing')   trialing  += n;
      else if (s === 'canceling')                    canceling += n;
      else if (s === 'canceled' || s === 'inactive') canceled  += n;
    }
    const agencies = Number(agencyRows[0]?.count ?? 0);
    return { total, active, trialing, canceling, canceled, agencies };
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
