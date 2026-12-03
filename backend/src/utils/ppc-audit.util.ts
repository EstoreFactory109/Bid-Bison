/**
 * The findings of the PPC audit (Aakaar list #91): plain rules over the figures the audit already
 * gathered, each saying what was found, why it matters and what to do. Pure, for the tests.
 * Nothing here is an AI answer: every line is a threshold on a stored figure.
 */

export type FindingSeverity = 'high' | 'medium' | 'info';

export interface AuditFinding {
  severity: FindingSeverity;
  /** The audit section the figures come from. */
  section: 'performance' | 'waste' | 'budgets' | 'branded' | 'match_types' | 'organic';
  title: string;
  detail: string;
  action: string;
}

export interface AuditKpi { spend: number; sales: number; orders: number }

export interface AuditInput {
  /** Formats an amount in the marketplace currency ("$1,234.50"). */
  money: (n: number) => string;
  now: AuditKpi;
  prior: AuditKpi;
  /** Total store sales for the period (orders report), when readable. */
  storeSales: number | null;
  /** Spend on search terms past the waste threshold with no order, and all search-term spend. */
  waste: { spend: number; terms: number; minClicks: number; totalSearchSpend: number } | null;
  branded: { brandedSpend: number; nonBrandedSpend: number; brandedAcos: number | null; nonBrandedAcos: number | null } | null;
  /** Sponsored Products by match group, as in matchTypeCompare. */
  matchTypes: Array<{ group: string; label: string; spend: number; acos: number | null; spend_share: number | null }>;
  budgets: { out: number; will_run_out: number; near: number; campaigns: number } | null;
  organic: { paid_share: number | null; organic_sales: number } | null;
}

export const acosPct = (k: AuditKpi): number | null => (k.sales > 0 ? Math.round((k.spend / k.sales) * 10000) / 100 : null);

/** Waste share of search-term spend at which it is a problem (high) or worth a look (medium), %. */
export const WASTE_HIGH_PCT = 15;
export const WASTE_MEDIUM_PCT = 5;
/** ACoS got this much worse (relative, %) against the earlier period. */
export const ACOS_WORSE_PCT = 15;
/** Broad (or auto) match ACoS at this multiple of exact match, with a real share of spend. */
export const BROAD_VS_EXACT = 1.5;
export const BROAD_MIN_SHARE_PCT = 20;
/** Ad spend as a share of store sales (TACoS) at which it is called heavy, %. */
export const TACOS_HEAVY_PCT = 25;
/** Branded terms taking this share of search-term spend, %. */
export const BRANDED_HEAVY_PCT = 40;

const pct = (n: number): string => `${Math.round(n * 10) / 10}%`;
const rank: Record<FindingSeverity, number> = { high: 0, medium: 1, info: 2 };

