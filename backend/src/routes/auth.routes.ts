import { Router } from 'express';
import { authController } from '../controllers/auth.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

const router = Router();

// --- Public routes (no JWT required) ---
router.post('/sign-up',                  (req, res) => authController.signup(req, res));
router.post('/send-otp',                 (req, res) => authController.sendOtp(req, res));
router.post('/forgot-password',          (req, res) => authController.forgotPassword(req, res));
router.post('/login',                   (req, res) => authController.login(req, res));
router.post('/verify-otp',              (req, res) => authController.verifyOtp(req, res));
router.post('/check-migration-status',  (req, res) => authController.checkMigrationStatusById(req, res));
router.put('/reset-password',           (req, res) => authController.resetPassword(req, res));
router.get('/countries',                (req, res) => authController.getCountries(req, res));

// --- Protected routes (JWT required) ---
router.post('/user-token', authMiddleware, (req, res) => authController.userToken(req, res));

// --- Static / shared ---
router.get('/filter-data', (req, res) => authController.filterData(req, res));

export default router;
