import { firstFetchStatusService } from '../services/first-fetch-status.service.js';
import { reportAccessIssues } from '../utils/sp-report-access.util.js';
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { userRepository } from '../repositories/user.repository.js';
import {
  onboardingAutomationService,
  AUTOMATION_CONSENT_VERSION,
  type AutomationChoiceInput,
} from '../services/onboarding-automation.service.js';
import { withoutV2Input } from '../utils/autopilot-goal.util.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { logger } from '../utils/logger.js';
import { cardNeededFor } from '../middleware/subscription-status.middleware.js';
import { MARKETPLACE_LIST } from '../utils/marketplace.data.js';
import type { RowDataPacket } from 'mysql2/promise';

const router = Router();
router.use(authMiddleware);

/**
 * The marketplace the seller connected SP-API for — the earliest live SP-API
 * credential. The onboarding wizard keeps its chosen marketplace in
 * localStorage, which login wipes; without this, a seller who connected SP-API
 * and came back through the login page resumed at the Ads step with no
 * marketplace, so no ad profile ever matched and "Reconnect" looped forever.
 */
export function resolveSpMarketplace(
  rows: Array<Record<string, unknown>>,
): { id: string; name: string } | null {
  const sp = rows.find((r) => String(r['credential_type']) === 'SP-API' && r['marketplace_id']);
  if (!sp) return null;
  const id = String(sp['marketplace_id']);
  const name =
    (sp['marketplace'] ? String(sp['marketplace']) : '') ||
    MARKETPLACE_LIST.find((m) => m.id === id)?.name ||
    id;
  return { id, name };
}

router.get('/onboarding/status', async (req, res) => {
  try {
    const user = await userRepository.findById(req.user!.id);
    // eStore Factory clients wait on a "loading your data" screen until their first Amazon fetch has arrived.
    const firstFetch = user ? await firstFetchStatusService.forUser(user).catch(() => ({ state: 'loading' as const, done: 0, total: 0 })) : null;
    if (!user?.db_name) {
      res.json({ status: true, data: { spConnected: false, adsConnected: false, spMarketplace: null, needsReconnect: [], reportAccess: [], firstFetch } });
      return;
    }
    const pool = getTenantPool(user.db_name);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT credential_type, marketplace_id, marketplace, reconnect_required_at
         FROM user_credentials
        WHERE status = 1 AND deleted_at IS NULL
        ORDER BY id ASC`,
    );
    const types = new Set(rows.map((r) => String(r['credential_type'])));

    // Which connections Amazon has stopped accepting. Served from THIS route on purpose:
    // it sits outside the data guard, so an account whose subscription or agency state has
    // lapsed is still told its Amazon link is broken — and those are exactly the accounts
    // most likely to have been away long enough for the grant to be revoked.
    const needsReconnect = rows
      .filter((r) => r['reconnect_required_at'] != null)
      .map((r) => ({
        credential_type: String(r['credential_type']),
        marketplace:     String(r['marketplace'] ?? ''),
        marketplace_id:  String(r['marketplace_id'] ?? ''),
        since:           Number(r['reconnect_required_at']),
      }));

    // SP-API reports Amazon refuses for this connection (a missing role, e.g. Sales and
    // Traffic needs Brand Analytics), written by ts_pipeline. Read separately so a tenant
    // whose table has not got the column yet still gets everything above.
    const [accessRows] = await pool.query<RowDataPacket[]>(
      `SELECT marketplace_id, marketplace, credential_details, report_access_denied
         FROM user_credentials
        WHERE credential_type = 'SP-API' AND status = 1 AND deleted_at IS NULL
          AND report_access_denied IS NOT NULL`,
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const reportAccess = reportAccessIssues(accessRows as RowDataPacket[]);

    res.json({
      status: true,
      data: {
        spConnected:   types.has('SP-API'),
        adsConnected:  types.has('Advertising-API'),
        // When both were first connected (Unix seconds). The browser reports the
        // connect_amazon conversion only while this is recent.
        connectedAt:   user.connected_at ?? null,
        spMarketplace: resolveSpMarketplace(rows),
        needsReconnect,
        reportAccess,
        firstFetch,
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
      // Viewing is free; running Autopilot needs a card (subscriptionStatusMiddleware).
      if (!req.impersonated && (await cardNeededFor(req.user!.id)) !== null) {
        res.status(403).json({ status: false, code: 'SUBSCRIPTION_REQUIRED', message: 'Add a card to run Autopilot. Viewing your data stays free.' });
        return;
      }
    }
    // Goals other than ACoS, rules and levers only for Bid Bison staff inside the account.
    const input = req.impersonated === true ? body : withoutV2Input(body);
    const data = await onboardingAutomationService.apply(req.user!.id, input);
    res.json({ status: true, message: 'Saved.', data });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to save automation choice';
    const bad = /required|must be|accepted|greater|at least|whole number/i.test(message);
    if (!bad) logger.error(`onboarding/automation save failed: ${message}`);
    res.status(bad ? 400 : 500).json({ status: false, message });
  }
});

export default router;
