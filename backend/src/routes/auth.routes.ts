import { Router } from 'express';
import { z } from 'zod';
import { authController } from '../controllers/auth.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { authLimiter } from '../middleware/rate-limit.middleware.js';
import { validate } from '../middleware/validate.middleware.js';

// ── Validation schemas ────────────────────────────────────────────────────────

const SignUpSchema = z.object({
  email:    z.string().email('Valid email required'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  name:     z.string().min(1, 'Name is required').optional(),
});

const LoginSchema = z.object({
  email:    z.string().email('Valid email required'),
  password: z.string().min(1, 'Password is required'),
});

const EmailSchema = z.object({
  email: z.string().email('Valid email required'),
});

const OtpSchema = z.object({
  otp:   z.string().min(4, 'OTP is required'),
  email: z.string().email().optional(),
});

const ResetPasswordSchema = z.object({
  password:        z.string().min(6, 'Password must be at least 6 characters'),
  confirm_password: z.string().min(1).optional(),
  token:           z.string().min(1, 'Reset token is required').optional(),
});

// ─────────────────────────────────────────────────────────────────────────────

const router = Router();

// --- Public routes (no JWT required) ---
// Auth-sensitive endpoints: strict rate limiter + Zod body validation
router.post('/sign-up',              authLimiter, validate({ body: SignUpSchema }),        (req, res) => authController.signup(req, res));
router.post('/send-otp',             authLimiter, validate({ body: EmailSchema }),         (req, res) => authController.sendOtp(req, res));
router.post('/forgot-password',      authLimiter, validate({ body: EmailSchema }),         (req, res) => authController.forgotPassword(req, res));
router.post('/login',                authLimiter, validate({ body: LoginSchema }),         (req, res) => authController.login(req, res));
router.post('/verify-otp',           authLimiter, validate({ body: OtpSchema }),           (req, res) => authController.verifyOtp(req, res));
router.post('/check-migration-status',           (req, res) => authController.checkMigrationStatusById(req, res));
router.put('/reset-password',        authLimiter, validate({ body: ResetPasswordSchema }), (req, res) => authController.resetPassword(req, res));
router.get('/countries',                                                                   (req, res) => authController.getCountries(req, res));

// --- Protected routes (JWT required) ---
router.post('/user-token', authMiddleware, (req, res) => authController.userToken(req, res));

// --- Static / shared ---
router.get('/filter-data', (req, res) => authController.filterData(req, res));

export default router;
