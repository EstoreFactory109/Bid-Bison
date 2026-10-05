import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { userRepository } from '../repositories/user.repository.js';
import {
  onboardingAutomationService,
  AUTOMATION_CONSENT_VERSION,
  type AutomationChoiceInput,
} from '../services/onboarding-automation.service.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket } from 'mysql2/promise';

const router = Router();
router.use(authMiddleware);

router.get('/onboarding/status', async (req, res) => {
  try {
    const user = await userRepository.findById(req.user!.id);
    if (!user?.db_name) {
      res.json({ status: true, data: { spConnected: false, adsConnected: false } });
      return;
    }
    const pool = getTenantPool(user.db_name);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT credential_type FROM user_credentials
       WHERE status = 1 AND deleted_at IS NULL`,
    );
    const types = new Set(rows.map((r) => String(r['credential_type'])));
    res.json({
      status: true,
      data: {
        spConnected:  types.has('SP-API'),
        adsConnected: types.has('Advertising-API'),
      },
    });
  } catch {
    res.status(500).json({ status: false, message: 'Failed to check onboarding status' });
  }
});

/**
 * Whether to put the automation question in front of this account, and under which terms.
 *
 * Mounted here rather than under /autopilot on purpose: this route has to answer for a
 * seller who has not finished onboarding and has no subscription, and the autopilot routes
 * sit behind the data guard, which would refuse exactly those accounts.
 */
router.get('/onboarding/automation', async (req, res) => {
  try {
    const [needsPrompt, platformEnabled] = await Promise.all([
      onboardingAutomationService.needsPrompt(req.user!.id),
      appSettingsRepository.getAutopilotEnabled().catch(() => false),
    ]);
    const allowed = platformEnabled;
    res.json({
      status: true,
      data: {
        should_prompt:    allowed && needsPrompt,
        available:        allowed,
        consent_version:  AUTOMATION_CONSENT_VERSION,
      },
    });
  } catch (err) {
    logger.error(`onboarding/automation status failed: ${err instanceof Error ? err.message : String(err)}`);
    res.status(500).json({ status: false, message: 'Failed to read automation status' });
  }
});

router.post('/onboarding/automation/snooze', async (req, res) => {
  try {
    await onboardingAutomationService.snooze(req.user!.id);
    res.json({ status: true, message: 'Snoozed.' });
  } catch (err) {
    logger.error(`onboarding/automation snooze failed: ${err instanceof Error ? err.message : String(err)}`);
    res.status(500).json({ status: false, message: 'Failed to snooze' });
  }
});

router.post('/onboarding/automation', async (req, res) => {
  try {
    const body = req.body as AutomationChoiceInput;
    if (body?.choice !== 'auto' && body?.choice !== 'manual') {
      res.status(400).json({ status: false, message: 'choice must be "auto" or "manual"' });
      return;
    }
    // Checked on the WRITE as well as the read. The status route above is advice to the UI;
    // this is the one that stops an account switching automation on while the platform
    // switch is off.
    if (body.choice === 'auto') {
      const platformEnabled = await appSettingsRepository.getAutopilotEnabled().catch(() => false);
      if (!platformEnabled) {
        res.status(403).json({ status: false, message: 'Automation is not available for this account yet.' });
        return;
      }
    }
    const data = await onboardingAutomationService.apply(req.user!.id, body);
    res.json({ status: true, message: 'Saved.', data });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to save automation choice';
    const bad = /required|must be|accepted|greater|at least|whole number/i.test(message);
    if (!bad) logger.error(`onboarding/automation save failed: ${message}`);
    res.status(bad ? 400 : 500).json({ status: false, message });
  }
});

export default router;
