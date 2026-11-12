import { Router } from 'express';
import { userController } from '../controllers/user.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { adminMiddleware } from '../middleware/admin.middleware.js';
import { agencyStatusMiddleware } from '../middleware/agency-status.middleware.js';
import { blockAccountManagerMiddleware } from '../middleware/account-manager.middleware.js';

const router = Router();

// All user routes require authentication
router.use(authMiddleware);

// ── Self-service routes (any authenticated user) ─────────────────────────────
// Specific sub-paths must come before /:id to avoid route shadowing
router.get('/get-all-sub-user',              (req, res) => userController.getAllSubUsers(req, res));
router.get('/get-all-seller',                (req, res) => userController.getAllSellers(req, res));
// Logging into a client is a product operation — blocked for suspended agencies.
router.get('/switch-sub-user/:id',           agencyStatusMiddleware, (req, res) => userController.switchSubUser(req, res));
router.get('/client-invitation-mail/:id',    (req, res) => userController.sendClientInvitationMail(req, res));
router.put('/default-marketplace',           (req, res) => userController.setDefaultMarketplace(req, res));
router.put('/update-profile',                blockAccountManagerMiddleware, (req, res) => userController.updateSelfProfile(req, res));
router.put('/change-password',               blockAccountManagerMiddleware, (req, res) => userController.changeOwnPassword(req, res));
router.post('/check-email',                  (req, res) => userController.checkEmail(req, res));

// ── Agency portal: self-service client management (active agencies only) ─────
router.post('/agency/client',        agencyStatusMiddleware, (req, res) => userController.createAgencyClient(req, res));
router.post('/agency/client/:id',    agencyStatusMiddleware, (req, res) => userController.updateAgencyClient(req, res));
router.delete('/agency/client/:id',  agencyStatusMiddleware, (req, res) => userController.deleteAgencyClient(req, res));
// Full "log in as client" — active agency only, ownership enforced in the service.
router.get('/agency/login-as/:id',   agencyStatusMiddleware, (req, res) => userController.agencyLoginAsClient(req, res));

// ── Admin-only routes (ROLE_SUPER_ADMIN required) ────────────────────────────
// switch-user generates a token for ANY user — admin-only to prevent impersonation
router.get('/switch-user/:id',  adminMiddleware, (req, res) => userController.switchUser(req, res));

// Agency listing for the admin Manage Agencies page
router.get('/agencies', adminMiddleware, (req, res) => userController.listAgencies(req, res));

// User CRUD — only admins may list, create, update, or delete other accounts
// /export and /country-stats must come before / so Express doesn't treat them as :id
router.get('/country-stats', adminMiddleware, (req, res) => userController.getCountryStats(req, res));
router.get('/source-stats',  adminMiddleware, (req, res) => userController.getSourceStats(req, res));
router.get('/export',        adminMiddleware, (req, res) => userController.exportUsers(req, res));
router.get('/',       adminMiddleware, (req, res) => userController.listUsers(req, res));
router.post('/',      adminMiddleware, (req, res) => userController.createUser(req, res));
router.post('/:id',   adminMiddleware, (req, res) => userController.updateUser(req, res));
router.delete('/:id', adminMiddleware, (req, res) => userController.deleteUser(req, res));

export default router;
