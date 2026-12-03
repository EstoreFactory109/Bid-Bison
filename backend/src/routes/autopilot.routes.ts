/**
 * autopilot.routes.ts — the guarded half of the Autopilot API.
 *
 * Mounted under /api/v1 WITH dataGuard. The pause/resume endpoints deliberately live in
 * autopilot-pause.routes.ts instead, mounted above the first dataGuard mount, because a
 * seller whose subscription lapsed must still be able to stop the automation — see the
 * mount-order comment in app/app.ts.
 *
 * Dry-run results need no endpoint here: a staged plan's masters are read through the
 * existing `rule-management/get-applied-rule-logs?master_rule_id=…` with status='dry_run',
 * exactly as the AI Strategies preview modal already does.
 */

import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { MarketplaceParamSchema, validate } from '../middleware/validate.middleware.js';
import { autopilotController } from '../controllers/autopilot.controller.js';

/**
 * Bounds here are sanity limits, not business rules — the authoritative check is
 * validateSettings() in autopilot-guard.util.ts, which the service calls before writing.
 * Duplicating the real thresholds would give two places to change them.
 *
 * NOTE: target_acos and break_even_acos are PERCENT (30 = 30%).
 */
const SettingsSchema = z.object({
  marketplace_id:      z.string().min(1, 'marketplace_id is required'),
  mode:                z.enum(['off', 'suggest', 'auto']).optional(),
  target_acos:         z.number().positive().max(1000).nullable().optional(),
  break_even_acos:     z.number().positive().max(1000).nullable().optional(),
  // Nullable, like target_acos above: the setup form leaves both blank until the seller
  // fills them in and sends exactly that. Without `.nullable()` a first save — the one
  // where the fields are still empty — is rejected at the schema with a type error, before
  // validateSettings ever gets to explain what is missing.
  bid_floor:           z.number().positive().nullable().optional(),
  bid_ceiling:         z.number().positive().nullable().optional(),
  aggressiveness:      z.enum(['conservative', 'balanced', 'aggressive']).optional(),
  max_actions_per_run: z.number().int().min(1).max(10000).optional(),
  excluded_campaigns:  z.array(z.string()).optional(),
  // "Only these products". Empty array = every product again.
  included_asins:      z.array(z.string().max(20)).max(500).optional(),
  // Money per calendar month, or null to remove the cap.
  monthly_budget_cap:  z.number().positive().max(100_000_000).nullable().optional(),
  // At the cap: pause the managed campaigns (true) or drop them to the minimum budget (false).
  pause_at_cap:        z.boolean().optional(),
  harvesting_enabled:  z.boolean().optional(),
  // The thresholds, not just the on/off. Until these were accepted here, onboarding was the
  // only way to set them and the settings screen silently dropped any change to them.
  harvest_min_clicks:          z.number().int().min(1).max(500).nullable().optional(),
  harvest_max_acos_multiple:   z.number().min(0.1).max(5).nullable().optional(),
  negation_min_clicks_no_sale: z.number().int().min(1).max(500).nullable().optional(),
  negation_match_type:         z.enum(['NEGATIVE_EXACT', 'NEGATIVE_PHRASE']).nullable().optional(),
  negation_enabled:    z.boolean().optional(),
  dayparting_enabled:  z.boolean().optional(),
  dayparting_min_mult: z.number().min(0.1).max(1).optional(),
  dayparting_max_mult: z.number().min(1).max(3).optional(),
  // "Let the AI set them": the floor and ceiling are worked out again from the account.
  ai_bid_limits:       z.boolean().optional(),
  // Autopilot's stock rule, edited with the rest in Change settings. Left out = untouched.
  stock_rules_enabled:    z.boolean().optional(),
  stock_pause_below_days: z.number().min(1).max(365).nullable().optional(),
  stock_resume_at_days:   z.number().min(1).max(365).nullable().optional(),
  stock_action:           z.enum(['pause', 'cap']).optional(),
  stock_scope:            z.enum(['all', 'some']).optional(),
  stock_campaigns:        z.array(z.object({ id: z.union([z.string(), z.number()]).transform(String), name: z.string().optional() })).max(500).optional(),
  stock_asins:            z.array(z.string()).max(500).optional(),
  stock_bands:            z.array(z.record(z.string(), z.unknown())).max(10).optional(),
  // Prompt v2: the seller's goal, rules and Phase 2 levers. The shapes are only kept loose
  // here on purpose: `validate` REPLACES the body with the parsed one, so a field this schema
  // does not name is silently dropped (the Goal step saved nothing); the real checks and
  // limits are normalizeGoalInput / goalProblems (utils/autopilot-goal.util.ts).
  goal_type:                 z.string().max(20).optional(),
  goal_value:                z.number().nullable().optional(),
  growth_max_acos:           z.number().nullable().optional(),
  client_notes:              z.string().max(5000).nullable().optional(),
  upcoming_events:           z.array(z.object({ name: z.string(), start: z.string(), end: z.string() })).max(50).optional(),
  do_not_advertise:          z.array(z.string().max(20)).max(1000).optional(),
  protected_campaigns:       z.array(z.union([z.string(), z.number()])).max(5000).optional(),
  product_overrides:         z.array(z.object({
    asin: z.string().max(20),
    target_acos: z.number().nullable().optional(),
    bid_ceiling: z.number().nullable().optional(),
    priority: z.string().max(10).nullable().optional(),
    clear_stock: z.boolean().optional(),
  })).max(500).optional(),
  lock_days:                 z.number().optional(),
  growth_step_pct:           z.number().optional(),
  allow_budget_changes:      z.boolean().optional(),
  allow_placement_changes:   z.boolean().optional(),
  allow_new_campaigns:       z.boolean().optional(),
  max_budget_step_pct:       z.number().optional(),
  max_placement_step_pct:    z.number().optional(),
  new_campaign_daily_budget: z.number().nullable().optional(),
});

