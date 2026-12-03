/**
 * autopilot.controller.ts — HTTP surface for Autopilot.
 *
 * Thin by design: every decision lives in autopilot.service.ts. These handlers read
 * req.user, coerce query params, and map thrown errors onto status codes.
 *
 * Response envelope is the house `{ success, message, data }`.
 */

import type { Request, Response } from 'express';
import { autopilotService } from '../services/autopilot.service.js';
import { autopilotInsightsService, budgetPacerService } from '../services/autopilot-insights.service.js';
import { daypartingAutopilotService } from '../services/dayparting-autopilot.service.js';
import { daypartingMonitorService } from '../services/dayparting-monitor.service.js';
import { isAmsAllowedForUser } from '../config/ams.config.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { jitterDay } from '../services/scheduler.service.js';
import { logger } from '../utils/logger.js';
import { subscriptionPauseGate } from '../services/subscription-pause-gate.service.js';
import { onboardingAutomationService, stockExtrasOf, type StockRuleExtrasInput } from '../services/onboarding-automation.service.js';
import type { AutopilotSettings, PlanStatus } from '../types/autopilot.types.js';
import { clientErrorMessage } from '../utils/client-error.util.js';
import { userRepository } from '../repositories/user.repository.js';
import { withoutV2Input } from '../utils/autopilot-goal.util.js';

/**
 * Validation failures and missing rows must not read as server faults — a seller who
 * typed a bad ACoS should see 400, and the ops dashboard should not count it as a 5xx.
 */
function statusFor(message: string): number {
  if (/not found/i.test(message)) return 404;
  if (/required|must be|valid|greater than|not active|nothing to/i.test(message)) return 400;
  return 500;
}

function fail(res: Response, err: unknown, context: string, correlationId?: string): void {
  const message = clientErrorMessage(err, 'Something went wrong');
  const status = statusFor(message);
  if (status >= 500) {
    logger.error(`autopilot-controller: ${context} failed - ${message}`, { correlationId });
  }
  res.status(status).json({ success: false, message });
}

/**
 * Whether Autopilot can actually do anything for this account right now.
 *
 * One gate now, not two: the admin platform switch. The per-account allowlist that used to
 * sit in front of it has been taken out of every runtime path — the feature is open to all
 * accounts, and the switch is what opens or closes it.
 */
async function resolvePlatformEnabled(_userId: string): Promise<boolean> {
  return appSettingsRepository.getAutopilotEnabled();
}

function requireMarketplace(req: Request): string {
  const raw = (req.query['marketplace_id'] ?? (req.body as Record<string, unknown>)?.['marketplace_id']) ?? '';
  const id = String(raw).trim();
  if (!id) throw new Error('marketplace_id is required');
  return id;
}

/**
 * The marketplace's bid floor, flattened onto the settings payload.
 *
 * `min_bid` is null for the marketplaces whose currency we do not record — the form then
 * asks only for a positive number rather than quoting a figure in the wrong money.
 */
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/**
 * The weekday this account's weekly plan is built on.
 *
 * Accounts are spread across all seven days rather than all landing on Monday, so the UI
 * cannot name a fixed day any more. It is derived from the SAME hash the scheduler uses, so
 * this is the real answer rather than a guess — and it needs no Redis lookup, which a
 * settings request should not be doing.
 */
function planDayFields(userId: string, marketplaceId: string): { plan_weekday: number; plan_weekday_label: string } {
  const day = jitterDay(`${userId}:${marketplaceId}`);
  return { plan_weekday: day, plan_weekday_label: WEEKDAYS[day] ?? 'Monday' };
}

function bidLimitFields(marketplaceId: string): { min_bid: number | null; bid_decimals: number; bid_currency: string | null } {
  const limits = getBidLimits(marketplaceId);
  return { min_bid: limits.minBid, bid_decimals: limits.decimals, bid_currency: limits.currency };
}

/** One read-only page endpoint: resolve the tenant, run, wrap. */
async function pageRead(
  req: Request, res: Response, context: string,
  run: (userId: string, dbName: string, marketplaceId: string) => Promise<unknown>,
): Promise<void> {
  try {
    const marketplaceId = requireMarketplace(req);
    const { dbName } = await autopilotService.resolveDb(req.user!.id);
    const data = await run(req.user!.id, dbName, marketplaceId);
    res.status(200).json({ success: true, message: 'Data Found.', data });
  } catch (err) {
    fail(res, err, context, req.correlationId);
  }
}

