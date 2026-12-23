/**
 * Amazon's portfolio budget ("cap") shape, checked against the Ads API v3 with invalid payloads
 * (Dec 2026): policy must be MONTHLY_RECURRING, DATE_RANGE, OTHER or NO_CAP, and dates are
 * YYYY-MM-DD. The old code sent policy "dateRange" and YYYYMMDD dates, which Amazon refuses.
 */

export type PortfolioPolicy = 'MONTHLY_RECURRING' | 'DATE_RANGE' | 'NO_CAP' | 'OTHER';

const POLICY_ALIASES: Record<string, PortfolioPolicy> = {
  MONTHLYRECURRING: 'MONTHLY_RECURRING',
  MONTHLY: 'MONTHLY_RECURRING',
  DATERANGE: 'DATE_RANGE',
  NOCAP: 'NO_CAP',
  NONE: 'NO_CAP',
  OTHER: 'OTHER',
};

/** Accepts the stored / legacy spellings ("dateRange", "monthly", "date_range"). Unknown = undefined. */
export function normalizePortfolioPolicy(v: unknown): PortfolioPolicy | undefined {
  if (v == null || v === '') return undefined;
  const key = String(v).replace(/[\s_-]/g, '').toUpperCase();
  return POLICY_ALIASES[key];
}

/** A date as YYYY-MM-DD from Date, YYYY-MM-DD, YYYYMMDD or an ISO string. Undefined when unreadable. */
export function portfolioYmd(v: unknown): string | undefined {
  if (v == null || v === '') return undefined;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : v.toISOString().slice(0, 10);
  const s = String(v).trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return undefined;
}

export interface PortfolioBudgetInput {
  amount?: number | string | null;
  currencyCode?: string | null;
  policy?: unknown;
  startDate?: unknown;
  endDate?: unknown;
}

/**
 * The `budget` object for a portfolio create / update, or a plain-words problem.
 * No policy given: a start date means DATE_RANGE, otherwise MONTHLY_RECURRING.
 * NO_CAP removes the cap and carries nothing else.
 */
export function portfolioBudgetBody(
  input: PortfolioBudgetInput,
): { ok: true; budget: Record<string, unknown> } | { ok: false; reason: string } {
  const given = input.policy == null || input.policy === '' ? undefined : normalizePortfolioPolicy(input.policy);
  if (input.policy != null && input.policy !== '' && !given) {
    return { ok: false, reason: `Unknown budget policy "${String(input.policy)}". Use MONTHLY_RECURRING, DATE_RANGE or NO_CAP.` };
  }
  const start = portfolioYmd(input.startDate);
  const end = portfolioYmd(input.endDate);
  const policy: PortfolioPolicy = given ?? (start ? 'DATE_RANGE' : 'MONTHLY_RECURRING');

  // Amazon keeps whatever an update leaves out (verified live, Dec 2026): NO_CAP while an amount or
  // dates are still stored is refused ("policy is null but start/end date/amount are defined"), and a
  // monthly cap that follows a date range keeps its old dates. So what must go is sent as null.
  if (policy === 'NO_CAP') {
    return { ok: true, budget: { policy, amount: null, currencyCode: null, startDate: null, endDate: null } };
  }

  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, reason: 'A portfolio budget needs an amount above 0.' };
  }
  const budget: Record<string, unknown> = {
    policy,
    amount,
    currencyCode: input.currencyCode || 'USD',
  };
  if (policy === 'DATE_RANGE') {
    if (!start) return { ok: false, reason: 'A date range budget needs a start date.' };
    if (end && end < start) return { ok: false, reason: 'The budget end date is before its start date.' };
    budget['startDate'] = start;
    budget['endDate'] = end ?? null;
  } else {
    budget['startDate'] = null;
    budget['endDate'] = null;
  }
  return { ok: true, budget };
}