const MarketplaceBodySchema = MarketplaceParamSchema;

const router = Router();

router.get('/autopilot/settings', authMiddleware, (req, res) =>
  autopilotController.getSettings(req, res),
);
router.put('/autopilot/settings', authMiddleware, validate({ body: SettingsSchema }), (req, res) =>
  autopilotController.saveSettings(req, res),
);

// The page's read-only answers: is it on, how are my ads doing, what did it do for me, and
// what happened when.
router.get('/autopilot/status', authMiddleware, (req, res) => autopilotController.status(req, res));
router.get('/autopilot/kpis', authMiddleware, (req, res) => autopilotController.kpis(req, res));
router.get('/autopilot/outcomes', authMiddleware, (req, res) => autopilotController.outcomes(req, res));
router.get('/autopilot/timeline', authMiddleware, (req, res) => autopilotController.timeline(req, res));
router.get('/autopilot/budget', authMiddleware, (req, res) => autopilotController.budget(req, res));
router.post('/autopilot/budget/approve', authMiddleware, validate({ body: MarketplaceBodySchema }), (req, res) =>
  autopilotController.approveBudget(req, res),
);

// Before '/autopilot/plans/:id' so "automation" is never read as a plan id.
router.get(
  '/autopilot/automation',
  authMiddleware,
  (req, res) => autopilotController.getAutomationSummary(req, res),
);

router.get('/autopilot/plans', authMiddleware, (req, res) =>
  autopilotController.listPlans(req, res),
);
router.post('/autopilot/plans/generate', authMiddleware, validate({ body: MarketplaceBodySchema }), (req, res) =>
  autopilotController.generateNow(req, res),
);

// Registered AFTER /plans/generate so Express does not read "generate" as an :id.
router.get('/autopilot/plans/:id', authMiddleware, (req, res) =>
  autopilotController.getPlan(req, res),
);
router.get('/autopilot/plans/:id/dry-run', authMiddleware, (req, res) =>
  autopilotController.getPlanDryRun(req, res),
);
router.post('/autopilot/plans/:id/activate', authMiddleware, (req, res) =>
  autopilotController.activatePlan(req, res),
);
router.post('/autopilot/plans/:id/new-campaigns/:index/create', authMiddleware, (req, res) =>
  autopilotController.createProposedCampaign(req, res),
);
router.post('/autopilot/plans/:id/discard', authMiddleware, (req, res) =>
  autopilotController.discardPlan(req, res),
);
router.post('/autopilot/plans/:id/revert', authMiddleware, (req, res) =>
  autopilotController.revertPlan(req, res),
);

// ── Day-parting autopilot (hourly data from Amazon Marketing Stream) ─────────────
router.get('/autopilot/dayparting/status', authMiddleware, (req, res) =>
  autopilotController.daypartingStatus(req, res),
);
router.get('/autopilot/dayparting/monitor', authMiddleware, (req, res) =>
  autopilotController.daypartingMonitor(req, res),
);
router.get('/autopilot/dayparting/plans', authMiddleware, (req, res) =>
  autopilotController.listDaypartingPlans(req, res),
);
router.post('/autopilot/dayparting/plans/generate', authMiddleware, validate({ body: MarketplaceBodySchema }), (req, res) =>
  autopilotController.generateDaypartingPlan(req, res),
);
// Registered AFTER /generate so Express does not read "generate" as an :id.
router.get('/autopilot/dayparting/plans/:id', authMiddleware, (req, res) =>
  autopilotController.getDaypartingPlan(req, res),
);
router.post('/autopilot/dayparting/plans/:id/activate', authMiddleware, (req, res) =>
  autopilotController.activateDaypartingPlan(req, res),
);
router.post('/autopilot/dayparting/plans/:id/discard', authMiddleware, (req, res) =>
  autopilotController.discardDaypartingPlan(req, res),
);
router.post('/autopilot/dayparting/plans/:id/revert', authMiddleware, (req, res) =>
  autopilotController.revertDaypartingPlan(req, res),
);

export default router;
