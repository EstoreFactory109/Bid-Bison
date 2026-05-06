import { Router } from 'express';
import { systemLogController } from '../controllers/system-log.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';

const router = Router();

// All routes require auth
router.use(authMiddleware);

// Mounted at /api/v1 — paths match PHP routes exactly
router.get('/user/central-log-system', (req, res) => systemLogController.centralLogSystem(req, res));
router.get('/user/system-error-log',   (req, res) => systemLogController.userSystemLog(req, res));
router.get('/user/data-scheduler',     (req, res) => systemLogController.dataScheduler(req, res));
router.get('/event-name-list',         (req, res) => systemLogController.eventNameList(req, res));

export default router;
