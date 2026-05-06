import { and, eq, inArray, isNull, like, ne, or, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { db } from '../config/db.js';
import { agencySellerMapping, users } from '../db/schema.js';
import type { User } from '../models/user.model.js';

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function clampPage(p: number): number { return Math.max(1, p); }
function clampSize(s: number): number { return Math.min(Math.max(1, s), MAX_PAGE_SIZE); }

export interface CreateUserData {
  name: string;
  email: string;
  hashedPassword: string;
  contact_no?: string;
  user_type?: string;
  seller_name?: string;
  company_name?: string;
}

export interface UpdateUserData {
  name?: string;
  contact_no?: string;
  user_type?: string;
  seller_name?: string;
  company_name?: string;
}

export const userManagementRepository = {
  async findAll(opts: {
    page?: number;
    pageSize?: number;
    search?: string;
  }): Promise<{ data: User[]; total: number }> {
    const page   = clampPage(opts.page ?? 1);
    const size   = clampSize(opts.pageSize ?? DEFAULT_PAGE_SIZE);
    const offset = (page - 1) * size;

    const conditions = [isNull(users.deleted_at)];
    if (opts.search) {
      conditions.push(
        or(
          like(users.name,  `%${opts.search}%`),
          like(users.email, `%${opts.search}%`),
        )!,
      );
    }
    const where = and(...conditions);

    const [data, countRows] = await Promise.all([
      db.select().from(users).where(where).limit(size).offset(offset),
      db.select({ count: sql<number>`COUNT(*)` }).from(users).where(where),
    ]);

    return { data, total: Number(countRows[0]?.count ?? 0) };
  },

  async findById(id: string): Promise<User | undefined> {
    const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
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
    const id  = randomUUID();
    const now = Math.floor(Date.now() / 1000);

    await db.insert(users).values({
      id,
      name:             data.name,
      email:            data.email,
      password:         data.hashedPassword,
      contact_no:       data.contact_no   ?? null,
      user_type:        data.user_type    ?? 'user',
      seller_name:      data.seller_name  ?? data.name,
      company_name:     data.company_name ?? null,
      is_verified:      true,
      status:           1,
      migration_status: 0,
      created_at:       now,
      updated_at:       now,
    });

    const user = await this.findById(id);
    if (!user) throw new Error('Failed to create user');
    return user;
  },

  async update(id: string, data: UpdateUserData): Promise<void> {
    const patch: Record<string, unknown> = {
      updated_at: Math.floor(Date.now() / 1000),
    };
    if (data.name         !== undefined) patch['name']         = data.name;
    if (data.contact_no   !== undefined) patch['contact_no']   = data.contact_no;
    if (data.user_type    !== undefined) patch['user_type']    = data.user_type;
    if (data.seller_name  !== undefined) patch['seller_name']  = data.seller_name;
    if (data.company_name !== undefined) patch['company_name'] = data.company_name;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await db.update(users).set(patch as any).where(eq(users.id, id));
  },

  async softDelete(id: string): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    await db.update(users).set({ status: 0, deleted_at: now, updated_at: now }).where(eq(users.id, id));
  },

  async setDefaultMarketplace(id: string, marketplaceId: string): Promise<void> {
    await db
      .update(users)
      .set({ default_marketplace: marketplaceId, updated_at: Math.floor(Date.now() / 1000) })
      .where(eq(users.id, id));
  },

  async findSellersByIds(ids: string[]): Promise<User[]> {
    if (ids.length === 0) return [];
    return db.select().from(users).where(and(inArray(users.id, ids), isNull(users.deleted_at)));
  },

  async findAllSellers(): Promise<Pick<User, 'id' | 'name' | 'email'>[]> {
    return db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(and(
        isNull(users.deleted_at),
        or(eq(users.user_type, 'seller'), eq(users.user_type, 'organization'))!,
      ));
  },

  // ── Agency-Seller mapping ─────────────────────────────────────────────────

  async getSellerIdsForAgency(agencyId: string): Promise<string[]> {
    const rows = await db
      .select({ seller_id: agencySellerMapping.seller_id })
      .from(agencySellerMapping)
      .where(and(eq(agencySellerMapping.agency_id, agencyId), ne(agencySellerMapping.seller_id, '0')));
    return rows.map(r => r.seller_id);
  },

  async getAllMappings(): Promise<{ agency_id: string; seller_id: string }[]> {
    return db
      .select({
        agency_id: agencySellerMapping.agency_id,
        seller_id: agencySellerMapping.seller_id,
      })
      .from(agencySellerMapping)
      .where(ne(agencySellerMapping.seller_id, '0'));
  },

  async addSellerMappings(agencyId: string, sellerIds: string[]): Promise<void> {
    if (sellerIds.length === 0) return;
    const now = Math.floor(Date.now() / 1000);
    await db.insert(agencySellerMapping).values(
      sellerIds.map(sid => ({ agency_id: agencyId, seller_id: sid, created_at: now, updated_at: now })),
    );
  },

  async replaceSellerMappings(agencyId: string, sellerIds: string[]): Promise<void> {
    await db.delete(agencySellerMapping).where(eq(agencySellerMapping.agency_id, agencyId));
    await this.addSellerMappings(agencyId, sellerIds);
  },
};
