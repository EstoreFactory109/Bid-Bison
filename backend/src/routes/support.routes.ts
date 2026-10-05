import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { sendSupportEmail } from '../services/mail.service.js';
import { lifecycleEventService } from '../services/lifecycle-event.service.js';

const router = Router();
router.use(authMiddleware);

const SupportSchema = z.object({
  subject: z.string().min(1, 'Subject is required').max(200),
  message: z.string().min(10, 'Message must be at least 10 characters').max(5000),
});

router.post('/support/contact', async (req, res) => {
  const parsed = SupportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ status: false, message: parsed.error.issues[0]?.message ?? 'Invalid input' });
    return;
  }
  try {
    await sendSupportEmail(req.user!.email, parsed.data.subject, parsed.data.message);
    // Lets the review-request email (flow 3 email 09) hold off for anyone with an
    // open question. No-op unless a lifecycle flow is switched on.
    void lifecycleEventService.emit(req.user!.id, 'support_request');
    res.json({ status: true, message: "Your message has been sent. We'll get back to you soon." });
  } catch {
    res.status(500).json({ status: false, message: 'Failed to send message. Please try again.' });
  }
});

export default router;
