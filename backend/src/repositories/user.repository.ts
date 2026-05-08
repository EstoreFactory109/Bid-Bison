import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../config/db.js';
import { users } from '../db/schema.js';
import type { User } from '../models/user.model.js';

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

  async findById(id: string): Promise<User | undefined> {
    const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
    return rows[0];
  },

  async create(data: {
    name: string;
    email: string;
    password: string;
    contact_no?: string | undefined;
  }): Promise<User> {
    const id = randomUUID();
    const now = Math.floor(Date.now() / 1000);

    try {
      await db.insert(users).values({
        id,
        name:              data.name,
        email:             data.email,
        password:          data.password,
        contact_no:        data.contact_no ?? null,
        is_verified:       true,
        created_at:        now,
        updated_at:        now,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new Error('Email already exists');
      throw err;
    }

    const user = await this.findById(id);
    if (!user) throw new Error('Failed to create user');
    return user;
  },

  async updateOtp(id: string, otpHash: string, otpExpiry: number): Promise<void> {
    await db.update(users)
      .set({
        otp_hash:   otpHash,
        otp_expiry: otpExpiry,
        updated_at: Math.floor(Date.now() / 1000),
      })
      .where(eq(users.id, id));
  },

  async clearOtp(id: string): Promise<void> {
    await db.update(users)
      .set({
        otp_hash:   null,
        otp_expiry: null,
        updated_at: Math.floor(Date.now() / 1000),
      })
      .where(eq(users.id, id));
  },

  async upsertPendingSignup(data: {
    name: string;
    email: string;
    password: string;
    contact_no?: string | undefined;
    otpHash: string;
    otpExpiry: number;
  }): Promise<User> {
    const existing = await this.findByEmail(data.email);
    const now = Math.floor(Date.now() / 1000);

    if (existing) {
      await db.update(users)
        .set({
          name:              data.name,
          password:          data.password,
          contact_no:        data.contact_no ?? null,
          is_verified:       false,
          otp_hash:          data.otpHash,
          otp_expiry:        data.otpExpiry,
          updated_at:        now,
        })
        .where(eq(users.id, existing.id));

      const updated = await this.findById(existing.id);
      if (!updated) throw new Error('Failed to update pending signup');
      return updated;
    }

    const id = randomUUID();
    await db.insert(users).values({
      id,
      name:              data.name,
      email:             data.email,
      password:          data.password,
      contact_no:        data.contact_no ?? null,
      is_verified:       false,
      otp_hash:          data.otpHash,
      otp_expiry:        data.otpExpiry,
      created_at:        now,
      updated_at:        now,
    });
    const created = await this.findById(id);
    if (!created) throw new Error('Failed to create pending signup');
    return created;
  },

  async verifyUser(id: string): Promise<void> {
    await db.update(users)
      .set({
        is_verified: true,
        otp_hash:    null,
        otp_expiry:  null,
        updated_at:  Math.floor(Date.now() / 1000),
      })
      .where(eq(users.id, id));
  },

  async updateResetToken(id: string, hashedToken: string, expiry: number): Promise<void> {
    await db.update(users)
      .set({ reset_token: hashedToken, reset_token_expiry: expiry, updated_at: Math.floor(Date.now() / 1000) })
      .where(eq(users.id, id));
  },

  async updatePassword(id: string, hashedPassword: string): Promise<void> {
    await db.update(users)
      .set({
        password:           hashedPassword,
        otp_hash:           null,
        otp_expiry:         null,
        reset_token:        null,
        reset_token_expiry: null,
        updated_at:         Math.floor(Date.now() / 1000),
      })
      .where(eq(users.id, id));
  },

  async saveUserDb(id: string, dbName: string): Promise<void> {
    await db.update(users)
      .set({
        db_name:          dbName,
        migration_status: 0,
        updated_at:       Math.floor(Date.now() / 1000),
      })
      .where(eq(users.id, id));
  },

  async updateMigrationStatus(id: string, migrationStatus: 0 | 1 | 2): Promise<void> {
    await db.update(users)
      .set({
        migration_status: migrationStatus,
        updated_at:       Math.floor(Date.now() / 1000),
      })
      .where(eq(users.id, id));
  },

  async findActiveWithDb(): Promise<Array<{ id: string; db_name: string }>> {
    const rows = await db
      .select({ id: users.id, db_name: users.db_name })
      .from(users)
      .where(eq(users.migration_status, 1));
    return rows.filter((r): r is { id: string; db_name: string } => Boolean(r.db_name));
  },

  async updateAdvertisingFields(id: string, fields: {
    amazon_advertising_client_id?: string;
    amazon_advertising_client_secret?: string;
    amazon_advertising_return_url?: string;
    amazon_advertising_response?: string;
    amazon_advertising_access_token?: string;
    amazon_advertising_refresh_token?: string;
    amazon_advertising_token_type?: string;
    amazon_advertising_access_token_expiry?: number;
  }): Promise<void> {
    await db.update(users)
      .set({ ...fields, updated_at: Math.floor(Date.now() / 1000) })
      .where(eq(users.id, id));
  },
};
