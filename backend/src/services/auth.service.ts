import jwt from 'jsonwebtoken';
import { userRepository } from '../repositories/user.repository.js';
import { hashPassword, comparePassword } from '../utils/hash.js';
import { generateResetToken, hashToken } from '../utils/token.js';
import { generateOtp, hashOtp, OTP_TTL_SECONDS, verifyOtp } from '../utils/otp.js';
import { sendOtpEmail } from './mail.service.js';
import { dbProvisionerService } from './db-provisioner.service.js';
import { jwtConfig } from '../config/jwt.config.js';
import type {
  SignupInput,
  LoginInput,
  AuthResponse,
  UserPublic,
  User,
  OtpPurpose,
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
    id:                  user.id,
    name:                user.name,
    email:               user.email,
    contact_no:          user.contact_no,
    is_verified:         user.is_verified,
    created_at:          user.created_at,
    updated_at:          user.updated_at,
    user_type:           user.user_type,
    status:              user.status,
    deleted_at:          user.deleted_at,
    seller_name:         user.seller_name,
    company_name:        user.company_name,
    photo:               user.photo,
    default_marketplace: user.default_marketplace,
    pending_reports:     user.pending_reports,
  };
}

export const authService = {
  async signup(input: SignupInput): Promise<{ message: string }> {
    const existing = await userRepository.findByEmail(input.email);
    if (existing?.is_verified) throw new Error('Email already exists');

    const hashedPassword = await hashPassword(input.password);
    const otp = generateOtp();
    const otpHash = await hashOtp(otp);
    const otpExpiry = Math.floor(Date.now() / 1000) + OTP_TTL_SECONDS;

    await userRepository.upsertPendingSignup({
      name: input.name,
      email: input.email,
      password: hashedPassword,
      contact_no: input.contact_no,
      otpHash,
      otpExpiry,
    });

    await sendOtpEmail(input.email, otp);
    return { message: 'OTP sent successfully' };
  },

  async sendOtp(input: { email: string }): Promise<{ message: string }> {
    const user = await userRepository.findByEmail(input.email);
    if (!user) return { message: 'If this email is registered, an OTP has been sent' };

    const otp = generateOtp();
    const otpHash = await hashOtp(otp);
    const otpExpiry = Math.floor(Date.now() / 1000) + OTP_TTL_SECONDS;

    await userRepository.updateOtp(user.id, otpHash, otpExpiry);
    await sendOtpEmail(input.email, otp);

    return { message: 'If this email is registered, an OTP has been sent' };
  },

  async completeSignup(input: { email: string; otp: string }): Promise<AuthResponse> {
    const user = await userRepository.findByEmail(input.email);
    if (!user) throw new Error('User not found');
    if (user.is_verified) throw new Error('Email already verified');
    if (!user.otp_hash || !user.otp_expiry) throw new Error('No pending verification');

    if (Math.floor(Date.now() / 1000) > user.otp_expiry) {
      await userRepository.clearOtp(user.id);
      throw new Error('OTP expired');
    }

    const validOtp = await verifyOtp(input.otp, user.otp_hash);
    if (!validOtp) throw new Error('Invalid OTP');

    await userRepository.verifyUser(user.id);
    await dbProvisionerService.provisionUserDb(user.id, user.name);
    const verifiedUser = await userRepository.findById(user.id);
    if (!verifiedUser) throw new Error('User not found');

    return {
      auth_token: generateToken(verifiedUser),
      user_data: { ...toPublic(verifiedUser), login_source: 'signup' },
    };
  },

  async verifyOtp(email: string, otp: string, purpose: OtpPurpose): Promise<{ message: string; auth_token?: string; reset_token?: string; user_data?: UserPublic & { login_source: string } }> {
    if (purpose === 'signup') {
      const result = await this.completeSignup({ email, otp });
      return { message: 'Email verified successfully', ...result };
    }

    // forgot_password path
    const user = await userRepository.findByEmail(email);
    if (!user) throw new Error('User not found');
    if (!user.is_verified) throw new Error('Account is not verified');
    if (!user.otp_hash || !user.otp_expiry) throw new Error('No pending OTP');

    if (Math.floor(Date.now() / 1000) > user.otp_expiry) {
      await userRepository.clearOtp(user.id);
      throw new Error('OTP expired');
    }

    const valid = await verifyOtp(otp, user.otp_hash);
    if (!valid) throw new Error('Invalid OTP');

    await userRepository.clearOtp(user.id);

    const rawToken = generateResetToken();
    const hashedToken = hashToken(rawToken);
    const expiry = Math.floor(Date.now() / 1000) + RESET_TOKEN_TTL;
    await userRepository.updateResetToken(user.id, hashedToken, expiry);

    return { message: 'OTP verified successfully', reset_token: rawToken };
  },

  async forgotPassword(input: { email: string }): Promise<{ message: string }> {
    const GENERIC_MSG = 'If this email is registered, an OTP has been sent';
    const user = await userRepository.findByEmail(input.email);
    if (!user || !user.is_verified) return { message: GENERIC_MSG };

    const otp = generateOtp();
    const otpHash = await hashOtp(otp);
    const otpExpiry = Math.floor(Date.now() / 1000) + OTP_TTL_SECONDS;

    await userRepository.updateOtp(user.id, otpHash, otpExpiry);
    await sendOtpEmail(input.email, otp);

    return { message: GENERIC_MSG };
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

    const hashedPassword = await hashPassword(newPassword);
    await userRepository.updatePassword(user.id, hashedPassword); // clears reset_token + expiry
    return { message: 'Password reset successfully' };
  },

  async login(input: LoginInput): Promise<AuthResponse> {
    const user = await userRepository.findByEmail(input.email);
    if (!user) throw new Error('Invalid credentials');
    if (!user.is_verified) throw new Error('Email is not verified');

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

  
};
