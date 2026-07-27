import { Router } from 'express';
import { emailTrackController } from '../controllers/email-track.controller.js';

const router = Router();

// Public — no auth. Redirect-through-tracking for lifecycle-email CTA links.
router.get('/email-track/click', emailTrackController.click);

export default router;
