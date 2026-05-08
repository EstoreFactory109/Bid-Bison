import type { PlanName, PlanModule, PlanFeature, PlanLimits } from '../types/advertising.types.js';

// -1 means unlimited
export const PLAN_LIMITS: Record<PlanName, PlanLimits> = {
  basic: {
    max_users: 3,
    max_projects: 10,
    api_calls_per_day: 100,
    data_retention_days: 30,
    campaigns_per_account: 5,
    ad_groups_per_campaign: 10,
    keywords_per_ad_group: 100,
    automation_runs_per_day: 0,
    worker_executions_per_day: 0,
  },
  pro: {
    max_users: 10,
    max_projects: 50,
    api_calls_per_day: 1000,
    data_retention_days: 90,
    campaigns_per_account: 20,
    ad_groups_per_campaign: 50,
    keywords_per_ad_group: 500,
    automation_runs_per_day: 100,
    worker_executions_per_day: 500,
  },
  enterprise: {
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

const PLAN_MODULES: Record<PlanName, PlanModule[]> = {
  basic: ['ADVERTISING', 'REPORTING'],
  pro: ['ADVERTISING', 'PRODUCT_ANALYTICS', 'TARGETING', 'REPORTING', 'DAY_PARTING'],
  enterprise: [
    'ADVERTISING',
    'PRODUCT_ANALYTICS',
    'TARGETING',
    'REPORTING',
    'DAY_PARTING',
    'RULE_MANAGEMENT',
  ],
};

const PLAN_FEATURES: Record<PlanName, PlanFeature[]> = {
  basic: ['BASIC_ANALYTICS'],
  pro: ['BASIC_ANALYTICS', 'ADVANCED_ANALYTICS', 'API_ACCESS', 'PRIORITY_SUPPORT'],
  enterprise: [
    'BASIC_ANALYTICS',
    'ADVANCED_ANALYTICS',
    'CUSTOM_ANALYTICS',
    'API_ACCESS',
    'WHITE_LABEL',
    'SLA_GUARANTEE',
    'PRIORITY_SUPPORT',
    'DEDICATED_SUPPORT',
    'CUSTOM_INTEGRATIONS',
  ],
};

export function normalizePlanName(raw: string | null | undefined): PlanName {
  const lower = (raw ?? '').toLowerCase();
  if (lower === 'pro') return 'pro';
  if (lower === 'enterprise') return 'enterprise';
  return 'basic';
}

export function getPlanModules(plan: PlanName): PlanModule[] {
  return PLAN_MODULES[plan] ?? PLAN_MODULES.basic;
}

export function getPlanFeatures(plan: PlanName): PlanFeature[] {
  return PLAN_FEATURES[plan] ?? PLAN_FEATURES.basic;
}

export function getPlanLimits(plan: PlanName): PlanLimits {
  return PLAN_LIMITS[plan] ?? PLAN_LIMITS.basic;
}

export function canAccessModule(plan: PlanName, module: PlanModule): boolean {
  return getPlanModules(plan).includes(module);
}

export function canAccessFeature(plan: PlanName, feature: PlanFeature): boolean {
  return getPlanFeatures(plan).includes(feature);
}

export function isAutomationEnabled(plan: PlanName): boolean {
  return plan === 'pro' || plan === 'enterprise';
}

export function isRuleManagementEnabled(plan: PlanName): boolean {
  return plan === 'enterprise';
}
