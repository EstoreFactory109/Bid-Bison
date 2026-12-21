import { eq, sql, and, or, isNull, isNotNull, ne, notInArray, gte, desc } from 'drizzle-orm';
import { db } from '../config/db.js';
import { users } from '../db/schema.js';
import type { User } from '../models/user.model.js';
import { parseUserId } from '../lib/user-id.js';
import { INTERNAL_USER_TYPES, USER_TYPE } from '../constants/user-types.js';
import type { AcquisitionColumns } from '../utils/acquisition.util.js';

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code: string }).code === 'ER_DUP_ENTRY'
  );
}

export const userRepository = {
  /** True when an agency manages this seller (an agency_seller_mapping row), whatever its own fields say. */
  async isAgencyManaged(id: string | number): Promise<boolean> {
    const rows = await db
      .select({ managed: sql<number>`EXISTS (SELECT 1 FROM agency_seller_mapping m WHERE m.seller_id = ${Number(id)} AND m.agency_id <> 0)` })
      .from(users)
      .where(eq(users.id, Number(id)))
      .limit(1);
    return Boolean(Number(rows[0]?.managed ?? 0));
  },

  async findByEmail(email: string): Promise<User | undefined> {
    const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
    return rows[0];
  },

  /**
   * Records the answer to the automation question asked during onboarding (and, for
   * accounts that signed up before it existed, in a one-time prompt).
   *
   * `automation_prompted_at` is written on BOTH answers. "Never asked" and "asked and
   * said no" have to stay apart, or a seller who declined would be asked again on every
   * login — which is the behaviour that makes people stop reading the dialog.
   */
  async setAutomationChoice(
    id: string | number,
    choice: 'auto' | 'manual',
    consent?: { version: string },
  ): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    const now = Math.floor(Date.now() / 1000);
    await db.update(users).set({
      automation_choice: choice,
      automation_prompted_at: now,
      // Consent is recorded only where it was actually given. Stamping it on a decline
      // would put a record of agreement against someone who disagreed.
      ...(consent ? { automation_consent_at: now, automation_consent_version: consent.version } : {}),
    }).where(eq(users.id, n));
  },

  /**
   * Records that the automation prompt was dismissed without an answer.
   *
   * Server-side rather than in localStorage because the alternative loses the snooze on
   * logout, and reappearing the moment someone signs back in is the behaviour this exists
   * to stop. It also keeps one account's answer consistent across their devices.
   */
  async snoozeAutomationPrompt(id: string | number): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    await db.update(users)
      .set({ automation_prompt_snoozed_at: Math.floor(Date.now() / 1000) })
      .where(eq(users.id, n));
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
          eq(users.data_only, 0),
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

  /**
   * Users who may still be owed the "integration complete" email: they received
   * the first-analysis email (so their onboarding fetch has already been judged)
   * but the integration latch is still open. The sweep enumerates these and
   * checks each tenant's remaining onboarding backlog.
   */
  async findIntegrationCompleteCandidates(): Promise<
    Array<{ id: number; db_name: string; email: string; name: string; first_analysis_email_sent_at: number }>
  > {
    const rows = await db
      .select({
        id: users.id,
        db_name: users.db_name,
        email: users.email,
        name: users.name,
        first_analysis_email_sent_at: users.first_analysis_email_sent_at,
      })
      .from(users)
      .where(
        and(
          eq(users.migration_status, 1),
          isNotNull(users.first_analysis_email_sent_at),
          isNull(users.integration_complete_email_sent_at),
          isNotNull(users.db_name),
          ne(users.db_name, ''),
        ),
      );
    return rows.filter(
      (r): r is { id: number; db_name: string; email: string; name: string; first_analysis_email_sent_at: number } =>
        Boolean(r.db_name) && Boolean(r.email) && r.first_analysis_email_sent_at != null,
    );
  },

  /**
   * Atomically claim the integration-complete email: sets
   * integration_complete_email_sent_at only if still null. Returns true if THIS
   * caller won. Used both to send (the sweep) and to suppress (a small account
   * that was already fully integrated when data-arrived fired), so a claim does
   * not by itself mean an email went out.
   */
  async claimIntegrationCompleteEmail(id: string | number): Promise<boolean> {
    const n = parseUserId(id);
    if (n === null) return false;
    const now = Math.floor(Date.now() / 1000);
    const result = await db
      .update(users)
      .set({ integration_complete_email_sent_at: now, updated_at: now })
      .where(and(eq(users.id, n), isNull(users.integration_complete_email_sent_at)));
    const affected = (result as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows
      ?? (result as unknown as { affectedRows?: number }).affectedRows
      ?? 0;
    return affected === 1;
  },

  /**
   * Rollout backfill: closes the integration latch for everyone who already had
   * their first analysis resolved before this feature existed, so none of them
   * receives a follow-up about an integration that finished months ago. Runs
   * once, latched in app_settings. Returns the number of rows marked.
   */
  async markIntegrationCompleteEmailForExisting(): Promise<number> {
    const result = await db.execute(
      sql`UPDATE users
             SET integration_complete_email_sent_at = first_analysis_email_sent_at
           WHERE integration_complete_email_sent_at IS NULL
             AND first_analysis_email_sent_at IS NOT NULL`,
    );
    return (result as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows
      ?? (result as unknown as { affectedRows?: number }).affectedRows
      ?? 0;
  },

  /**
   * Everything the data-fetch gate needs to rule on one user, in one read.
   * `agency_managed` mirrors agencyAccessService: any mapping to a real agency.
   */
  async findFetchGateRow(id: string | number): Promise<{
    id: number;
    user_type: number;
    parent: number | null;
    stripe_status: string | null;
    created_at: number | null;
    db_name: string | null;
    data_fetch_paused_at: number | null;
    agency_managed: number | boolean | null;
    data_only?: number | null;
    billing_owner?: string | null;
    deleted_at?: number | null;
    sf_user_id?: string | null;
    esf_served_at?: number | null;
    managed_plan_at?: number | null;
  } | undefined> {
    const n = parseUserId(id);
    if (n === null) return undefined;
    const rows = await db
      .select({
        id:                   users.id,
        user_type:            users.user_type,
        parent:               users.parent,
        stripe_status:        users.stripe_status,
        created_at:           users.created_at,
        db_name:              users.db_name,
        data_fetch_paused_at: users.data_fetch_paused_at,
        managed_plan_at:      users.managed_plan_at,
        data_only:            users.data_only,
        billing_owner:        users.billing_owner,
        deleted_at:           users.deleted_at,
        sf_user_id:           users.sf_user_id,
        esf_served_at:        users.esf_served_at,
        agency_managed: sql<number>`EXISTS (
          SELECT 1 FROM agency_seller_mapping m
           WHERE m.seller_id = ${users.id} AND m.agency_id <> 0
        )`,
      })
      .from(users)
      .where(eq(users.id, n))
      .limit(1);
    return rows[0];
  },

  /**
   * Latch a data-fetch cut-off. Only the caller that flips it from null wins,
   * so two overlapping reconcilers (webhook + nightly seeder) log it once.
   */
  async markDataFetchPaused(id: string | number): Promise<boolean> {
    const n = parseUserId(id);
    if (n === null) return false;
    const now = Math.floor(Date.now() / 1000);
    const result = await db
      .update(users)
      .set({ data_fetch_paused_at: now, updated_at: now })
      .where(and(eq(users.id, n), isNull(users.data_fetch_paused_at)));
    const affected = (result as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows
      ?? (result as unknown as { affectedRows?: number }).affectedRows
      ?? 0;
    return affected === 1;
  },

  /**
   * Release a data-fetch cut-off. Returns true only for the caller that cleared
   * it — that caller alone runs the gap backfill, so it is never queued twice.
   */
  async clearDataFetchPaused(id: string | number): Promise<boolean> {
    const n = parseUserId(id);
    if (n === null) return false;
    const now = Math.floor(Date.now() / 1000);
    const result = await db
      .update(users)
      .set({ data_fetch_paused_at: null, updated_at: now })
      .where(and(eq(users.id, n), isNotNull(users.data_fetch_paused_at)));
    const affected = (result as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows
      ?? (result as unknown as { affectedRows?: number }).affectedRows
      ?? 0;
    return affected === 1;
  },

  /**
   * Rows for the daily ops digest: self-serve accounts that signed up on or
   * after `signedUpAfter` (Unix seconds).
   *
   * Excludes admins (never customers) and — via the parent filter below —
   * agency-managed clients, whose agency connects Amazon for them and pays on
   * their behalf, so neither digest column means anything for those rows.
   */
  async findOpsDigestCandidates(signedUpAfter: number): Promise<
    Array<{
      id: number;
      name: string;
      email: string;
      contact_no: string | null;
      country_code: string | null;
      user_type: number;
      stripe_id: string | null;
      stripe_status: string | null;
      db_name: string | null;
      created_at: number | null;
    }>
  > {
    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        contact_no: users.contact_no,
        country_code: users.country_code,
        user_type: users.user_type,
        parent: users.parent,
        managed_plan_at: users.managed_plan_at,
        stripe_id: users.stripe_id,
        stripe_status: users.stripe_status,
        db_name: users.db_name,
        created_at: users.created_at,
      })
      .from(users)
      .where(
        and(
          isNull(users.deleted_at),
          eq(users.email_verify, 1),
          eq(users.data_only, 0),
          notInArray(users.user_type, INTERNAL_USER_TYPES),
          gte(users.created_at, signedUpAfter),
        ),
      )
      .orderBy(desc(users.created_at));
    // `parent` is 0 for a self-serve account and the agency id for a managed one.
    // managed_plan_at: pays eStore Factory directly — no card or follow-up is owed.
    return rows
      .filter((r) => !r.parent && r.managed_plan_at == null)
      .map(({ parent: _parent, managed_plan_at: _managed, ...rest }) => rest);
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
    first_name?: string | undefined;
    last_name?: string | undefined;
    email: string;
    password: string;
    contact_no?: string | undefined;
    country_code?: string | undefined;
    acquisition?: AcquisitionColumns | undefined;
    otpCode: number;
  }): Promise<User> {
    const existing = await this.findByEmail(data.email);
    const now = Math.floor(Date.now() / 1000);
    const acq = data.acquisition;
    // A retry that arrives with no source (typed URL, bookmark) must not wipe the
    // campaign the first attempt came from, so the touch columns move only when
    // this attempt carries one. The request's IP / user agent always refresh.
    const acqOnRetry = !acq
      ? {}
      : acq.acquisition
        ? acq
        : { signup_ip: acq.signup_ip, signup_user_agent: acq.signup_user_agent };

    if (existing) {
      await db
        .update(users)
        .set({
          name:              data.name,
          // Re-signup before verifying overwrites the earlier attempt, so the
          // name parts have to move with it or the row keeps the old person's.
          first_name:        data.first_name ?? null,
          last_name:         data.last_name  ?? null,
          seller_name:       data.name,
          password:          data.password,
          contact_no:        data.contact_no ?? null,
          country_code:      data.country_code ?? null,
          email_verify:      0,
          verification_code: data.otpCode,
          updated_at:        now,
          ...acqOnRetry,
        })
        .where(eq(users.id, existing.id));

      const updated = await this.findById(existing.id);
      if (!updated) throw new Error('Failed to update pending signup');
      return updated;
    }

    try {
      await db.insert(users).values({
        name:              data.name,
        // The parts the signup form now collects. `name` is the composed display
        // name every consumer reads (emails, the tenant DB slug, team alerts);
        // these are kept alongside it so the two halves stay recoverable.
        first_name:        data.first_name ?? null,
        last_name:         data.last_name  ?? null,
        email:             data.email,
        password:          data.password,
        contact_no:        data.contact_no ?? null,
        country_code:      data.country_code ?? null,
        user_type:         USER_TYPE.ROLE_SELLER,
        seller_name:       data.name,
        email_verify:      0,
        verification_code: data.otpCode,
        migration_status:  0,
        // Must be set explicitly. The column defaults to 1 so the tenants that
        // predate the split stay valid without a backfill, which means a new row
        // that leaves it out claims its tables already exist — and the UI gate
        // reads this, not migration_status.
        core_migration_status: 0,
        created_at:        now,
        updated_at:        now,
        ...(acq ?? {}),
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
        // The database exists but holds no tables yet — the caller builds the core
        // four immediately after this and flips it to 1. Leaving it at whatever it
        // was would let the gate through in the gap.
        core_migration_status: 0,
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

  /** The user-facing setup gate — see core_migration_status in db/schema.ts. */
  async updateCoreMigrationStatus(id: string | number, status: 0 | 1 | 2): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    await db
      .update(users)
      .set({
        core_migration_status: status,
        updated_at:            Math.floor(Date.now() / 1000),
      })
      .where(eq(users.id, n));
  },

  /**
   * Tenants whose schema never fully landed — the background migration job was
   * lost (Redis flushed, process killed mid-deploy) or burned through its retries,
   * or the inline core step itself failed. The startup sweep re-drives these so
   * nobody is left permanently half-migrated with no one watching.
   *
   * Returns both statuses because they are repaired differently: a bad core is run
   * inline (four tables), a bad full schema goes back on the queue.
   */
  async findIncompleteMigrations(): Promise<
    Array<{ id: number; db_name: string; core_migration_status: number; migration_status: number }>
  > {
    const rows = await db
      .select({
        id: users.id,
        db_name: users.db_name,
        core_migration_status: users.core_migration_status,
        migration_status: users.migration_status,
      })
      .from(users)
      .where(
        and(
          or(ne(users.core_migration_status, 1), ne(users.migration_status, 1)),
          isNotNull(users.db_name),
          ne(users.db_name, ''),
        ),
      );
    return rows.filter(
      (r): r is { id: number; db_name: string; core_migration_status: number; migration_status: number } =>
        Boolean(r.db_name),
    );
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

  /** The weekly report's own opt-out (see users.weekly_report_subscribed). */
  async setWeeklyReportSubscribed(id: string | number, value: 0 | 1): Promise<void> {
    const n = parseUserId(id);
    if (n === null) return;
    await db
      .update(users)
      .set({ weekly_report_subscribed: value, updated_at: Math.floor(Date.now() / 1000) })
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
    ).catch(() => null);   // non-critical, Lambda sync is the authoritative fallback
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

  /**
   * Atomically claims one conversion-event latch. True only for the caller that
   * flipped it from NULL, so concurrent paths (webhook + success page, SP-API +
   * Ads-API callbacks) report the event once.
   */
  async claimTrackedFlag(
    id: string | number,
    flag: 'tracked_signup_at' | 'tracked_trial_at' | 'tracked_card_at' | 'tracked_paid_at',
  ): Promise<boolean> {
    const n = parseUserId(id);
    if (n === null) return false;
    const now = Math.floor(Date.now() / 1000);
    const result = await db
      .update(users)
      .set({ [flag]: now })
      .where(and(eq(users.id, n), isNull(users[flag])));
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
