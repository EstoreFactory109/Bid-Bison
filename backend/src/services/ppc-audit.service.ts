/**
 * PPC audit (Aakaar list #91): one read of an account that pulls together the insights built so
 * far (performance against the earlier period, wasted search terms, branded split, match types,
 * today's budgets, organic vs paid, campaigns) and turns them into findings with an action each.
 * Used by the B Mate tool `ppc_audit`, the dashboard PDF button and the `ppc-audit-export` route.
 * Read only. Every section is read on its own: one that cannot be read is listed in `unavailable`
 * and never stops the audit.
 */
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { currentAttributionWindow } from '../utils/attribution-window.util.js';
import { wasteMinClicks } from '../utils/ai-raise.util.js';
import { auditFindings, acosPct, type AuditFinding, type AuditKpi } from '../utils/ppc-audit.util.js';
import { currencySymbolFor, getMarketplaceById } from '../utils/marketplace.data.js';
import { periodDays, priorPeriod } from '../utils/period-compare.util.js';
import { round2 } from '../utils/number.util.js';
import { logger } from '../utils/logger.js';
import { TtlCache, noteIncomplete } from '../utils/memory-cache.util.js';
import { DEFAULT_BRANDING, type Branding } from '../utils/branding.util.js';
import { agencyBrandingService } from './agency-branding.service.js';
import { BIDBISON_REPORT_LOGO, ESF_REPORT_LOGO, POWERED_BY } from '../lib/report-logos.js';
import { userRepository } from '../repositories/user.repository.js';
import { adTotals } from './autopilot-insights.service.js';
import { flattenBuckets, sumKpi } from './autopilot.service.js';
import { brandedSplit, matchTypeCompare, searchTermTotals, type MatchTypeRow } from './search-insights.service.js';
import { organicVsPaid } from './product-insights.service.js';
import { budgetToday } from './budget-today.service.js';
import {
  dataLayout, makeCurrencyFmt, metricCard, metricLayout, renderPdfDoc, sectionTitle, td, th,
} from './weekly-report-pdf.service.js';

export interface AuditPeriod { from: string; to: string }

/** Longest period the audit reads: its searches scan whole report tables. */
export const AUDIT_MAX_DAYS = 90;

export interface AuditCampaign { campaign_id: string; name: string; ad_type: string; spend: number; sales: number; orders: number; acos: number | null }
export interface WastedTerm { term: string; spend: number; clicks: number }

export interface PpcAudit {
  marketplace_id: string;
  currency: string;
  period: AuditPeriod;
  prior_period: AuditPeriod;
  kpis: { now: AuditKpi & { acos: number | null }; prior: AuditKpi & { acos: number | null }; store_sales: number | null; tacos: number | null };
  findings: AuditFinding[];
  wasted_terms: { min_clicks: number; spend: number; terms: number; top: WastedTerm[] } | null;
  branded: { brands_used: string[]; branded_spend: number; non_branded_spend: number; branded_acos: number | null; non_branded_acos: number | null } | null;
  match_types: MatchTypeRow[];
  budgets_today: { out: number; will_run_out: number; near: number; campaigns: number; worst: Array<{ campaign: string; used_pct: number; runs_out_at: string | null }> } | null;
  organic: { total_sales: number; paid_sales: number; organic_sales: number; paid_share: number | null } | null;
  top_campaigns: AuditCampaign[];
  worst_acos_campaigns: AuditCampaign[];
  /** Sections that could not be read, with the reason. */
  unavailable: Array<{ section: string; reason: string }>;
  generated_at: string;
}

/** Runs one section; a failure is recorded, never thrown. */
async function section<T>(name: string, unavailable: PpcAudit['unavailable'], fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    logger.warn(`ppc-audit: ${name} failed: ${(err as Error).message}`);
    unavailable.push({ section: name, reason: 'could not be read' });
    return null;
  }
}

const TOP_CAMPAIGNS = 10;
const WORST_CAMPAIGNS = 5;
const TOP_WASTED = 10;
/** A campaign needs this share of the account's spend, at least, to be ranked by ACoS (tiny ones are noise). */
const WORST_MIN_SPEND_SHARE = 0.01;

