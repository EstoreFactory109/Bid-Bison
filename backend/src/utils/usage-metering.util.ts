import type { UsageFeature, UsageSummaryResult } from '../types/advertising.types.js';
import type { RowDataPacket } from 'mysql2/promise';
import { buildQuotaItem } from './quota.util.js';

export interface RawUsageRow extends RowDataPacket {
  feature: string;
  usage_count: number;
  limit: number;
  period_start: number;
  period_end: number;
}

export function buildUsageSummary(
  rows: RawUsageRow[],
  defaultPeriodStart: number,
  defaultPeriodEnd: number,
): UsageSummaryResult {
  const periodStart = rows[0]?.period_start ?? defaultPeriodStart;
  const periodEnd = rows[0]?.period_end ?? defaultPeriodEnd;

  const items = rows.map((r) =>
    buildQuotaItem(r.feature, Number(r.usage_count), Number(r.limit)),
  ) as UsageSummaryResult['items'];

  return { period_start: periodStart, period_end: periodEnd, items };
}

export function nowUnix(): number {
  return Math.floor(Date.now() / 1000);
}

export function periodWindow(billingStart: number, billingEnd: number): { start: number; end: number } {
  const now = nowUnix();
  // If we're past the billing end, shift one period forward
  if (now > billingEnd) {
    const length = billingEnd - billingStart;
    return { start: billingEnd, end: billingEnd + length };
  }
  return { start: billingStart, end: billingEnd };
}

export function dailyWindow(): { start: number; end: number } {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfDay = new Date(startOfDay.getTime() + 86400_000);
  return {
    start: Math.floor(startOfDay.getTime() / 1000),
    end: Math.floor(endOfDay.getTime() / 1000),
  };
}

export function incrementUsageRow(row: RawUsageRow, amount = 1): number {
  return Number(row.usage_count) + amount;
}
