import { and, asc, desc, eq, gt, inArray, isNull, like, or, sql } from 'drizzle-orm';
import { db } from '../config/db.js';
import { accountManagerAccounts, accountManagerInvites, users } from '../db/schema.js';
import { USER_TYPE } from '../constants/user-types.js';

const now = (): number => Math.floor(Date.now() / 1000);

const SELLER_TYPES = [USER_TYPE.ROLE_SELLER, USER_TYPE.ROLE_ORGANIZATION];

export interface ManagerRow {
  id: number;
  name: string;
  email: string;
  status: number | null;
  email_verify: number | null;
  created_at: number | null;
  last_active_at: number | null;
  account_count: number;
}

export interface AssignedAccountRow {
  id: number;
  name: string;
  seller_name: string | null;
  company_name: string | null;
  email: string;
  user_type: number;
  stripe_status: string | null;
  sales_30d: string | null;
  sales_30d_usd: string | null;
  sales_30d_marketplace_id: string | null;
  autopilot_status: string | null;
  last_active_at: number | null;
}

function searchCondition(search?: string) {
  const q = search?.trim();
  if (!q) return undefined;
  const pattern = `%${q}%`;
  return or(
    like(users.name, pattern),
    like(users.email, pattern),
    like(users.seller_name, pattern),
    like(users.company_name, pattern),
  );
}