export async function buildPpcAudit(
  dbName: string, marketplaceId: string, per: AuditPeriod,
  opts: { includeBudgets?: boolean; nowMs?: number } = {},
): Promise<PpcAudit> {
  const days = periodDays(per);
  if (days < 1 || days > AUDIT_MAX_DAYS) throw new Error(`The audit reads 1 to ${AUDIT_MAX_DAYS} days.`);
  const prior: AuditPeriod = priorPeriod(per);
  const unavailable: PpcAudit['unavailable'] = [];
  const symbol = currencySymbolFor(marketplaceId);
  const money = makeCurrencyFmt(symbol, getMarketplaceById(marketplaceId)?.currency_code ?? '');
  const spWindow = currentAttributionWindow();

  // Each scan once: the period's totals come from the campaign read (adTotals is the same query
  // summed), and the branded split reuses the search-term read (it scanned the search-term
  // reports a second time: 63 s of the audit's ~70 on account 192, Dec 2026).
  const snapshotP = section('campaigns', unavailable, () => advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, per.from, per.to));
  const termsP = section('search terms', unavailable, () => searchTermTotals(dbName, marketplaceId, per, ['SP', 'SB'], spWindow));
  const [nowKpi, priorKpi, storeRows, terms, branded, matchTypes, organic, snapshot, budgets] = await Promise.all([
    snapshotP.then((s): Promise<AuditKpi | null> => (s
      ? Promise.resolve(sumKpi([...flattenBuckets(s as never).values()].map((v) => v.kpi)))
      : section('performance', unavailable, () => adTotals(dbName, marketplaceId, per.from, per.to)))),
    section('performance (earlier period)', unavailable, () => adTotals(dbName, marketplaceId, prior.from, prior.to)),
    section('store sales', unavailable, () => advertisingRepository.getOrderSales(dbName, marketplaceId, per.from, per.to, false)),
    termsP,
    termsP.then((rows) => section('branded split', unavailable, () => brandedSplit(dbName, marketplaceId, per, { adTypes: ['SP', 'SB'], spWindow, top: 0, rows: rows ?? undefined }))),
    section('match types', unavailable, () => matchTypeCompare(dbName, marketplaceId, per, { spWindow })),
    section('organic vs paid', unavailable, () => organicVsPaid(dbName, marketplaceId, per, { spWindow, limit: 1, offset: 0 })),
    snapshotP,
    opts.includeBudgets === false
      ? Promise.resolve(null)
      : section('budgets today', unavailable, () => budgetToday(dbName, marketplaceId, { levels: ['out', 'will_run_out', 'near'], limit: 5, offset: 0, nowMs: opts.nowMs })),
  ]);

  const now: AuditKpi = nowKpi ?? { spend: 0, sales: 0, orders: 0 };
  const before: AuditKpi = priorKpi ?? { spend: 0, sales: 0, orders: 0 };
  const storeSales = storeRows ? round2((storeRows as Array<Record<string, unknown>>).reduce((t, r) => t + Number(r['sales'] ?? 0), 0)) : null;

  // Search terms past the waste threshold with no order (the threshold follows the account's conversion rate).
  let wasted: PpcAudit['wasted_terms'] = null;
  let totalSearchSpend = 0;
  if (terms) {
    const clicks = terms.reduce((t, r) => t + r.clicks, 0);
    const orders = terms.reduce((t, r) => t + r.orders, 0);
    totalSearchSpend = terms.reduce((t, r) => t + r.spend, 0);
    const minClicks = wasteMinClicks(clicks > 0 ? orders / clicks : null);
    const bad = terms.filter((r) => r.orders === 0 && r.clicks >= minClicks).sort((a, b) => b.spend - a.spend);
    wasted = {
      min_clicks: minClicks, spend: round2(bad.reduce((t, r) => t + r.spend, 0)), terms: bad.length,
      top: bad.slice(0, TOP_WASTED).map((r) => ({ term: r.term, spend: round2(r.spend), clicks: r.clicks })),
    };
  }

  const campaigns: AuditCampaign[] = snapshot
    ? [...flattenBuckets(snapshot as never).entries()].map(([id, e]) => ({
      campaign_id: id, name: e.name, ad_type: e.adType, spend: round2(e.kpi.spend), sales: round2(e.kpi.sales), orders: e.kpi.orders,
      acos: e.kpi.sales > 0 ? round2((e.kpi.spend / e.kpi.sales) * 100) : null,
    }))
    : [];
  const byAdSpend = [...campaigns].sort((a, b) => b.spend - a.spend);
  const minSpend = now.spend * WORST_MIN_SPEND_SHARE;
  const worst = campaigns.filter((c) => c.spend >= minSpend && c.spend > 0)
    .sort((a, b) => (b.acos ?? Number.POSITIVE_INFINITY) - (a.acos ?? Number.POSITIVE_INFINITY) || b.spend - a.spend)
    .slice(0, WORST_CAMPAIGNS);

  const brandedOut = branded ? {
    brands_used: branded.brands_used,
    branded_spend: branded.branded.spend, non_branded_spend: branded.non_branded.spend,
    branded_acos: branded.branded.acos, non_branded_acos: branded.non_branded.acos,
  } : null;
  const budgetsOut = budgets ? {
    out: budgets.counts.out, will_run_out: budgets.counts.will_run_out, near: budgets.counts.near,
    campaigns: Object.values(budgets.counts).reduce((t, n) => t + n, 0),
    worst: budgets.campaigns.map((c) => ({ campaign: c.campaign_name, used_pct: c.used_pct, runs_out_at: c.runs_out_at })),
  } : null;
  const organicOut = organic ? { ...organic.totals } : null;

  const findings = auditFindings({
    money, now, prior: before, storeSales,
    waste: wasted ? { spend: wasted.spend, terms: wasted.terms, minClicks: wasted.min_clicks, totalSearchSpend } : null,
    branded: brandedOut ? { brandedSpend: brandedOut.branded_spend, nonBrandedSpend: brandedOut.non_branded_spend, brandedAcos: brandedOut.branded_acos, nonBrandedAcos: brandedOut.non_branded_acos } : null,
    matchTypes: (matchTypes ?? []).map((m) => ({ group: m.group, label: m.label, spend: m.spend, acos: m.acos, spend_share: m.spend_share })),
    budgets: budgetsOut ? { out: budgetsOut.out, will_run_out: budgetsOut.will_run_out, near: budgetsOut.near, campaigns: budgetsOut.campaigns } : null,
    organic: organicOut ? { paid_share: organicOut.paid_share, organic_sales: organicOut.organic_sales } : null,
  });

  return {
    marketplace_id: marketplaceId, currency: symbol, period: per, prior_period: prior,
    kpis: {
      now: { ...now, acos: acosPct(now) }, prior: { ...before, acos: acosPct(before) }, store_sales: storeSales,
      tacos: storeSales && storeSales > 0 ? round2((now.spend / storeSales) * 100) : null,
    },
    findings, wasted_terms: wasted, branded: brandedOut, match_types: matchTypes ?? [], budgets_today: budgetsOut, organic: organicOut,
    top_campaigns: byAdSpend.slice(0, TOP_CAMPAIGNS), worst_acos_campaigns: worst, unavailable, generated_at: new Date(opts.nowMs ?? Date.now()).toISOString(),
  };
}

