import { Router } from 'express';
import { z } from 'zod';
import { authController } from '../controllers/auth.controller.js';
import { esfSessionController } from '../controllers/esf-session.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { authLimiter } from '../middleware/rate-limit.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { selfServeClosed } from '../middleware/esf-billing.middleware.js';

// ── Validation schemas ────────────────────────────────────────────────────────

const SignUpSchema = z.object({
  email:        z.string().email('Valid email required'),
  password:     z.string().min(6, 'Password must be at least 6 characters'),
  // The form collects the two parts; `name` stays accepted so an older caller
  // that still posts a single full name keeps working.
  first_name:   z.string().min(1, 'First name is required').optional(),
  last_name:    z.string().min(1, 'Last name is required').optional(),
  name:         z.string().min(1, 'Name is required').optional(),
  // Must be listed here or the validate middleware strips them from req.body
  // (Zod drops unknown keys), which is why the phone was never saved at signup.
  contact_no:   z.string().optional(),
  country_code: z.string().optional(),
  // Where the user came from (URL params + the bidbison.com `bb_attr` cookie).
  // Loose on purpose: unknown keys are dropped and oversize values clipped later
  // (acquisition.util), so bad attribution can never fail a signup.
  acquisition:  z.object({
    first_touch: z.record(z.string(), z.unknown()).optional(),
    last_touch:  z.record(z.string(), z.unknown()).optional(),
    fbp:         z.string().max(512).nullable().optional(),
    fbc:         z.string().max(1024).nullable().optional(),
    signup_page: z.string().max(512).optional(),
  }).optional().catch(undefined),
});

const LoginSchema = z.object({
  email:    z.string().email('Valid email required'),
  password: z.string().min(1, 'Password is required'),
});

const EmailSchema = z.object({
  email: z.string().email('Valid email required'),
});

const OtpSchema = z.object({
  otp:     z.string().min(4, 'OTP is required'),
  email:   z.string().email().optional(),
  purpose: z.enum(['signup', 'forgot_password'] as const, {
    error: 'purpose must be "signup" or "forgot_password"',
  }),
});

const ResetPasswordSchema = z.object({
  email:        z.string().email('Valid email required'),
  otp:          z.string().min(1, 'OTP is required').or(z.string().min(1)).optional(),
  verification_code: z.string().min(1).optional(),
  new_password: z.string().min(6, 'Password must be at least 6 characters'),
}).refine(data => data.otp || data.verification_code, {
  message: 'otp or verification_code is required',
  path: ['otp'],
});

// ─────────────────────────────────────────────────────────────────────────────

const router = Router();

// --- Public routes (no JWT required) ---
// Auth-sensitive endpoints: strict rate limiter + Zod body validation
router.post('/sign-up',              selfServeClosed('signup'), authLimiter, validate({ body: SignUpSchema }),        (req, res) => authController.signup(req, res));
router.post('/send-otp',             authLimiter, validate({ body: EmailSchema }),         (req, res) => authController.sendOtp(req, res));
router.post('/forgot-password',      authLimiter, validate({ body: EmailSchema }),         (req, res) => authController.forgotPassword(req, res));
router.post('/login',                authLimiter, validate({ body: LoginSchema }),         (req, res) => authController.login(req, res));
router.post('/verify-otp',           authLimiter, validate({ body: OtpSchema }),           (req, res) => authController.verifyOtp(req, res));
router.post('/check-migration-status',           (req, res) => authController.checkMigrationStatusById(req, res));
router.put('/reset-password',        authLimiter, validate({ body: ResetPasswordSchema }), (req, res) => authController.resetPassword(req, res));
router.get('/countries',                                                                   (req, res) => authController.getCountries(req, res));

// --- Protected routes (JWT required) ---
router.post('/user-token', authMiddleware, (req, res) => authController.userToken(req, res));
// Common login: trade the eStore Factory session cookie (esf_at) for a short Bid Bison session (services/esf-session.service.ts).
// No authLimiter: it runs on every page load and every 15 minutes, and a signed token cannot be guessed (apiLimiter applies).
router.post('/esf/session', (req, res) => esfSessionController.exchange(req, res));

// --- Static / shared ---
router.get('/filter-data', (req, res) => authController.filterData(req, res));

export default router;
