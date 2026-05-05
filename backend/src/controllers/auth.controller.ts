import type { Request, Response } from 'express';
import { authService } from '../services/auth.service.js';
import { countries } from '../utils/countries.js';
import type { LoginInput, OtpPurpose } from '../models/user.model.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LEN = 6;

export const authController = {
  async signup(req: Request, res: Response): Promise<void> {
    const { name, email, password, contact_no } = req.body as {
      name?: string;
      email?: string;
      password?: string;
      contact_no?: string;
    };

    if (!name || !email || !password) {
      res.status(400).json({ message: 'name, email, and password are required' });
      return;
    }
    if (!EMAIL_RE.test(email)) {
      res.status(400).json({ message: 'Invalid email format' });
      return;
    }
    if (password.length < MIN_PASSWORD_LEN) {
      res.status(400).json({ message: `Password must be at least ${MIN_PASSWORD_LEN} characters` });
      return;
    }

    try {
      const result = await authService.signup({ name, email, password, contact_no });
      res.status(200).json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to send signup OTP';
      if (message === 'Email already exists') {
        res.status(409).json({ message });
      } else {
        res.status(500).json({ message: 'Failed to send signup OTP' });
      }
    }
  },

  async sendOtp(req: Request, res: Response): Promise<void> {
    const { email } = req.body as {
      email?: string;
    };

    if (!email) {
      res.status(400).json({ message: 'email is required' });
      return;
    }
    if (!EMAIL_RE.test(email)) {
      res.status(400).json({ message: 'Invalid email format' });
      return;
    }

    try {
      const result = await authService.sendOtp({ email });
      res.status(200).json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to send OTP';
      res.status(500).json({ message });
    }
  },

  async forgotPassword(req: Request, res: Response): Promise<void> {
    const { email } = req.body as { email?: string };

    if (!email) {
      res.status(400).json({ message: 'email is required' });
      return;
    }
    if (!EMAIL_RE.test(email)) {
      res.status(400).json({ message: 'Invalid email format' });
      return;
    }

    try {
      const result = await authService.forgotPassword({ email });
      res.status(200).json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to send OTP';
      res.status(500).json({ message });
    }
  },

  async login(req: Request, res: Response): Promise<void> {
    const { email, password } = req.body as LoginInput;

    if (!email || !password) {
      res.status(400).json({ message: 'email and password are required' });
      return;
    }
    if (!EMAIL_RE.test(email)) {
      res.status(400).json({ message: 'Invalid email format' });
      return;
    }

    try {
      const result = await authService.login({ email, password });
      res.status(200).json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Login failed';
      res.status(401).json({ message });
    }
  },

  async userToken(req: Request, res: Response): Promise<void> {
    const userId = req.user?.id;
    if (!userId) {
      res.status(401).json({ message: 'Unauthorized' });
      return;
    }

    try {
      const result = await authService.refreshToken(userId);
      res.status(200).json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Token refresh failed';
      res.status(401).json({ message });
    }
  },

  async verifyOtp(req: Request, res: Response): Promise<void> {
    const { email, otp, purpose } = req.body as { email?: string; otp?: string; purpose?: OtpPurpose };

    if (!email || !otp || !purpose) {
      res.status(400).json({ message: 'email, otp, and purpose are required' });
      return;
    }

    try {
      const result = await authService.verifyOtp(email, otp, purpose);
      res.status(200).json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Verification failed';
      res.status(400).json({ message });
    }
  },

  checkMigrationStatus(_req: Request, res: Response): void {
    res.status(200).json({ migrated: true });
  },

  async resetPassword(req: Request, res: Response): Promise<void> {
    const { email, reset_token, new_password } = req.body as {
      email?: string;
      reset_token?: string;
      new_password?: string;
    };

    if (!email || !reset_token || !new_password) {
      res.status(400).json({ message: 'email, reset_token, and new_password are required' });
      return;
    }
    if (new_password.length < MIN_PASSWORD_LEN) {
      res.status(400).json({ message: `Password must be at least ${MIN_PASSWORD_LEN} characters` });
      return;
    }

    try {
      const result = await authService.resetPassword(email, reset_token, new_password);
      res.status(200).json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Password reset failed';
      res.status(400).json({ message });
    }
  },

  getCountries(_req: Request, res: Response): void {
    res.status(200).json({ countries });
  },
};