// ─── PDF ──────────────────────────────────────────────────────────────────────

const SEVERITY_LABEL: Record<AuditFinding['severity'], string> = { high: 'HIGH', medium: 'MEDIUM', info: 'INFO' };
const SEVERITY_COLOR: Record<AuditFinding['severity'], string> = { high: '#B91C1C', medium: '#B45309', info: '#475569' };

/* eslint-disable @typescript-eslint/no-explicit-any */
/** No agency branding: the Bid Bison logo, "Powered by" and the eStore Factory logo, as the app's sidebar. */
function defaultLockup(): any[] {
  const parts: any[] = [];
  if (BIDBISON_REPORT_LOGO) parts.push({ image: BIDBISON_REPORT_LOGO, width: 72 });
  if (ESF_REPORT_LOGO) {
    parts.push({ text: POWERED_BY, fontSize: 6.5, characterSpacing: 1.2, color: '#64748B', margin: [0, 5, 0, 3] });
    parts.push({ image: ESF_REPORT_LOGO, width: 92 });
  }
  return parts.length ? [{ stack: parts, margin: [0, 0, 0, 12] }] : [];
}

function pdfDoc(a: PpcAudit, accountName: string, brand: Branding | null = null): any {
  const look = brand ?? { ...DEFAULT_BRANDING, version: 0 };
  const sec = (text: string): any[] => {
    const [title, rule] = sectionTitle(text);
    return [{ ...title, color: look.primary }, { ...rule, canvas: rule.canvas.map((c: any) => ({ ...c, lineColor: look.accent })) }];
  };
  const money = makeCurrencyFmt(a.currency, getMarketplaceById(a.marketplace_id)?.currency_code ?? '');
  const pct = (n: number | null): string => (n == null ? 'n/a' : `${n}%`);
  const note = (text: string): any => ({ text, fontSize: 8, color: '#64748B', margin: [0, 2, 0, 6] });
  const table = (head: string[], body: any[][], widths: Array<number | string>): any => ({
    table: { headerRows: 1, widths, body: [head.map((h, i) => ({ ...th(h), alignment: i === 0 ? 'left' : 'right' })), ...body] },
    layout: dataLayout, margin: [0, 0, 0, 6],
  });
  const card = (label: string, value: string, sub: string): any => metricCard(label, value, { text: sub, color: '#64748B' });
  const k = a.kpis;
  const campRow = (c: AuditCampaign): any[] => [td(c.name, 'left'), td(c.ad_type), td(money(c.spend)), td(money(c.sales)), td(String(c.orders)), td(pct(c.acos))];

  return {
    pageSize: 'A4', pageMargins: [30, 40, 30, 40], defaultStyle: { font: 'Roboto', fontSize: 9 },
    info: { title: `PPC audit ${a.period.from} to ${a.period.to}` },
    footer: (page: number, pages: number): any => ({ text: `${look.name} PPC audit, ${a.period.from} to ${a.period.to}. Page ${page} of ${pages}`, fontSize: 7, color: '#94A3B8', alignment: 'center', margin: [0, 15, 0, 0] }),
    content: [
      ...(brand
        ? (brand.logo ? [{ image: brand.logo, fit: [160, 50], margin: [0, 0, 0, 10] }] : [{ text: brand.name, fontSize: 16, bold: true, color: brand.accent, margin: [0, 0, 0, 10] }])
        : defaultLockup()),
      { text: 'PPC audit', fontSize: 20, bold: true, color: look.primary },
      { text: `${accountName ? `${accountName}, ` : ''}${a.period.from} to ${a.period.to}, compared with ${a.prior_period.from} to ${a.prior_period.to}.`, fontSize: 9, color: '#64748B', margin: [0, 2, 0, 12] },
      {
        table: { widths: ['*', '*', '*', '*'], body: [[
          card('AD SPEND', money(k.now.spend), `before ${money(k.prior.spend)}`),
          card('AD SALES', money(k.now.sales), `before ${money(k.prior.sales)}`),
          card('ACOS', pct(k.now.acos), `before ${pct(k.prior.acos)}`),
          card('TACOS', pct(k.tacos), k.store_sales == null ? 'store sales not read' : `of ${money(k.store_sales)} store sales`),
        ]] },
        layout: metricLayout, margin: [0, 0, 0, 6],
      },
      ...sec('Findings'),
      ...a.findings.flatMap((f) => [
        { text: [{ text: `${SEVERITY_LABEL[f.severity]}  `, bold: true, color: SEVERITY_COLOR[f.severity], fontSize: 8 }, { text: f.title, bold: true }], margin: [0, 4, 0, 1] },
        { text: f.detail, fontSize: 8.5, color: '#334155' },
        { text: `What to do: ${f.action}`, fontSize: 8.5, color: '#0F1923', margin: [0, 0, 0, 3] },
      ]),
      ...(a.wasted_terms ? [
        ...sec('Wasted search-term spend'),
        note(`Terms with ${a.wasted_terms.min_clicks}+ clicks and no order (the click count follows this account's conversion rate): ${a.wasted_terms.terms} terms, ${money(a.wasted_terms.spend)}.`),
        ...(a.wasted_terms.top.length ? [table(['Search term', 'Clicks', 'Spend'], a.wasted_terms.top.map((t) => [td(t.term, 'left'), td(String(t.clicks)), td(money(t.spend))]), ['*', 60, 80])] : []),
      ] : []),
      ...(a.match_types.length ? [
        ...sec('Match types (Sponsored Products keywords and targets)'),
        table(['Type', 'Spend', 'Share', 'Sales', 'Orders', 'ACoS'], a.match_types.map((m) => [td(m.label, 'left'), td(money(m.spend)), td(pct(m.spend_share)), td(money(m.sales)), td(String(m.orders)), td(pct(m.acos))]), ['*', 70, 45, 70, 45, 50]),
      ] : []),
      ...(a.branded ? [
        ...sec('Branded and non-branded search terms'),
        table(['', 'Spend', 'ACoS'], [
          [td('Branded', 'left'), td(money(a.branded.branded_spend)), td(pct(a.branded.branded_acos))],
          [td('Non-branded', 'left'), td(money(a.branded.non_branded_spend)), td(pct(a.branded.non_branded_acos))],
        ], ['*', 90, 60]),
      ] : []),
      ...(a.organic ? [
        ...sec('Organic and paid sales'),
        note(`Store sales ${money(a.organic.total_sales)}: paid ${money(a.organic.paid_sales)} (${pct(a.organic.paid_share)}), organic ${money(a.organic.organic_sales)}.`),
      ] : []),
      ...(a.budgets_today ? [
        ...sec('Budgets today (live from Amazon)'),
        note(`${a.budgets_today.out} out of budget, ${a.budgets_today.will_run_out} will run out today, ${a.budgets_today.near} near the limit, of ${a.budgets_today.campaigns} enabled campaigns.`),
        ...(a.budgets_today.worst.length ? [table(['Campaign', 'Used today', 'Runs out'], a.budgets_today.worst.map((c) => [td(c.campaign, 'left'), td(pct(c.used_pct)), td(c.runs_out_at ? c.runs_out_at.slice(11, 16) + ' UTC' : '')]), ['*', 70, 80])] : []),
      ] : []),
      ...(a.top_campaigns.length ? [
        ...sec('Top campaigns by spend'),
        table(['Campaign', 'Type', 'Spend', 'Sales', 'Orders', 'ACoS'], a.top_campaigns.map(campRow), ['*', 55, 60, 60, 40, 45]),
      ] : []),
      ...(a.worst_acos_campaigns.length ? [
        ...sec('Highest ACoS among campaigns with real spend'),
        table(['Campaign', 'Type', 'Spend', 'Sales', 'Orders', 'ACoS'], a.worst_acos_campaigns.map(campRow), ['*', 55, 60, 60, 40, 45]),
      ] : []),
      ...(a.unavailable.length ? [note(`Not read: ${a.unavailable.map((u) => `${u.section} (${u.reason})`).join('; ')}.`)] : []),
      note('Recent days can still be settling because Amazon credits sales for up to 7 days (14 for Sponsored Brands and Display). Every figure comes from the account\'s stored reports.'),
    ],
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export function renderPpcAuditPdf(audit: PpcAudit, accountName: string, brand: Branding | null = null): Promise<Buffer> {
  return renderPdfDoc(pdfDoc(audit, accountName, brand));
}

/** The audit PDF of a user's account for the dashboard button; null when the user has no tenant database. */
/**
 * The PDF of one account, marketplace and period, kept 30 minutes: the audit reads every
 * search-term and targeting row of the period (about a minute on a large account), so a second
 * click, or a second person on the same account, gets the same file instead of another full
 * read. Clicks while it is being built share the one build. A failed or incomplete build is
 * never kept (TtlCache).
 */
const pdfCache = new TtlCache<Buffer>({ ttlMs: 30 * 60 * 1000, maxEntries: 200 });
const auditCache = new TtlCache<PpcAudit>({ ttlMs: 30 * 60 * 1000, maxEntries: 100 });

/** The audit itself, kept 30 minutes, so the PDF and the slide deck of one period share one read. */
export function cachedPpcAudit(dbName: string, marketplaceId: string, per: AuditPeriod): Promise<PpcAudit> {
  return auditCache.getOrLoad(`${dbName}:${marketplaceId}:${per.from}:${per.to}`, async () => {
    const audit = await buildPpcAudit(dbName, marketplaceId, per);
    if (audit.unavailable.length) noteIncomplete();
    return audit;
  });
}

export async function ppcAuditPdfForUser(userId: string, marketplaceId: string, per: AuditPeriod): Promise<Buffer | null> {
  const user = await userRepository.findById(userId);
  if (!user?.db_name) return null;
  const dbName = user.db_name;
  const brand = await agencyBrandingService.forAccount(userId);
  return pdfCache.getOrLoad(`${dbName}:${marketplaceId}:${per.from}:${per.to}:b${brand?.version ?? 0}`, async () => {
    const audit = await cachedPpcAudit(dbName, marketplaceId, per);
    if (audit.unavailable.length) noteIncomplete();
    return renderPpcAuditPdf(audit, String(user.name ?? ''), brand);
  });
}
