import type { PlanName, PlanModule, PlanFeature, PlanLimits } from '../types/advertising.types.js';

/**
 * The four self-serve packages differ by how many Amazon marketplaces they
 * include — every tier ships the full platform (see PLAN_MODULES / PLAN_FEATURES
 * below, which are deliberately identical across tiers).
 *
 * -1 means unlimited.
 */
export const PLAN_LIMITS: Record<PlanName, PlanLimits> = {
  starter: {
    max_marketplaces: 1,
    max_users: 3,
    max_projects: 10,
    api_calls_per_day: 1000,
    data_retention_days: 90,
    campaigns_per_account: -1,
    ad_groups_per_campaign: -1,
    keywords_per_ad_group: -1,
    automation_runs_per_day: 100,
    worker_executions_per_day: 500,
  },
  growth: {
    max_marketplaces: 2,
    max_users: 5,
    max_projects: 25,
    api_calls_per_day: 2000,
    data_retention_days: 180,
    campaigns_per_account: -1,
    ad_groups_per_campaign: -1,
    keywords_per_ad_group: -1,
    automation_runs_per_day: 200,
    worker_executions_per_day: 1000,
  },
  scale: {
    max_marketplaces: 3,
    max_users: 10,
    max_projects: 50,
    api_calls_per_day: 5000,
    data_retention_days: 365,
    campaigns_per_account: -1,
    ad_groups_per_campaign: -1,
    keywords_per_ad_group: -1,
    automation_runs_per_day: 500,
    worker_executions_per_day: 2500,
  },
  unlimited: {
    max_marketplaces: -1,
    max_users: -1,
    max_projects: -1,
    api_calls_per_day: 10000,
    data_retention_days: 365,
    campaigns_per_account: -1,
    ad_groups_per_campaign: -1,
    keywords_per_ad_group: -1,
    automation_runs_per_day: -1,
    worker_executions_per_day: -1,
  },
};

// Every self-serve tier gets the full platform — the tiers are priced on
// marketplace count, not on which modules are unlocked.
const ALL_MODULES: PlanModule[] = [
  'ADVERTISING',
  'PRODUCT_ANALYTICS',
  'TARGETING',
  'REPORTING',
  'DAY_PARTING',
  'RULE_MANAGEMENT',
];

const ALL_FEATURES: PlanFeature[] = [
  'BASIC_ANALYTICS',
  'ADVANCED_ANALYTICS',
  'CUSTOM_ANALYTICS',
  'API_ACCESS',
  'PRIORITY_SUPPORT',
];

const PLAN_MODULES: Record<PlanName, PlanModule[]> = {
  starter: ALL_MODULES,
  growth: ALL_MODULES,
  scale: ALL_MODULES,
  unlimited: ALL_MODULES,
};

const PLAN_FEATURES: Record<PlanName, PlanFeature[]> = {
  starter: ALL_FEATURES,
  growth: ALL_FEATURES,
  scale: ALL_FEATURES,
  unlimited: [...ALL_FEATURES, 'DEDICATED_SUPPORT'],
};

/** Human-facing tier label, e.g. 'growth' → 'Growth'. */
export const PLAN_DISPLAY_NAME: Record<PlanName, string> = {
  starter: 'Starter',
  growth: 'Growth',
  scale: 'Scale',
  unlimited: 'Unlimited',
};

const PLAN_NAMES: PlanName[] = ['starter', 'growth', 'scale', 'unlimited'];

/**
 * Match a display name against the four tiers, or null if none match.
 *
 * Prefer `resolvePlanKeyByPriceId` from lib/stripe-plans.ts — the price ID is
 * authoritative, whereas this depends on the Stripe product being named after
 * its tier. Returning null rather than a default lets callers choose their own
 * failure direction: `planKeyFor` in subscription.service.ts deliberately falls
 * back to the *top* tier, so a grandfathered customer on a retired package is
 * never silently capped.
 */
export function matchPlanName(raw: string | null | undefined): PlanName | null {
  const lower = (raw ?? '').trim().toLowerCase();
  if (!lower) return null;
  return PLAN_NAMES.find((name) => lower === name || lower.includes(name)) ?? null;
}

/** As `matchPlanName`, but defaults to the entry tier. For display use only. */
export function normalizePlanName(raw: string | null | undefined): PlanName {
  return matchPlanName(raw) ?? 'starter';
}

export function getPlanModules(plan: PlanName): PlanModule[] {
  return PLAN_MODULES[plan] ?? PLAN_MODULES.starter;
}

export function getPlanFeatures(plan: PlanName): PlanFeature[] {
  return PLAN_FEATURES[plan] ?? PLAN_FEATURES.starter;
}

export function getPlanLimits(plan: PlanName): PlanLimits {
  return PLAN_LIMITS[plan] ?? PLAN_LIMITS.starter;
}

export function canAccessModule(plan: PlanName, module: PlanModule): boolean {
  return getPlanModules(plan).includes(module);
}

export function canAccessFeature(plan: PlanName, feature: PlanFeature): boolean {
  return getPlanFeatures(plan).includes(feature);
}

export function isAutomationEnabled(plan: PlanName): boolean {
  return getPlanLimits(plan).automation_runs_per_day !== 0;
}

export function isRuleManagementEnabled(plan: PlanName): boolean {
  return canAccessModule(plan, 'RULE_MANAGEMENT');
}
