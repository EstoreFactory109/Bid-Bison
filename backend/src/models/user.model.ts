import type { users } from '../db/schema.js';

// Single source of truth: derived from Drizzle schema to guarantee DB/type alignment
export type User = typeof users.$inferSelect;
export type UserPublic = Omit<User, 'password' | 'verification_code' | 'reset_token' | 'reset_token_expiry'>;

export interface SignupInput {
  name: string;
  email: string;
  password: string;
  contact_no?: string | undefined;
}

export interface LoginInput {
  username: string; // mirrors PHP LoginForm: username = email field
  password: string;
}

export interface AuthResponse {
  auth_token: string;
  user_data: UserPublic & { login_source: string };
}

export interface SignupResponse extends AuthResponse {
  verification_code: string; // returned directly since no email sending
}
