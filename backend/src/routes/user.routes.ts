import { Router } from 'express';
import { userController } from '../controllers/user.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

const router = Router();

// All user routes require authentication
router.use(authMiddleware);

// Specific sub-paths must come before /:id to avoid route shadowing
router.get('/get-all-sub-user',              (req, res) => userController.getAllSubUsers(req, res));
router.get('/get-all-seller',                (req, res) => userController.getAllSellers(req, res));
router.get('/switch-user/:id',               (req, res) => userController.switchUser(req, res));
router.get('/switch-sub-user/:id',           (req, res) => userController.switchSubUser(req, res));
router.get('/client-invitation-mail/:id',    (req, res) => userController.sendClientInvitationMail(req, res));
router.put('/default-marketplace',           (req, res) => userController.setDefaultMarketplace(req, res));
router.post('/check-email',                  (req, res) => userController.checkEmail(req, res));

// CRUD
router.get('/',      (req, res) => userController.listUsers(req, res));
router.post('/',     (req, res) => userController.createUser(req, res));
router.post('/:id',  (req, res) => userController.updateUser(req, res));
router.delete('/:id', (req, res) => userController.deleteUser(req, res));

export default router;
