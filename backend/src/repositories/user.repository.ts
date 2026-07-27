import { eq, sql, and, isNull, isNotNull, ne } from 'drizzle-orm';
import { db } from '../config/db.js';
import { users } from '../db/schema.js';
import type { User } from '../models/user.model.js';
import { parseUserId } from '../lib/user-id.js';
import { USER_TYPE } from '../constants/user-types.js';

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code: string }).code === 'ER_DUP_ENTRY'
  );
}

export const userRepository = {
  async findByEmail(email: string): Promise<User | undefined> {
    const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
    return rows[0];
  },

  async findById(id: string | number): Promise<User | undefined> {
    const n = parseUserId(id);
    if (n === null) return undefined;
    const rows = await db.select().from(users).where(eq(users.id, n)).limit(1);
    return rows[0];
  },

  /**
   * Users who have NOT yet received the first-analysis email (flag null), are
   * onboarded (migration_status=1), and have a tenant DB + email. The
   * first-analysis-email poller enumerates these and checks each tenant's
   * fetch-completion state.
   */
  async findFirstAnalysisCandidates(): Promise<
    Array<{ id: number; db_name: string; email: string; name: string }>
  > {
    const rows = await db
      .select({ id: users.id, db_name: users.db_name, email: users.email, name: users.name })
      .from(users)
      .where(
        and(
          eq(users.migration_status, 1),
          isNull(users.first_analysis_email_sent_at),
          isNotNull(users.db_name),
          ne(users.db_name, ''),
        ),
      );
    return rows.filter(
      (r): r is { id: number; db_name: string; email: string; name: string } =>
        Boolean(r.db_name) && Boolean(r.email),
    );
  },

  /**
   * Atomically claim the first-analysis email for a user: sets
   * first_analysis_email_sent_at only if still null. Returns true if THIS caller
   * won the claim (so it should enqueue the email) — guarantees exactly-once even
   * if two poller runs overlap.
   */
  async claimFirstAnalysisEmail(id: string | number): Promise<boolean> {
    const n = parseUserId(id);
    if (n === null) return false;
    const now = Math.floor(Date.now() / 1000);
    const result = await db
      .update(users)
      .set({ first_analysis_email_sent_at: now, updated_at: now })
      .where(and(eq(users.id, n), isNull(users.first_analysis_email_sent_at)));
    // drizzle mysql returns a ResultSetHeader-like object with affectedRows
    const affected = (result as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows
      ?? (result as unknown as { affectedRows?: number }).affectedRows
      ?? 0;
    return affected === 1;
  },

  /** Set numeric OTP and bump `updated_at` (used as OTP issue time for TTL). */
  async setVerificationCode(id: string | number, code: number): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    const now = Math.floor(Date.now() / 1000);
    await db
      .update(users)
      .set({
        verification_code: code,
        updated_at:        now,
      })
      .where(eq(users.id, n));
  },

  async clearVerificationCode(id: string | number): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    await db
      .update(users)
      .set({
        verification_code: null,
        updated_at:         Math.floor(Date.now() / 1000),
      })
      .where(eq(users.id, n));
  },

  async upsertPendingSignup(data: {
    name: string;
    email: string;
    password: string;
    contact_no?: string | undefined;
    country_code?: string | undefined;
    otpCode: number;
  }): Promise<User> {
    const existing = await this.findByEmail(data.email);
    const now = Math.floor(Date.now() / 1000);

    if (existing) {
      await db
        .update(users)
        .set({
          name:              data.name,
          password:          data.password,
          contact_no:        data.contact_no ?? null,
          country_code:      data.country_code ?? null,
          email_verify:      0,
          verification_code: data.otpCode,
          updated_at:        now,
        })
        .where(eq(users.id, existing.id));

      const updated = await this.findById(existing.id);
      if (!updated) throw new Error('Failed to update pending signup');
      return updated;
    }

    try {
      await db.insert(users).values({
        name:              data.name,
        email:             data.email,
        password:          data.password,
        contact_no:        data.contact_no ?? null,
        country_code:      data.country_code ?? null,
        user_type:         USER_TYPE.ROLE_SELLER,
        seller_name:       data.name,
        email_verify:      0,
        verification_code: data.otpCode,
        migration_status:  0,
        created_at:        now,
        updated_at:        now,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new Error('Email already exists');
      throw err;
    }

    const created = await this.findByEmail(data.email);
    if (!created) throw new Error('Failed to create pending signup');
    return created;
  },

  /** Mark email verified and clear OTP; does not change `migration_status`. */
  async verifyUserEmail(id: string | number): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    await db
      .update(users)
      .set({
        email_verify:      1,
        verification_code: null,
        updated_at:        Math.floor(Date.now() / 1000),
      })
      .where(eq(users.id, n));
  },

  async updatePassword(id: string | number, hashedPassword: string): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    await db
      .update(users)
      .set({
        password:          hashedPassword,
        verification_code: null,
        updated_at:        Math.floor(Date.now() / 1000),
      })
      .where(eq(users.id, n));
  },

  async saveUserDb(id: string | number, dbName: string): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    await db
      .update(users)
      .set({
        db_name:           dbName,
        migration_status:  0,
        updated_at:        Math.floor(Date.now() / 1000),
      })
      .where(eq(users.id, n));
  },

  async updateMigrationStatus(id: string | number, migrationStatus: 0 | 1 | 2): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    await db
      .update(users)
      .set({
        migration_status: migrationStatus,
        updated_at:       Math.floor(Date.now() / 1000),
      })
      .where(eq(users.id, n));
  },

  async findActiveWithDb(): Promise<Array<{ id: number; db_name: string; email: string; name: string }>> {
    const rows = await db
      .select({ id: users.id, db_name: users.db_name, email: users.email, name: users.name })
      .from(users)
      .where(eq(users.migration_status, 1));
    return rows.filter((r): r is { id: number; db_name: string; email: string; name: string } => Boolean(r.db_name));
  },

  async updateAdvertisingFields(id: string | number, fields: {
    amazon_advertising_client_id?: string;
    amazon_advertising_client_secret?: string;
    amazon_advertising_return_url?: string;
    amazon_advertising_response?: string;
    amazon_advertising_access_token?: string;
    amazon_advertising_refresh_token?: string;
    amazon_advertising_token_type?: string;
    amazon_advertising_access_token_expiry?: string | number | null;
  }): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    const now = Math.floor(Date.now() / 1000);
    const row: Partial<typeof users.$inferInsert> & { updated_at: number } = { updated_at: now };
    if (fields.amazon_advertising_client_id !== undefined) row.amazon_advertising_client_id = fields.amazon_advertising_client_id;
    if (fields.amazon_advertising_client_secret !== undefined) row.amazon_advertising_client_secret = fields.amazon_advertising_client_secret;
    if (fields.amazon_advertising_return_url !== undefined) row.amazon_advertising_return_url = fields.amazon_advertising_return_url;
    if (fields.amazon_advertising_response !== undefined) row.amazon_advertising_response = fields.amazon_advertising_response;
    if (fields.amazon_advertising_access_token !== undefined) row.amazon_advertising_access_token = fields.amazon_advertising_access_token;
    if (fields.amazon_advertising_refresh_token !== undefined) row.amazon_advertising_refresh_token = fields.amazon_advertising_refresh_token;
    if (fields.amazon_advertising_token_type !== undefined) row.amazon_advertising_token_type = fields.amazon_advertising_token_type;
    if (fields.amazon_advertising_access_token_expiry !== undefined) {
      row.amazon_advertising_access_token_expiry =
        fields.amazon_advertising_access_token_expiry === null || fields.amazon_advertising_access_token_expiry === undefined
          ? null
          : String(fields.amazon_advertising_access_token_expiry);
    }
    await db.update(users).set(row).where(eq(users.id, n));
  },

  /**
   * Atomically increment (positive delta) or decrement (negative delta)
   * `pending_reports` on the master `users` row.
   *
   * - Uses `GREATEST(0, ...)` so the column never goes negative even if
   *   a Lambda sync and a scheduler sync race each other.
   * - Called by the event-creation path so the scheduler immediately sees
   *   the new work without waiting for a Lambda completion cycle.
   *
   * @param id    User ID (string or number).
   * @param delta Amount to add — use a negative number to decrement.
   */
  async setEmailSubscribed(id: string | number, value: 0 | 1): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    await db
      .update(users)
      .set({ email_subscribed: value, updated_at: Math.floor(Date.now() / 1000) })
      .where(eq(users.id, n));
  },

  async incrementPendingReports(id: string | number, delta = 1): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    const now = Math.floor(Date.now() / 1000);
    await db.execute(
      sql`UPDATE users
          SET pending_reports = GREATEST(0, COALESCE(pending_reports, 0) + ${delta}),
              updated_at       = ${now}
          WHERE id = ${n}`,
    ).catch(() => null);   // non-critical — Lambda sync is the authoritative fallback
  },

  /**
   * Atomically claim "first full connect" for a user: sets connected_at only if
   * still null. Returns true if THIS caller won the claim — guarantees Email6
   * (connected-but-inactive) gets scheduled exactly once even if SP-API and
   * Advertising-API credential saves both trigger notifyAccountConnected() in a race.
   */
  async claimConnectedAt(id: string | number): Promise<boolean> {
    const n = parseUserId(id);
    if (n === null) return false;
    const now = Math.floor(Date.now() / 1000);
    const result = await db
      .update(users)
      .set({ connected_at: now, updated_at: now })
      .where(and(eq(users.id, n), isNull(users.connected_at)));
    const affected = (result as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows
      ?? (result as unknown as { affectedRows?: number }).affectedRows
      ?? 0;
    return affected === 1;
  },

  /** Stamp last_active_at at login. Unconditional (overwrites on every login). */
  async stampLastActive(id: string | number): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    await db
      .update(users)
      .set({ last_active_at: Math.floor(Date.now() / 1000) })
      .where(eq(users.id, n));
  },

  /**
   * Records a click on a tracked lifecycle-email CTA link. Idempotent — only the
   * first click sets each rollup timestamp (guarded by isNull), so repeated clicks
   * are harmless no-ops here (the full click history still lands in email_click_events).
   */
  async recordFirstClick(id: string | number, isSampleData: boolean): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    const now = Math.floor(Date.now() / 1000);
    await db
      .update(users)
      .set(isSampleData ? { first_click_at: now, sample_data_clicked_at: now } : { first_click_at: now })
      .where(and(eq(users.id, n), isNull(users.first_click_at)));
    if (isSampleData) {
      await db
        .update(users)
        .set({ sample_data_clicked_at: now })
        .where(and(eq(users.id, n), isNull(users.sample_data_clicked_at)));
    }
  },
};