export const autopilotController = {
  // GET /api/v1/autopilot/status?marketplace_id= — the one sentence at the top of the page
  async status(req: Request, res: Response): Promise<void> {
    await pageRead(req, res, 'status', (u, db, m) => autopilotInsightsService.status(u, db, m));
  },

  // GET /api/v1/autopilot/kpis?marketplace_id=
  async kpis(req: Request, res: Response): Promise<void> {
    await pageRead(req, res, 'kpis', (_u, db, m) => autopilotInsightsService.kpis(db, m));
  },

  // GET /api/v1/autopilot/outcomes?marketplace_id=
  async outcomes(req: Request, res: Response): Promise<void> {
    await pageRead(req, res, 'outcomes', (_u, db, m) => autopilotInsightsService.outcomes(db, m));
  },

  // GET /api/v1/autopilot/timeline?marketplace_id=
  async timeline(req: Request, res: Response): Promise<void> {
    await pageRead(req, res, 'timeline', (_u, db, m) => autopilotInsightsService.timeline(db, m));
  },

  // GET /api/v1/autopilot/budget?marketplace_id= — the monthly cap's progress bar
  async budget(req: Request, res: Response): Promise<void> {
    await pageRead(req, res, 'budget', (_u, db, m) => budgetPacerService.status(db, m));
  },

  // POST /api/v1/autopilot/budget/approve { marketplace_id } — "Ask me first": the seller's OK
  // for today's monthly-budget step (pace, minimum budgets or pause). Runs it once, now.
  async approveBudget(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req);
      // Same gates as the daily pacer job: the platform switch, then a paused subscription.
      if (!(await resolvePlatformEnabled(req.user!.id))) {
        res.status(409).json({ success: false, message: 'Autopilot is switched off for now, so nothing was changed.' });
        return;
      }
      if (await subscriptionPauseGate.shouldSkip(req.user!.id, 'autopilot')) {
        res.status(409).json({ success: false, message: 'Your subscription is paused, so Autopilot changes nothing until it resumes.' });
        return;
      }
      const { dbName } = await autopilotService.resolveDb(req.user!.id);
      const data = await budgetPacerService.approve(req.user!.id, dbName, marketplaceId);
      res.status(200).json({ success: true, message: 'Done.', data });
    } catch (err) {
      fail(res, err, 'approveBudget', req.correlationId);
    }
  },

  // GET /api/v1/autopilot/settings?marketplace_id=
  async getSettings(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req);
      const [data, platformEnabled, harvestRule, stockRule, v2Enabled] = await Promise.all([
        autopilotService.getSettings(req.user!.id, marketplaceId),
        resolvePlatformEnabled(req.user!.id),
        // Null until the first plan is staged. The Keyword Harvesting page uses this to
        // tell a seller whether automatic harvesting is actually running yet, rather than
        // leaving them to guess from an empty rule list.
        autopilotService.getHarvestRule(req.user!.id, marketplaceId).catch(() => null),
        // The stock rule "Change settings" shows and edits (Autopilot's own, else the seller's
        // rule for every product). Undefined = could not be read: the dialog then leaves it alone.
        autopilotService.resolveDb(req.user!.id)
          .then(({ dbName }) => onboardingAutomationService.stockRule(dbName, marketplaceId))
          .catch((err: unknown) => {
            logger.warn(`autopilot-controller: stock rule read failed userId=${req.user!.id}: ${err instanceof Error ? err.message : String(err)}`);
            return undefined;
          }),
        // Whether this account may use goals other than ACoS, rules and levers (Goal step).
        userRepository.autopilotV2Enabled(req.user!.id),
      ]);
      // `platform_enabled` rides along so the UI can say so plainly. Without it a seller
      // during beta would switch Autopilot on, see it reported as on, and watch nothing
      // ever happen — the switch would be lying.
      //
      // A never-configured marketplace is a normal state, not a 404 — the setup screen
      // needs a 200 with null settings so it can render its defaults.
      res.status(200).json({
        success: true,
        message: data ? 'Data Found.' : 'Autopilot is not configured.',
        // `min_bid` / `bid_decimals` ride along for the same reason: the setup form has to
        // refuse a floor below the marketplace's minimum BEFORE the seller saves, and only
        // the server knows the table. Sent on the unconfigured branch too — that is exactly
        // when the seller is typing the two figures for the first time.
        data: data
          ? { ...data, platform_enabled: platformEnabled, v2_enabled: v2Enabled, harvest_rule: harvestRule, stock_rule: stockRule, ...bidLimitFields(marketplaceId), ...planDayFields(req.user!.id, marketplaceId) }
          : { platform_enabled: platformEnabled, v2_enabled: v2Enabled, harvest_rule: harvestRule, stock_rule: stockRule, ...bidLimitFields(marketplaceId), ...planDayFields(req.user!.id, marketplaceId) },
      });
    } catch (err) {
      fail(res, err, 'getSettings', req.correlationId);
    }
  },

  // PUT /api/v1/autopilot/settings
  async saveSettings(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req);
      // Not settings columns: "Let the AI set them" for the bid limits, and the stock rule
      // (Change settings edits it with the rest, like the setup dialog does).
      const {
        ai_bid_limits: aiBidLimits, stock_rules_enabled: stockOn, stock_pause_below_days: pauseDays,
        stock_resume_at_days: resumeDays,
        stock_action, stock_scope, stock_campaigns, stock_asins, stock_bands,
        ...body
      } = req.body as Partial<AutopilotSettings> & StockRuleExtrasInput & {
        ai_bid_limits?: boolean; stock_rules_enabled?: boolean;
        stock_pause_below_days?: number | null; stock_resume_at_days?: number | null;
      };
      // Goals other than ACoS, rules and levers only where an admin opened Autopilot prompt v2;
      // elsewhere those fields are ignored and what is saved stays as it is.
      const v2 = await userRepository.autopilotV2Enabled(req.user!.id);
      const [data, platformEnabled] = await Promise.all([
        autopilotService.saveSettings(req.user!.id, marketplaceId, v2 ? body : withoutV2Input(body), { aiBidLimits: aiBidLimits === true }),
        resolvePlatformEnabled(req.user!.id),
      ]);
      logger.info(`autopilot: settings saved userId=${req.user!.id} mkt=${marketplaceId} mode=${data.mode}`);
      const warnings: string[] = [];
      let stockRule;
      if (stockOn !== undefined) {
        try {
          const { dbName } = await autopilotService.resolveDb(req.user!.id);
          const synced = await onboardingAutomationService.syncStockRule(dbName, marketplaceId, {
            enabled: stockOn, pauseBelowDays: Number(pauseDays ?? 0), resumeAtDays: resumeDays ?? null,
            editSellerRule: true,
            ...stockExtrasOf({ stock_action, stock_scope, stock_campaigns, stock_asins, stock_bands }),
          });
          if (synced.warning) warnings.push(synced.warning);
        } catch (err) {
          const message = clientErrorMessage(err, 'The stock rule could not be saved.');
          logger.warn(`autopilot-controller: stock rule save failed userId=${req.user!.id}: ${message}`);
          warnings.push(`Settings saved, but the stock rule was not: ${message}`);
        }
        stockRule = await autopilotService.resolveDb(req.user!.id)
          .then(({ dbName }) => onboardingAutomationService.stockRule(dbName, marketplaceId))
          .catch(() => undefined);
      }
      // Carries platform_enabled for the same reason getSettings does, and because the UI
      // replaces its state from this response: without it the "not available yet" notice
      // would disappear the moment the seller pressed Save, while still being true.
      res.status(200).json({
        success: true,
        message: 'Autopilot settings saved.',
        data: {
          ...data, platform_enabled: platformEnabled, v2_enabled: v2, ...bidLimitFields(marketplaceId), ...planDayFields(req.user!.id, marketplaceId),
          ...(stockRule !== undefined ? { stock_rule: stockRule } : {}), warnings,
        },
      });
    } catch (err) {
      fail(res, err, 'saveSettings', req.correlationId);
    }
  },

  // GET /api/v1/autopilot/plans?marketplace_id=&status=&page=&limit=
  async listPlans(req: Request, res: Response): Promise<void> {
    try {
      const page  = Math.max(1, Number(req.query['page'] ?? 1));
      const limit = Math.min(100, Math.max(1, Number(req.query['limit'] ?? 25)));
      const marketplaceId = String(req.query['marketplace_id'] ?? '').trim();
      const status = String(req.query['status'] ?? '').trim();

      const data = await autopilotService.listPlans(
        req.user!.id,
        {
          ...(marketplaceId ? { marketplace_id: marketplaceId } : {}),
          ...(status ? { status: status as PlanStatus } : {}),
        },
        limit,
        (page - 1) * limit,
      );
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      fail(res, err, 'listPlans', req.correlationId);
    }
  },

  // GET /api/v1/autopilot/plans/:id
  async getPlan(req: Request, res: Response): Promise<void> {
    try {
      const data = await autopilotService.getPlan(req.user!.id, Number(req.params['id']));
      if (!data) { res.status(404).json({ success: false, message: 'Plan not found' }); return; }
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      fail(res, err, 'getPlan', req.correlationId);
    }
  },

  // GET /api/v1/autopilot/plans/:id/dry-run?marketplace_id=
  async getPlanDryRun(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req);
      const data = await autopilotService.dryRun(req.user!.id, Number(req.params['id']), marketplaceId);
      if (!data) { res.status(404).json({ success: false, message: 'Plan not found' }); return; }
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      fail(res, err, 'getPlanDryRun', req.correlationId);
    }
  },

  // GET /api/v1/autopilot/automation?marketplace_id=
  async getAutomationSummary(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req);
      const data = await autopilotService.getAutomationSummary(req.user!.id, marketplaceId);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      fail(res, err, 'getAutomationSummary', req.correlationId);
    }
  },

  // POST /api/v1/autopilot/plans/generate
  async generateNow(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req);
      const settings = await autopilotService.getSettings(req.user!.id, marketplaceId);
      if (!settings) throw new Error('Autopilot is not configured for this marketplace.');

      // Run inline rather than enqueueing: the seller pressed a button and is waiting for
      // a plan id to navigate to. The weekly path goes through the queue as usual.
      const { dbName } = await autopilotService.resolveDb(req.user!.id);
      const data = await autopilotService.generatePlan(req.user!.id, dbName, marketplaceId, 'manual');
      res.status(201).json({ success: true, message: 'Plan generated.', data });
    } catch (err) {
      fail(res, err, 'generateNow', req.correlationId);
    }
  },

  // POST /api/v1/autopilot/plans/:id/activate
  async activatePlan(req: Request, res: Response): Promise<void> {
    try {
      const data = await autopilotService.activatePlan(req.user!.id, Number(req.params['id']));
      // Activation can partially or wholly fail (Amazon rejects, a master vanished). Saying
      // "Plan applied" regardless is the one thing a feature built on trust cannot do.
      if (data.activated === 0 && data.expected > 0) {
        res.status(502).json({
          success: false,
          message: 'No strategy could be activated. Your previous strategies were left running.',
          data,
        });
        return;
      }
      res.status(200).json({ success: true, message: 'Plan applied.', data });
    } catch (err) {
      fail(res, err, 'activatePlan', req.correlationId);
    }
  },

  // POST /api/v1/autopilot/plans/:id/new-campaigns/:index/create  (prompt v2 Phase 2: one click, one campaign)
  async createProposedCampaign(req: Request, res: Response): Promise<void> {
    try {
      const planId = Number(req.params['id']);
      const index = Number(req.params['index']);
      if (!Number.isInteger(planId) || !Number.isInteger(index) || index < 0) {
        res.status(400).json({ success: false, message: 'A plan id and a proposal number are required.' });
        return;
      }
      const data = await autopilotService.createProposedCampaign(req.user!.id, planId, index);
      res.status(201).json({ success: true, message: 'Campaign created.', data });
    } catch (err) {
      fail(res, err, 'createProposedCampaign', req.correlationId);
    }
  },

  // POST /api/v1/autopilot/plans/:id/discard
  async discardPlan(req: Request, res: Response): Promise<void> {
    try {
      const data = await autopilotService.discardPlan(req.user!.id, Number(req.params['id']));
      res.status(200).json({ success: true, message: 'Plan discarded.', data });
    } catch (err) {
      fail(res, err, 'discardPlan', req.correlationId);
    }
  },

  // POST /api/v1/autopilot/plans/:id/revert
  async revertPlan(req: Request, res: Response): Promise<void> {
    try {
      const data = await autopilotService.revertPlan(req.user!.id, Number(req.params['id']));
      // Deliberately precise wording: this stops further changes; it does not restore bids
      // already written to Amazon. The UI copy must not promise more than this does.
      res.status(200).json({
        success: true,
        message: 'Autopilot will make no further changes from this plan. Bids already sent to Amazon are unchanged.',
        data,
      });
    } catch (err) {
      fail(res, err, 'revertPlan', req.correlationId);
    }
  },

  // POST /api/v1/autopilot/pause  — reachable by a lapsed account, see app.ts mount order
  async pause(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req);
      const reason = String((req.body as Record<string, unknown>)?.['reason'] ?? 'Paused by user');
      const data = await autopilotService.pause(req.user!.id, marketplaceId, reason);
      res.status(200).json({ success: true, message: 'Autopilot paused.', data });
    } catch (err) {
      fail(res, err, 'pause', req.correlationId);
    }
  },

  // GET /api/v1/autopilot/dayparting/status?marketplace_id=
  async daypartingStatus(req: Request, res: Response): Promise<void> {
    try {
      const data = await daypartingAutopilotService.status(req.user!.id, requireMarketplace(req));
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      fail(res, err, 'daypartingStatus', req.correlationId);
    }
  },

  // GET /api/v1/autopilot/dayparting/monitor?marketplace_id=
  // Pilot accounts only (AMS_ALLOWED_USER_IDS) — the same set that sees the day-parting UI.
  async daypartingMonitor(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req);
      if (!isAmsAllowedForUser(req.user!.id)) {
        res.status(404).json({ success: false, message: 'Day-parting monitoring is not enabled for this account.' });
        return;
      }
      const data = await daypartingMonitorService.monitor(req.user!.id, marketplaceId);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      fail(res, err, 'daypartingMonitor', req.correlationId);
    }
  },

  // GET /api/v1/autopilot/dayparting/plans?marketplace_id=&page=&limit=
  async listDaypartingPlans(req: Request, res: Response): Promise<void> {
    try {
      const page  = Math.max(1, Number(req.query['page'] ?? 1));
      const limit = Math.min(100, Math.max(1, Number(req.query['limit'] ?? 25)));
      const marketplaceId = String(req.query['marketplace_id'] ?? '').trim() || null;
      const data = await daypartingAutopilotService.listPlans(req.user!.id, marketplaceId, limit, (page - 1) * limit);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      fail(res, err, 'listDaypartingPlans', req.correlationId);
    }
  },

  // GET /api/v1/autopilot/dayparting/plans/:id
  async getDaypartingPlan(req: Request, res: Response): Promise<void> {
    try {
      const data = await daypartingAutopilotService.getPlan(req.user!.id, Number(req.params['id']));
      if (!data) { res.status(404).json({ success: false, message: 'Plan not found' }); return; }
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      fail(res, err, 'getDaypartingPlan', req.correlationId);
    }
  },

  // POST /api/v1/autopilot/dayparting/plans/generate
  async generateDaypartingPlan(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req);
      const { dbName } = await autopilotService.resolveDb(req.user!.id);
      const data = await daypartingAutopilotService.generatePlan(req.user!.id, dbName, marketplaceId, 'manual');
      res.status(201).json({ success: true, message: 'Day-parting plan generated.', data });
    } catch (err) {
      fail(res, err, 'generateDaypartingPlan', req.correlationId);
    }
  },

  // POST /api/v1/autopilot/dayparting/plans/:id/activate
  async activateDaypartingPlan(req: Request, res: Response): Promise<void> {
    try {
      const data = await daypartingAutopilotService.activatePlan(req.user!.id, Number(req.params['id']));
      if (data.schedules === 0) {
        res.status(502).json({ success: false, message: 'No day-parting schedule could be created.', data });
        return;
      }
      res.status(200).json({ success: true, message: 'Day-parting plan applied.', data });
    } catch (err) {
      fail(res, err, 'activateDaypartingPlan', req.correlationId);
    }
  },

  // POST /api/v1/autopilot/dayparting/plans/:id/discard
  async discardDaypartingPlan(req: Request, res: Response): Promise<void> {
    try {
      const data = await daypartingAutopilotService.discardPlan(req.user!.id, Number(req.params['id']));
      res.status(200).json({ success: true, message: 'Day-parting plan discarded.', data });
    } catch (err) {
      fail(res, err, 'discardDaypartingPlan', req.correlationId);
    }
  },

  // POST /api/v1/autopilot/dayparting/plans/:id/revert
  async revertDaypartingPlan(req: Request, res: Response): Promise<void> {
    try {
      const data = await daypartingAutopilotService.revertPlan(req.user!.id, Number(req.params['id']));
      // Unlike a strategy revert, this one DOES restore bids: day-parting pins every keyword's
      // original bid, and the restore sweep puts it back.
      res.status(200).json({ success: true, message: 'Day-parting plan reverted. Bids are being restored to their original values.', data });
    } catch (err) {
      fail(res, err, 'revertDaypartingPlan', req.correlationId);
    }
  },

  // POST /api/v1/autopilot/resume
  async resume(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req);
      await autopilotService.resume(req.user!.id, marketplaceId);
      res.status(200).json({ success: true, message: 'Autopilot resumed.', data: { marketplace_id: marketplaceId } });
    } catch (err) {
      fail(res, err, 'resume', req.correlationId);
    }
  },
};
