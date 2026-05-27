export type QuotaStatus = 'ok' | 'warning' | 'exceeded' | 'unlimited';

export interface QuotaCheck {
  allowed: boolean;
  status: QuotaStatus;
  usage: number;
  limit: number;
  remaining: number;
  percentage: number;
}

export function isUnlimited(limit: number): boolean {
  return limit === -1;
}

export function checkQuota(usage: number, limit: number): QuotaCheck {
  if (isUnlimited(limit)) {
    return { allowed: true, status: 'unlimited', usage, limit, remaining: -1, percentage: 0 };
  }
  const remaining = Math.max(0, limit - usage);
  const percentage = limit > 0 ? Math.round((usage / limit) * 100) : 0;
  const exceeded = usage >= limit;
  const warning = !exceeded && percentage >= 80;
  return {
    allowed: !exceeded,
    status: exceeded ? 'exceeded' : warning ? 'warning' : 'ok',
    usage,
    limit,
    remaining,
    percentage,
  };
}

export function validateQuota(usage: number, limit: number): boolean {
  return isUnlimited(limit) || usage < limit;
}

export function getRemainingQuota(usage: number, limit: number): number {
  if (isUnlimited(limit)) return -1;
  return Math.max(0, limit - usage);
}

export function buildQuotaItem(
  feature: string,
  usage: number,
  limit: number,
): {
  feature: string;
  usage: number;
  limit: number;
  remaining: number;
  percentage: number;
  is_unlimited: boolean;
} {
  const unlimited = isUnlimited(limit);
  const remaining = unlimited ? -1 : Math.max(0, limit - usage);
  const percentage = unlimited || limit === 0 ? 0 : Math.round((usage / limit) * 100);
  return { feature, usage, limit, remaining, percentage, is_unlimited: unlimited };
}