export const accountManagerRepository = {
  async findManagerById(id: number) {
    const rows = await db.select().from(users)
      .where(and(eq(users.id, id), eq(users.user_type, USER_TYPE.ROLE_ACCOUNT_MANAGER), isNull(users.deleted_at)))
      .limit(1);
    return rows[0];
  },

  /** Any live user with this email, whatever their type (emails are unique in practice). */
  async findLiveUserByEmail(email: string) {
    const rows = await db.select().from(users)
      .where(and(eq(users.email, email), isNull(users.deleted_at)))
      .limit(1);
    return rows[0];
  },

  async createPendingManager(input: { name: string; email: string; passwordHash: string }): Promise<number> {
    const ts = now();
    const result = await db.insert(users).values({
      name:                  input.name,
      email:                 input.email,
      password:              input.passwordHash,
      user_type:             USER_TYPE.ROLE_ACCOUNT_MANAGER,
      parent:                0,
      email_verify:          0,
      status:                0,
      // No tenant DB: the shell must never route a manager into account setup.
      migration_status:      1,
      core_migration_status: 1,
      created_at:            ts,
      updated_at:            ts,
    });
    return Number((result as unknown as [{ insertId: number }])[0].insertId);
  },

  async updateManagerName(id: number, name: string): Promise<void> {
    await db.update(users).set({ name, updated_at: now() }).where(eq(users.id, id));
  },

  async activateManager(id: number, passwordHash: string): Promise<void> {
    await db.update(users)
      .set({ password: passwordHash, email_verify: 1, status: 1, verification_code: null, updated_at: now() })
      .where(eq(users.id, id));
  },

  async setManagerStatus(id: number, active: boolean): Promise<void> {
    await db.update(users).set({ status: active ? 1 : 0, updated_at: now() }).where(eq(users.id, id));
  },

  async softDeleteManager(id: number, deletedBy: number): Promise<void> {
    const ts = now();
    await db.update(users)
      .set({ status: 0, deleted_at: ts, deleted_by: deletedBy, updated_at: ts })
      .where(eq(users.id, id));
    await db.delete(accountManagerAccounts).where(eq(accountManagerAccounts.manager_id, id));
    await db.update(accountManagerInvites)
      .set({ expires_at: ts })
      .where(and(eq(accountManagerInvites.user_id, id), isNull(accountManagerInvites.accepted_at)));
  },

  async listManagers(opts: { search?: string; page: number; perPage: number }) {
    const conds = [eq(users.user_type, USER_TYPE.ROLE_ACCOUNT_MANAGER), isNull(users.deleted_at)];
    const s = searchCondition(opts.search);
    if (s) conds.push(s);
    const where = and(...conds);

    const [rows, countRows] = await Promise.all([
      db.select({
        id:             users.id,
        name:           users.name,
        email:          users.email,
        status:         users.status,
        email_verify:   users.email_verify,
        created_at:     users.created_at,
        last_active_at: users.last_active_at,
        // The outer column is written out as `users`.`id` on purpose: drizzle renders
        // ${users.id} as a bare `id`, which inside this subquery would bind to ama.id / s.id.
        account_count:  sql<number>`(SELECT COUNT(*) FROM account_manager_accounts ama
                                     JOIN users s ON s.id = ama.seller_id AND s.deleted_at IS NULL
                                     WHERE ama.manager_id = \`users\`.\`id\`)`,
      })
        .from(users)
        .where(where)
        .orderBy(desc(users.created_at))
        .limit(opts.perPage)
        .offset((opts.page - 1) * opts.perPage),
      db.select({ total: sql<number>`COUNT(*)` }).from(users).where(where),
    ]);

    return {
      rows: rows.map((r) => ({ ...r, account_count: Number(r.account_count ?? 0) })) as ManagerRow[],
      total: Number(countRows[0]?.total ?? 0),
    };
  },

  /** Latest invite per manager, for the Invited / Expired label. */
  async latestInviteByManager(managerIds: number[]) {
    if (!managerIds.length) return new Map<number, { expires_at: number; created_at: number }>();
    const rows = await db.select({
      user_id:    accountManagerInvites.user_id,
      expires_at: accountManagerInvites.expires_at,
      created_at: accountManagerInvites.created_at,
    })
      .from(accountManagerInvites)
      .where(inArray(accountManagerInvites.user_id, managerIds))
      .orderBy(asc(accountManagerInvites.created_at));
    const map = new Map<number, { expires_at: number; created_at: number }>();
    for (const r of rows) map.set(r.user_id, { expires_at: r.expires_at, created_at: r.created_at });
    return map;
  },

  // ── Invites ────────────────────────────────────────────────────────────────

  async createInvite(input: { userId: number; tokenHash: string; expiresAt: number; createdBy: number }): Promise<void> {
    const ts = now();
    // A new invite replaces every older unaccepted one for this manager.
    await db.update(accountManagerInvites)
      .set({ expires_at: ts })
      .where(and(
        eq(accountManagerInvites.user_id, input.userId),
        isNull(accountManagerInvites.accepted_at),
        gt(accountManagerInvites.expires_at, ts),
      ));
    await db.insert(accountManagerInvites).values({
      user_id:    input.userId,
      token_hash: input.tokenHash,
      expires_at: input.expiresAt,
      created_by: input.createdBy,
      created_at: ts,
    });
  },

  async findInviteByHash(tokenHash: string) {
    const rows = await db.select().from(accountManagerInvites)
      .where(eq(accountManagerInvites.token_hash, tokenHash))
      .limit(1);
    return rows[0];
  },

  /**
   * Marks the invite used. Conditional on it still being unused and unexpired, so two
   * submits of the same link cannot both succeed. Returns false when it lost that race.
   */
  async claimInvite(inviteId: number): Promise<boolean> {
    const ts = now();
    const result = await db.update(accountManagerInvites)
      .set({ accepted_at: ts })
      .where(and(
        eq(accountManagerInvites.id, inviteId),
        isNull(accountManagerInvites.accepted_at),
        gt(accountManagerInvites.expires_at, ts),
      ));
    return Number((result as unknown as [{ affectedRows: number }])[0].affectedRows) === 1;
  },

  // ── Assignments ────────────────────────────────────────────────────────────

  async assignedSellerIds(managerId: number): Promise<number[]> {
    const rows = await db.select({ seller_id: accountManagerAccounts.seller_id })
      .from(accountManagerAccounts)
      .where(eq(accountManagerAccounts.manager_id, managerId));
    return rows.map((r) => r.seller_id);
  },

  async hasAssignment(managerId: number, sellerId: number): Promise<boolean> {
    const rows = await db.select({ id: accountManagerAccounts.id })
      .from(accountManagerAccounts)
      .where(and(eq(accountManagerAccounts.manager_id, managerId), eq(accountManagerAccounts.seller_id, sellerId)))
      .limit(1);
    return rows.length > 0;
  },

  /** Replaces the manager's whole set. Returns the seller ids that were removed. */
  async replaceAssignments(managerId: number, sellerIds: number[], createdBy: number): Promise<number[]> {
    const current = await this.assignedSellerIds(managerId);
    const wanted = new Set(sellerIds);
    const removed = current.filter((id) => !wanted.has(id));
    const added = sellerIds.filter((id) => !current.includes(id));

    if (removed.length) {
      await db.delete(accountManagerAccounts).where(and(
        eq(accountManagerAccounts.manager_id, managerId),
        inArray(accountManagerAccounts.seller_id, removed),
      ));
    }
    if (added.length) {
      const ts = now();
      await db.insert(accountManagerAccounts)
        .values(added.map((sellerId) => ({ manager_id: managerId, seller_id: sellerId, created_by: createdBy, created_at: ts })))
        // The unique (manager, seller) index makes a concurrent double-add harmless.
        .onDuplicateKeyUpdate({ set: { manager_id: sql`manager_id` } });
    }
    return removed;
  },

  /** Of the given ids, those that are live seller / organization accounts. */
  async filterAssignableIds(ids: number[]): Promise<number[]> {
    if (!ids.length) return [];
    const rows = await db.select({ id: users.id }).from(users)
      .where(and(inArray(users.id, ids), inArray(users.user_type, SELLER_TYPES), isNull(users.deleted_at)));
    return rows.map((r) => r.id);
  },

  /** Live sellers / organizations for the admin's picker. `ids` limits it to those accounts. */
  async listAssignable(opts: { search?: string; ids?: number[]; limit: number }) {
    const conds = [inArray(users.user_type, SELLER_TYPES), isNull(users.deleted_at)];
    const s = searchCondition(opts.search);
    if (s) conds.push(s);
    if (opts.ids) {
      if (!opts.ids.length) return [];
      conds.push(inArray(users.id, opts.ids));
    }
    return db.select({
      id:           users.id,
      name:         users.name,
      email:        users.email,
      seller_name:  users.seller_name,
      company_name: users.company_name,
      user_type:    users.user_type,
    })
      .from(users)
      .where(and(...conds))
      .orderBy(asc(users.name))
      .limit(opts.limit);
  },

  async listAssignedAccounts(managerId: number, opts: { search?: string; page: number; perPage: number }) {
    const ids = await this.assignedSellerIds(managerId);
    if (!ids.length) return { rows: [] as AssignedAccountRow[], total: 0 };

    const conds = [inArray(users.id, ids), inArray(users.user_type, SELLER_TYPES), isNull(users.deleted_at)];
    const s = searchCondition(opts.search);
    if (s) conds.push(s);
    const where = and(...conds);

    const [rows, countRows] = await Promise.all([
      db.select({
        id:                       users.id,
        name:                     users.name,
        seller_name:              users.seller_name,
        company_name:             users.company_name,
        email:                    users.email,
        user_type:                users.user_type,
        stripe_status:            users.stripe_status,
        sales_30d:                users.sales_30d,
        sales_30d_usd:            users.sales_30d_usd,
        sales_30d_marketplace_id: users.sales_30d_marketplace_id,
        autopilot_status:         users.autopilot_status,
        last_active_at:           users.last_active_at,
      })
        .from(users)
        .where(where)
        .orderBy(asc(users.name))
        .limit(opts.perPage)
        .offset((opts.page - 1) * opts.perPage),
      db.select({ total: sql<number>`COUNT(*)` }).from(users).where(where),
    ]);

    return { rows: rows as unknown as AssignedAccountRow[], total: Number(countRows[0]?.total ?? 0) };
  },
};