/** Findings, most serious first. A clean account gets one "nothing urgent" line. */
export function auditFindings(a: AuditInput): AuditFinding[] {
  const out: AuditFinding[] = [];

  // Performance against the earlier period of the same length.
  const acosNow = acosPct(a.now);
  const acosPrior = acosPct(a.prior);
  if (acosNow != null && acosPrior != null && acosPrior > 0) {
    const change = ((acosNow - acosPrior) / acosPrior) * 100;
    if (change >= ACOS_WORSE_PCT) {
      out.push({
        severity: a.now.spend > a.prior.spend ? 'high' : 'medium', section: 'performance',
        title: `ACoS rose from ${pct(acosPrior)} to ${pct(acosNow)}`,
        detail: `Ad spend went from ${a.money(a.prior.spend)} to ${a.money(a.now.spend)} and ad sales from ${a.money(a.prior.sales)} to ${a.money(a.now.sales)} against the period before.`,
        action: 'Check the campaigns with the highest ACoS and the search terms below first; newest days can still be settling, so confirm on a week that has closed.',
      });
    }
  }
  if (a.storeSales && a.storeSales > 0 && a.now.spend > 0) {
    const tacos = (a.now.spend / a.storeSales) * 100;
    if (tacos >= TACOS_HEAVY_PCT) {
      out.push({
        severity: 'medium', section: 'performance', title: `Ads cost ${pct(tacos)} of all store sales (TACoS)`,
        detail: `${a.money(a.now.spend)} of ads against ${a.money(a.storeSales)} of store sales.`,
        action: 'Compare with your margin: a high TACoS is only fine while launching or when the products have the margin for it.',
      });
    }
  }

  // Wasted spend on search terms.
  if (a.waste && a.waste.totalSearchSpend > 0 && a.waste.spend > 0) {
    const share = (a.waste.spend / a.waste.totalSearchSpend) * 100;
    if (share >= WASTE_MEDIUM_PCT) {
      out.push({
        severity: share >= WASTE_HIGH_PCT ? 'high' : 'medium', section: 'waste',
        title: `${pct(share)} of search-term spend produced no order`,
        detail: `${a.money(a.waste.spend)} went to ${a.waste.terms} search terms with ${a.waste.minClicks}+ clicks and no order (the click count is set from this account's conversion rate).`,
        action: 'Block the terms listed in the audit as negative exact, or let Autopilot do it.',
      });
    }
  }

  // Budgets today.
  if (a.budgets && a.budgets.campaigns > 0) {
    const limited = a.budgets.out + a.budgets.will_run_out;
    if (limited > 0) {
      out.push({
        severity: 'medium', section: 'budgets',
        title: `${limited} campaign${limited === 1 ? ' is' : 's are'} out of budget or will run out today`,
        detail: `${a.budgets.out} already out, ${a.budgets.will_run_out} on pace to run out before the day ends, ${a.budgets.near} near the limit, of ${a.budgets.campaigns} enabled campaigns.`,
        action: 'If these campaigns are profitable, raise their daily budget; if not, they are right to stop early.',
      });
    }
  }

  // Branded share.
  if (a.branded) {
    const all = a.branded.brandedSpend + a.branded.nonBrandedSpend;
    const share = all > 0 ? (a.branded.brandedSpend / all) * 100 : 0;
    if (share >= BRANDED_HEAVY_PCT) {
      out.push({
        severity: 'info', section: 'branded', title: `${pct(share)} of search-term spend is on your own brand`,
        detail: `Branded ACoS ${a.branded.brandedAcos == null ? 'unknown' : pct(a.branded.brandedAcos)}, non-branded ACoS ${a.branded.nonBrandedAcos == null ? 'unknown' : pct(a.branded.nonBrandedAcos)}.`,
        action: 'Branded clicks are cheap but they are customers who already know you; make sure growth spend is not hidden behind them.',
      });
    }
  }

  // Match types: broad or auto much worse than exact.
  const exact = a.matchTypes.find((m) => m.group === 'exact');
  if (exact?.acos != null && exact.acos > 0) {
    const worse = a.matchTypes.filter((m) => (m.group === 'broad' || m.group.startsWith('auto')) && m.acos != null
      && m.acos >= exact.acos! * BROAD_VS_EXACT && (m.spend_share ?? 0) >= BROAD_MIN_SHARE_PCT);
    for (const m of worse) {
      out.push({
        severity: 'medium', section: 'match_types',
        title: `${m.label} costs ${pct(m.acos!)} ACoS against ${pct(exact.acos)} on exact`,
        detail: `${m.label} takes ${pct(m.spend_share ?? 0)} of Sponsored Products keyword and target spend.`,
        action: 'Move the converting search terms to exact and block the rest, so the broad or auto campaign only keeps discovering.',
      });
    }
  }

  // Organic share (information only).
  if (a.organic?.paid_share != null && a.organic.paid_share >= 60) {
    out.push({
      severity: 'info', section: 'organic', title: `${pct(a.organic.paid_share)} of product sales are credited to ads`,
      detail: `Organic sales are ${a.money(a.organic.organic_sales)}.`,
      action: 'A high paid share means sales stop when the ads stop; look at the products with the lowest organic share.',
    });
  }

  if (!out.length) {
    out.push({
      severity: 'info', section: 'performance', title: 'Nothing urgent found',
      detail: 'No threshold in this audit was crossed for the period.',
      action: 'Keep the usual checks: search terms, budgets and the newest campaigns.',
    });
  }
  return out.sort((x, y) => rank[x.severity] - rank[y.severity]);
}
