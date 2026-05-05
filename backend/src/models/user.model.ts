import type { users } from '../db/schema.js';

// Single source of truth: derived from Drizzle schema to guarantee DB/type alignment
export type User = typeof users.$inferSelect;
export type UserPublic = Omit<User, 'password' | 'otp_hash' | 'otp_expiry' | 'reset_token' | 'reset_token_expiry' | 'db_name' | 'migration_status'>;
export type OtpPurpose = 'signup' | 'forgot_password';

export interface SignupInput {
  name: string;
  email: string;
  password: string;
  contact_no?: string | undefined;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface AuthResponse {
  auth_token: string;
  user_data: UserPublic & { login_source: string };
}

export type SignupResponse = AuthResponse;
