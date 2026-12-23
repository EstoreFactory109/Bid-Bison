/**
 * The PPC audit as slides: which slides, and what is on each. Pure (the renderer in
 * services/ppc-audit-deck.service.ts only draws this), so the content is testable. Every figure
 * is the audit's own, formatted; nothing is worked out here that the PDF does not also say.
 */
import type { PpcAudit, AuditCampaign } from '../services/ppc-audit.service.js';
import type { AuditFinding } from './ppc-audit.util.js';

export type DeckSlide =
  | { kind: 'title'; title: string; subtitle: string }
  | { kind: 'kpis'; title: string; cards: Array<{ label: string; value: string; sub: string }>; note?: string }
  | { kind: 'findings'; title: string; items: Array<Pick<AuditFinding, 'severity' | 'title' | 'detail' | 'action'>> }
  | { kind: 'table'; title: string; note?: string; head: string[]; rows: string[][]; /** Column widths in inches (the first column takes the rest). */ widths: number[] }
  | { kind: 'text'; title: string; lines: string[] };

export const FINDINGS_PER_SLIDE = 3;
export const TABLE_ROWS_PER_SLIDE = 10;
const NAME_CHARS = 52;

const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
const AD_TYPE_LABEL: Record<string, string> = { SPONSORED_PRODUCTS: 'Products', SPONSORED_BRANDS: 'Brands', SPONSORED_DISPLAY: 'Display', SPONSORED_TELEVISION: 'TV' };
const pct = (n: number | null): string => (n == null ? 'n/a' : `${n}%`);

export function chunkOf<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export function deckModel(a: PpcAudit, accountName: string, money: (n: number) => string): DeckSlide[] {
  const k = a.kpis;
  const slides: DeckSlide[] = [];
  slides.push({
    kind: 'title', title: 'PPC audit',
    subtitle: `${accountName ? `${accountName}\n` : ''}${a.period.from} to ${a.period.to}, compared with ${a.prior_period.from} to ${a.prior_period.to}`,
  });
  slides.push({
    kind: 'kpis', title: 'Performance at a glance',
    cards: [
      { label: 'AD SPEND', value: money(k.now.spend), sub: `before ${money(k.prior.spend)}` },
      { label: 'AD SALES', value: money(k.now.sales), sub: `before ${money(k.prior.sales)}` },
      { label: 'ACOS', value: pct(k.now.acos), sub: `before ${pct(k.prior.acos)}` },
      { label: 'TACOS', value: pct(k.tacos), sub: k.store_sales == null ? 'store sales not read' : `of ${money(k.store_sales)} store sales` },
    ],
    note: `${k.now.orders.toLocaleString('en-US')} ad orders in the period, ${k.prior.orders.toLocaleString('en-US')} before.`,
  });

  if (a.findings.length) {
    const chunks = chunkOf(a.findings, FINDINGS_PER_SLIDE);
    chunks.forEach((items, i) => slides.push({
      kind: 'findings', title: chunks.length > 1 ? `What the audit found (${i + 1} of ${chunks.length})` : 'What the audit found', items,
    }));
  } else {
    slides.push({ kind: 'text', title: 'What the audit found', lines: ['Nothing crossed the audit thresholds in this period.'] });
  }

  const campRow = (c: AuditCampaign): string[] => [cut(c.name, NAME_CHARS), AD_TYPE_LABEL[c.ad_type] ?? c.ad_type, money(c.spend), money(c.sales), String(c.orders), pct(c.acos)];
  const campHead = ['Campaign', 'Type', 'Spend', 'Sales', 'Orders', 'ACoS'];
  const campWidths = [1.0, 1.4, 1.4, 0.9, 0.9];

  if (a.wasted_terms) {
    slides.push({
      kind: 'table', title: 'Wasted search-term spend',
      note: `Terms with ${a.wasted_terms.min_clicks}+ clicks and no order: ${a.wasted_terms.terms} terms, ${money(a.wasted_terms.spend)}.`,
      head: ['Search term', 'Clicks', 'Spend'],
      rows: a.wasted_terms.top.slice(0, TABLE_ROWS_PER_SLIDE).map((t) => [cut(t.term, NAME_CHARS), String(t.clicks), money(t.spend)]),
      widths: [1.2, 1.6],
    });
  }
  if (a.match_types.length) {
    slides.push({
      kind: 'table', title: 'Match types (Sponsored Products keywords and targets)',
      head: ['Type', 'Spend', 'Share', 'Sales', 'Orders', 'ACoS'],
      rows: a.match_types.slice(0, TABLE_ROWS_PER_SLIDE).map((m) => [m.label, money(m.spend), pct(m.spend_share), money(m.sales), String(m.orders), pct(m.acos)]),
      widths: [1.5, 1.0, 1.5, 0.9, 0.9],
    });
  }
  if (a.branded || a.organic) {
    const lines: string[] = [];
    if (a.branded) {
      lines.push(`Branded search terms: ${money(a.branded.branded_spend)} spend, ACoS ${pct(a.branded.branded_acos)}.`);
      lines.push(`Non-branded search terms: ${money(a.branded.non_branded_spend)} spend, ACoS ${pct(a.branded.non_branded_acos)}.`);
    }
    if (a.organic) {
      lines.push(`Store sales ${money(a.organic.total_sales)}: paid ${money(a.organic.paid_sales)} (${pct(a.organic.paid_share)}), organic ${money(a.organic.organic_sales)}.`);
    }
    slides.push({ kind: 'text', title: 'Branded search and organic sales', lines });
  }
  if (a.budgets_today) {
    const b = a.budgets_today;
    const summary = `${b.out} out of budget, ${b.will_run_out} will run out today, ${b.near} near the limit, of ${b.campaigns} enabled campaigns.`;
    slides.push(b.worst.length
      ? {
        kind: 'table', title: 'Budgets today (live from Amazon)', note: summary,
        head: ['Campaign', 'Used today', 'Runs out'],
        rows: b.worst.slice(0, TABLE_ROWS_PER_SLIDE).map((c) => [cut(c.campaign, NAME_CHARS), pct(c.used_pct), c.runs_out_at ? `${c.runs_out_at.slice(11, 16)} UTC` : '']),
        widths: [1.4, 1.6],
      }
      : { kind: 'text', title: 'Budgets today (live from Amazon)', lines: [summary, 'No campaign is close to its daily budget right now.'] });
  }
  if (a.top_campaigns.length) {
    slides.push({ kind: 'table', title: 'Top campaigns by spend', head: campHead, rows: a.top_campaigns.slice(0, TABLE_ROWS_PER_SLIDE).map(campRow), widths: campWidths });
  }
  if (a.worst_acos_campaigns.length) {
    slides.push({
      kind: 'table', title: 'Highest ACoS among campaigns with real spend', head: campHead,
      rows: a.worst_acos_campaigns.map(campRow), widths: campWidths,
    });
  }

  const notes = [
    ...(a.unavailable.length ? [`Not read: ${a.unavailable.map((u) => `${u.section} (${u.reason})`).join('; ')}.`] : []),
    'Recent days can still be settling because Amazon credits sales for up to 7 days (14 for Sponsored Brands and Display).',
    "Every figure comes from the account's stored reports.",
  ];
  slides.push({ kind: 'text', title: 'Notes', lines: notes });
  return slides;
}
