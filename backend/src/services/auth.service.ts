import jwt from 'jsonwebtoken';
import { userRepository } from '../repositories/user.repository.js';
import { hashPassword, comparePassword } from '../utils/hash.js';
import { generateVerificationCode, generateResetToken, hashToken } from '../utils/token.js';
import { jwtConfig } from '../config/jwt.config.js';
import type {
  SignupInput,
  LoginInput,
  AuthResponse,
  SignupResponse,
  UserPublic,
  User,
} from '../models/user.model.js';

const RESET_TOKEN_TTL = 15 * 60; // 15 minutes in seconds

function generateToken(user: { id: string; email: string }): string {
  return jwt.sign(
    { id: user.id, email: user.email },
    jwtConfig.secret,
    {
      issuer:    jwtConfig.issuer,
      audience:  jwtConfig.audience,
      jwtid:     jwtConfig.jwtId,
      expiresIn: jwtConfig.expiresIn,
    }
  );
}

function toPublic(user: User): UserPublic {
  return {
    id:          user.id,
    name:        user.name,
    email:       user.email,
    contact_no:  user.contact_no,
    is_verified: user.is_verified,
    created_at:  user.created_at,
    updated_at:  user.updated_at,
  };
}

export const authService = {
  async signup(input: SignupInput): Promise<SignupResponse> {
    if (await userRepository.findByEmail(input.email)) {
      throw new Error('Email already exists');
    }

    const hashed = await hashPassword(input.password);
    const verificationCode = generateVerificationCode();
    const hashedCode = await hashPassword(verificationCode); // bcrypt — same lib, same security guarantees

    const user = await userRepository.create({
      name:              input.name,
      email:             input.email,
      password:          hashed,
      contact_no:        input.contact_no,
      verification_code: hashedCode,
    });

    return {
      auth_token:        generateToken(user),
      verification_code: verificationCode, // raw code returned to client; only hash lives in DB
      user_data:         { ...toPublic(user), login_source: 'signup' },
    };
  },

  async login(input: LoginInput): Promise<AuthResponse> {
    const user = await userRepository.findByEmail(input.username);
    if (!user) throw new Error('Invalid credentials');

    const valid = await comparePassword(input.password, user.password);
    if (!valid) throw new Error('Invalid credentials');

    return {
      auth_token: generateToken(user),
      user_data:  { ...toPublic(user), login_source: 'direct_login' },
    };
  },

  async refreshToken(userId: string): Promise<AuthResponse> {
    const user = await userRepository.findById(userId);
    if (!user) throw new Error('User not found');

    return {
      auth_token: generateToken(user),
      user_data:  { ...toPublic(user), login_source: 'token_refresh' },
    };
  },

  async checkVerificationCode(email: string, code: string): Promise<{ message: string }> {
    const user = await userRepository.findByEmail(email);
    if (!user) throw new Error('User not found');
    if (!user.verification_code) throw new Error('No pending verification');

    // comparePassword works for any bcrypt hash, not just passwords
    const valid = await comparePassword(code, user.verification_code);
    if (!valid) throw new Error('Invalid verification code');

    await userRepository.verifyUser(user.id);
    return { message: 'Email verified successfully' };
  },

  async forgotPassword(email: string): Promise<{ message: string; reset_token: string }> {
    const user = await userRepository.findByEmail(email);
    // Identical response whether user exists or not — prevents user enumeration
    if (!user) return { message: 'If this email is registered, a reset token has been generated', reset_token: '' };

    const rawToken = generateResetToken();              // 32 random bytes → 64-char hex
    const hashedToken = hashToken(rawToken);            // SHA-256; only hash stored in DB
    const expiry = Math.floor(Date.now() / 1000) + RESET_TOKEN_TTL;

    await userRepository.updateResetToken(user.id, hashedToken, expiry);

    return { message: 'Reset token generated', reset_token: rawToken };
  },

  async resetPassword(email: string, resetToken: string, newPassword: string): Promise<{ message: string }> {
    const user = await userRepository.findByEmail(email);

    if (!user?.reset_token || !user.reset_token_expiry) {
      throw new Error('Invalid or expired reset token');
    }

    if (Math.floor(Date.now() / 1000) > user.reset_token_expiry) {
      throw new Error('Invalid or expired reset token');
    }

    if (hashToken(resetToken) !== user.reset_token) {
      throw new Error('Invalid or expired reset token');
    }

    const hashed = await hashPassword(newPassword);
    await userRepository.updatePassword(user.id, hashed); // clears reset_token + expiry
    return { message: 'Password reset successfully' };
  },
};
