import { Router } from 'express';
import { userController } from '../controllers/user.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { adminMiddleware } from '../middleware/admin.middleware.js';

const router = Router();

// All user routes require authentication
router.use(authMiddleware);

// ── Self-service routes (any authenticated user) ─────────────────────────────
// Specific sub-paths must come before /:id to avoid route shadowing
router.get('/get-all-sub-user',              (req, res) => userController.getAllSubUsers(req, res));
router.get('/get-all-seller',                (req, res) => userController.getAllSellers(req, res));
router.get('/switch-sub-user/:id',           (req, res) => userController.switchSubUser(req, res));
router.get('/client-invitation-mail/:id',    (req, res) => userController.sendClientInvitationMail(req, res));
router.put('/default-marketplace',           (req, res) => userController.setDefaultMarketplace(req, res));
router.put('/update-profile',                (req, res) => userController.updateSelfProfile(req, res));
router.put('/change-password',               (req, res) => userController.changeOwnPassword(req, res));
router.post('/check-email',                  (req, res) => userController.checkEmail(req, res));

// ── Admin-only routes (ROLE_SUPER_ADMIN required) ────────────────────────────
// switch-user generates a token for ANY user — admin-only to prevent impersonation
router.get('/switch-user/:id',  adminMiddleware, (req, res) => userController.switchUser(req, res));

// User CRUD — only admins may list, create, update, or delete other accounts
router.get('/',       adminMiddleware, (req, res) => userController.listUsers(req, res));
router.post('/',      adminMiddleware, (req, res) => userController.createUser(req, res));
router.post('/:id',   adminMiddleware, (req, res) => userController.updateUser(req, res));
router.delete('/:id', adminMiddleware, (req, res) => userController.deleteUser(req, res));

export default router;
