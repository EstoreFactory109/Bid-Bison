import type { users } from '../db/schema.js';

// Single source of truth: derived from Drizzle schema to guarantee DB/type alignment
export type User = typeof users.$inferSelect;

/** Safe subset for API responses — never include advertising secrets or tokens. */
export type UserPublic = Omit<
  User,
  | 'password'
  | 'verification_code'
  | 'db_name'
  | 'migration_status'
  | 'amazon_advertising_client_secret'
  | 'amazon_advertising_access_token'
  | 'amazon_advertising_refresh_token'
  | 'amazon_advertising_response'
  | 'amazon_advertising_token_type'
  | 'amazon_advertising_access_token_expiry'
>;
export type OtpPurpose = 'signup' | 'forgot_password';

export interface SignupInput {
  /** Composed by the controller from first + last; the app's single display name. */
  name: string;
  first_name?: string | undefined;
  last_name?: string | undefined;
  email: string;
  password: string;
  contact_no?: string | undefined;
  country_code?: string | undefined;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface AuthResponse {
  auth_token: string;
  user_data: UserPublic & { login_source: string; agency_state?: 'active' | 'inactive' | null };
}

export type SignupResponse = AuthResponse;
