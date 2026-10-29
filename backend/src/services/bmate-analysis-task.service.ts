/**
 * The first B Mate background task: "analyse my advertising over a period and recommend".
 *
 * It is a durable task (bmate-task.service.ts): the steps below are written first, then the
 * worker runs them. Five steps reuse the B Mate read tools as they are; the last one
 * ('performance_analysis') builds the summary in code, without the AI, from those results.
 *
 * What it may do: read, write a summary to the chat and the task, and put ONE normal approval
 * card in the chat (pause keywords that took 10+ clicks without a sale). The card is always
 * stored `pending`, whatever the small-change rule would allow, and nothing reaches Amazon
 * until the admin presses Confirm. The worker never runs a change.
 *
 * Honesty rules: the period actually covered is worked out from the data (first report day,
 * newest report day, days with rows) and stated when it is shorter than the one asked for.
 * Totals and counts come from the read tools' account-wide totals (`totals_all_matching`),
 * not from the listed rows; the listed rows are only examples and the summary says how many
 * there were in all. A missing sales figure is never read as zero. A read that fails is left
 * out and named ("could not be read"); only the campaign read is required. No pause card is
 * made unless the keyword data covers the whole period and is fresh. Converting search terms
 * are only suggested as keywords when the keyword list proves they are not there yet.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db.js';
import { bmateWriteTools, periodOf, ToolRefused } from './bmate-tools.service.js';
import { bmateTaskService, registerComputeStep, TaskRefused, type StepRow } from './bmate-task.service.js';
import { logger } from '../utils/logger.js';
import type { Coverage } from '../utils/bmate-data-quality.util.js';
import { normalizeKeywordText } from '../repositories/keyword-entity.repository.js';
import { asinFromSearchTerm } from '../repositories/product-target-entity.repository.js';

export const ANALYSIS_INTENT = 'performance_analysis';
/** A keyword is suggested for pausing only with this many clicks and no sale in the period. */
export const PAUSE_MIN_CLICKS = 10;
const MAX_PAUSE_CARD = 20;
const DAY = 86_400_000;

type Row = Record<string, unknown>;
const nowSec = (): number => Math.floor(Date.now() / 1000);
const n = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (v: number): number => Math.round(v * 100) / 100;
const daysIn = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;

export interface ListTotals { rows: number; spend: number; sales?: number | null }

export interface AnalysisInput {
  from: string;
  to: string;
  currency: string;
  dataFrom: string | null;
  dataThrough: string | null;
  campaigns: Row[];
  totalCampaigns: number;
  wastedKeywords: Row[];
  wastedTerms: Row[];
  topKeywords: Row[];
  /** Account-wide sums over every campaign (list_campaigns totals_all_matching). */
  campaignTotals?: { spend: number; sales: number; campaigns: number } | null;
  /** Coverage of the campaign numbers and of the keyword report. */
  coverage?: Coverage | null;
  keywordCoverage?: Coverage | null;
  /** Every keyword / term that spent with no sale, not just the listed ones. */
  wastedKeywordTotals?: ListTotals | null;
  wastedTermTotals?: ListTotals | null;
  /** Converting search terms with their targeting status (list_search_terms only_converting). */
  convertingTerms?: Row[] | null;
  /** Attribution note and the day from which sales may still rise. */
  attributionNote?: string | null;
  settlingFrom?: string | null;
  /** Reads that failed and were left out. */
  missingSources?: string[];
}

export interface Analysis {
  coverage: { requested_from: string; requested_to: string; from: string | null; to: string | null; days: number; complete: boolean; note: string | null };
  totals: { spend: number; sales: number; acos: number | null; campaigns_counted: number; campaigns_total: number; account_wide: boolean };
  zero_sale_campaigns: Array<{ name: string; spend: number }>;
  wasted_keywords: { count: number; spend: number; listed: number; top: Array<{ text: string; campaign: string; spend: number; clicks: number }> };
  wasted_terms: { count: number; spend: number; listed: number; top: Array<{ term: string; spend: number; clicks: number }> };
  top_keywords: Array<{ text: string; campaign: string; sales: number; acos: number | null }>;
  converting_terms: { checked: number; already_targeted: number; not_found: number; unknown: number; blocked: number; suggest: Array<{ term: string; sales: number; orders: number; acos: number | null; spend: number; clicks: number }>; unknown_reason: string | null } | null;
  pause_candidates: string[];
  pause_withheld: string | null;
  missing_sources: string[];
  recommendations: string[];
  text: string;
}

/** A real zero (the report has a figure and it is 0), never a missing one. */
const isZeroSale = (r: Row): boolean => r['sales'] != null && n(r['sales']) === 0;
/** Converting terms are suggested with at least this many orders: one order can be chance. */
export const SUGGEST_MIN_ORDERS = 2;
const dedupe = <T,>(rows: T[], key: (r: T) => string): T[] => { const seen = new Set<string>(); return rows.filter((r) => { const k = key(r); if (seen.has(k)) return false; seen.add(k); return true; }); };

/** The analysis from the read results, in code. Pure, for the tests. */
export function buildAnalysis(i: AnalysisInput): Analysis {
  const m = (v: number) => `${i.currency}${r2(v).toFixed(2)}`;
  // What the data really covers: never before the first report day, never after the newest.
  const from = i.dataFrom && i.dataFrom > i.from ? i.dataFrom : i.from;
  const to = i.dataThrough && i.dataThrough < i.to ? i.dataThrough : i.to;
  const hasData = i.campaigns.length > 0 && from <= to;
  const gaps = i.coverage?.gap_days ?? 0;
  const complete = hasData && from === i.from && to === i.to && gaps <= 0;
  const extra: string[] = [];
  if (gaps > 0) extra.push(`${gaps} day(s) inside it have no rows in at least one report (a report that did not arrive, or no ad activity); they are not counted as zero sales.`);
  if (i.coverage?.stale) extra.push(`The newest report (${i.coverage.data_through}) is older than usual: syncing may have stopped, so recent days are missing.`);
  if (i.coverage && !i.coverage.available && i.coverage.note) extra.push(i.coverage.note);
  const base = !hasData
    ? `There is no advertising data for ${i.from} to ${i.to}, so there is nothing to analyse.`
    : from === i.from && to === i.to ? null
      : `The data only covers ${from} to ${to} (${daysIn(from, to)} of the ${daysIn(i.from, i.to)} days asked for)${i.dataFrom && i.dataFrom > i.from ? '; nothing exists before the first report day, which is not the same as no sales' : ''}${i.dataThrough && i.dataThrough < i.to ? '; the newest reports have not arrived yet' : ''}.`;
  const coverage = {
    requested_from: i.from, requested_to: i.to,
    from: hasData ? from : null, to: hasData ? to : null,
    days: hasData ? daysIn(from, to) : 0, complete,
    note: [base, ...(hasData ? extra : [])].filter(Boolean).join(' ') || null,
  };

  // Totals: account-wide when the read gave them, else the listed campaigns (and said so).
  const wide = !!i.campaignTotals;
  const spend = wide ? i.campaignTotals!.spend : i.campaigns.reduce((t, c) => t + n(c['spend']), 0);
  const sales = wide ? i.campaignTotals!.sales : i.campaigns.reduce((t, c) => t + n(c['sales']), 0);
  const accountAcos = sales > 0 ? r2((spend / sales) * 100) : null;
  const zero = i.campaigns.filter((c) => n(c['spend']) > 0 && isZeroSale(c))
    .sort((a, b) => n(b['spend']) - n(a['spend'])).map((c) => ({ name: String(c['name'] ?? c['campaign_id']), spend: r2(n(c['spend'])) }));
  const wk = dedupe(i.wastedKeywords.filter((k) => n(k['spend']) > 0 && isZeroSale(k)), (k) => String(k['keyword_id'] ?? k['text']));
  const wt = dedupe(i.wastedTerms.filter((t) => n(t['spend']) > 0 && isZeroSale(t)), (t) => normalizeKeywordText(t['term']));

  // Pausing on "no sale" needs the keyword sales data for the period, recent, with no gaps.
  // The newest day(s) not having arrived yet within the usual delay (not stale) is allowed:
  // otherwise a period ending yesterday would block the card most of the day.
  const kc = i.keywordCoverage ?? null;
  const gapsInside = kc?.gap_days ?? null;
  const pauseWithheld = !hasData ? null
    : !kc ? null
      : !kc.available ? 'the keyword report could not be read'
        : kc.stale !== false ? 'the keyword report is out of date or its freshness is unknown'
          : kc.available.from > kc.requested.from || gapsInside == null || gapsInside > 0 ? 'the keyword report does not cover the whole period'
            : null;
  const pause = pauseWithheld ? [] : wk
    .filter((k) => n(k['clicks']) >= PAUSE_MIN_CLICKS && String(k['state'] ?? 'ENABLED').toUpperCase() === 'ENABLED' && k['keyword_id'])
    .sort((a, b) => n(b['spend']) - n(a['spend']) || String(a['keyword_id']).localeCompare(String(b['keyword_id']))).slice(0, MAX_PAUSE_CARD).map((k) => String(k['keyword_id']));
  const pauseSpend = wk.filter((k) => pause.includes(String(k['keyword_id']))).reduce((t, k) => t + n(k['spend']), 0);

  // Converting search terms: only "not_found" ones may be suggested, never "unknown".
  let converting: Analysis['converting_terms'] = null;
  if (i.convertingTerms) {
    const ct = dedupe(i.convertingTerms.filter((t) => n(t['orders']) > 0), (t) => normalizeKeywordText(t['term']));
    const st = (t: Row) => String(((t['targeting'] as Row | null) ?? {})['status'] ?? 'unknown');
    const blocked = (t: Row) => (((t['targeting'] as Row | null)?.['blocked_in_source'] as unknown[] | undefined) ?? []).length > 0;
    const checkedBlocks = (t: Row) => ((t['targeting'] as Row | null)?.['blocked_checked']) === true;
    const unknown = ct.filter((t) => st(t) === 'unknown');
    const suggest = ct
      .filter((t) => st(t) === 'not_found' && checkedBlocks(t) && !blocked(t) && n(t['orders']) >= SUGGEST_MIN_ORDERS
        && accountAcos != null && t['acos'] != null && n(t['acos']) <= accountAcos)
      .sort((a, b) => n(b['sales']) - n(a['sales']) || String(a['term']).localeCompare(String(b['term'])))
      .slice(0, 5)
      .map((t) => ({ term: String(t['term']), sales: r2(n(t['sales'])), orders: n(t['orders']), acos: t['acos'] == null ? null : n(t['acos']), spend: r2(n(t['spend'])), clicks: n(t['clicks']) }));
    converting = {
      checked: ct.length,
      already_targeted: ct.filter((t) => st(t) === 'already_targeted').length,
      not_found: ct.filter((t) => st(t) === 'not_found').length,
      unknown: unknown.length,
      blocked: ct.filter(blocked).length,
      suggest,
      unknown_reason: unknown.length ? String(((unknown[0]!['targeting'] as Row | null) ?? {})['reason'] ?? 'the keyword list could not prove it') : null,
    };
  }

  const wkCount = i.wastedKeywordTotals ? i.wastedKeywordTotals.rows : wk.length;
  const wkSpend = i.wastedKeywordTotals ? i.wastedKeywordTotals.spend : wk.reduce((t, k) => t + n(k['spend']), 0);
  const wtCount = i.wastedTermTotals ? i.wastedTermTotals.rows : wt.length;
  const wtSpend = i.wastedTermTotals ? i.wastedTermTotals.spend : wt.reduce((t, x) => t + n(x['spend']), 0);
  const missing = [...new Set(i.missingSources ?? [])];

  const out: Analysis = {
    coverage,
    totals: { spend: r2(spend), sales: r2(sales), acos: accountAcos, campaigns_counted: wide ? i.campaignTotals!.campaigns : i.campaigns.length, campaigns_total: i.totalCampaigns, account_wide: wide },
    zero_sale_campaigns: zero.slice(0, 5),
    wasted_keywords: { count: wkCount, spend: r2(wkSpend), listed: wk.length, top: wk.slice(0, 5).map((k) => ({ text: String(k['text'] ?? k['keyword_id']), campaign: String(k['campaign'] ?? ''), spend: r2(n(k['spend'])), clicks: n(k['clicks']) })) },
    wasted_terms: { count: wtCount, spend: r2(wtSpend), listed: wt.length, top: wt.slice(0, 5).map((t) => ({ term: String(t['term']), spend: r2(n(t['spend'])), clicks: n(t['clicks']) })) },
    top_keywords: i.topKeywords.filter((k) => n(k['sales']) > 0).slice(0, 5).map((k) => ({ text: String(k['text'] ?? k['keyword_id']), campaign: String(k['campaign'] ?? ''), sales: r2(n(k['sales'])), acos: k['acos'] == null ? null : n(k['acos']) })),
    converting_terms: converting,
    pause_candidates: pause,
    pause_withheld: pause.length || !wk.some((k) => n(k['clicks']) >= PAUSE_MIN_CLICKS) ? null : pauseWithheld,
    missing_sources: missing,
    recommendations: [],
    text: '',
  };

  if (hasData) {
    if (zero.length) out.recommendations.push(`Review ${zero.length} campaign(s) that spent ${m(zero.reduce((t, c) => t + c.spend, 0))} without a sale: ${zero.slice(0, 3).map((c) => `${c.name} (${m(c.spend)})`).join(', ')}.`);
    if (pause.length) out.recommendations.push(`Pause ${pause.length} keyword(s) that took ${PAUSE_MIN_CLICKS}+ clicks and no sale (${m(pauseSpend)} spent). A card is waiting for your Confirm.`);
    else if (out.pause_withheld) out.recommendations.push(`Some keywords took ${PAUSE_MIN_CLICKS}+ clicks with no sale, but no pause is suggested: ${out.pause_withheld}, so "no sale" may not be final.`);
    // Only terms with enough clicks to judge (the same 10+ clicks as pausing): a term with one or
    // two clicks and no sale is normal, and "block all 7,000" was the advice on a real account.
    const blockable = wt.filter((t) => n(t['clicks']) >= PAUSE_MIN_CLICKS);
    if (blockable.length) out.recommendations.push(`Consider blocking ${blockable.length} of the listed search terms that took ${PAUSE_MIN_CLICKS}+ clicks with no sale (${m(blockable.reduce((t, x) => t + n(x['spend']), 0))}), for example ${blockable.slice(0, 3).map((t) => `"${String(t['term'])}" (${n(t['clicks'])} clicks, ${m(n(t['spend']))})`).join(', ')}. Ask me to add them as negatives in the campaigns they ran in.`);
    if (converting?.suggest.length) {
      // An ASIN-shaped term is a product page the ad showed on: it becomes a product target, never
      // a keyword ("b07pp4md45" was suggested "as a keyword" on a real account).
      const facts = (t: { orders: number; sales: number; spend: number; clicks: number; acos: number | null }) =>
        `${t.orders} orders, ${m(t.sales)} sales, ${m(t.spend)} spend, ${t.clicks} clicks${t.acos != null ? `, ACoS ${t.acos}%` : ''}`;
      const rule = `each has ${SUGGEST_MIN_ORDERS}+ orders and an ACoS at or below the account's ${accountAcos}%`;
      const words = converting.suggest.filter((t) => !asinFromSearchTerm(t.term));
      const products = converting.suggest.filter((t) => asinFromSearchTerm(t.term));
      if (words.length) out.recommendations.push(`Consider adding ${words.length} converting search term(s) as keywords: no keyword with that text exists yet, ${rule}: ${words.slice(0, 3).map((t) => `"${t.term}" (${facts(t)})`).join(', ')}. Ask me to add them; nothing is added without your Confirm.`);
      if (products.length) out.recommendations.push(`Consider adding ${products.length} product page(s) shoppers bought from as product targets: no product target exists for them yet, ${rule}: ${products.slice(0, 3).map((t) => `${asinFromSearchTerm(t.term)} (${facts(t)})`).join(', ')}. Ask me to add them; nothing is added without your Confirm.`);
    }
    if (converting?.blocked) out.recommendations.push(`${converting.blocked} converting search term(s) are blocked by a negative in a campaign they ran in. Check those negatives before adding anything.`);
    if (out.top_keywords.length) {
      // Targets and auto groups are already described in words; keywords are quoted. The same
      // name twice ("Loose match (auto group)" in two campaigns) gets its campaign.
      const shown = out.top_keywords.slice(0, 3);
      const described = /^(Category |Products? |Theme |(Close|Loose) match \(auto group\)|Substitutes \(auto group\)|Complements \(auto group\))/;
      const name = (k: { text: string; campaign: string }) => {
        const base = described.test(k.text) ? k.text : `"${k.text}"`;
        return shown.filter((x) => x.text === k.text).length > 1 && k.campaign ? `${base} in ${k.campaign}` : base;
      };
      out.recommendations.push(`Keep your best sellers well funded: ${shown.map((k) => `${name(k)} (${m(k.sales)} sales${k.acos != null ? `, ACoS ${k.acos}%` : ''})`).join(', ')}.`);
    }
    if (!out.recommendations.length) out.recommendations.push('Nothing stands out as wasted in this period.');
  }

  const listed = (count: number, shown: number) => (count > shown ? ` The ${shown} with the most spend are listed.` : '');
  const lines = [
    `Performance analysis, ${coverage.from ?? i.from} to ${coverage.to ?? i.to}:`,
    ...(coverage.note ? [coverage.note] : []),
    ...(missing.length ? [`Could not be read, so left out: ${missing.join(', ')}.`] : []),
    ...(hasData ? [
      `- Spend ${m(spend)}, sales ${m(sales)}${accountAcos != null ? `, ACoS ${accountAcos}%` : ''} (${wide ? `all ${i.campaignTotals!.campaigns} campaign(s)` : `the ${i.campaigns.length} campaign(s) with the most spend${i.totalCampaigns > i.campaigns.length ? ` of ${i.totalCampaigns}` : ''}`}).`,
      `- Keywords that spent with no sale: ${wkCount} (${m(wkSpend)}).${listed(wkCount, wk.length)}`,
      `- Search terms that spent with no sale: ${wtCount} (${m(wtSpend)}).${listed(wtCount, wt.length)}`,
      ...(converting ? [`- Converting search terms checked: ${converting.checked} (already a keyword: ${converting.already_targeted}, not found: ${converting.not_found}, could not check: ${converting.unknown}${converting.unknown_reason ? `, because ${converting.unknown_reason.replace(/\.$/, '')}` : ''}).`] : []),
      '',
      'Recommendations:',
      ...out.recommendations.map((r) => `- ${r}`),
      '',
      i.attributionNote ?? 'Sponsored Products sales use the 7-day attribution; the last few days can still rise as late orders are attributed.',
    ] : []),
  ];
  out.text = lines.join('\n');
  return out;
}

/** A step's stored result, or null when it did not finish or cannot be read. */
function resultOf(steps: StepRow[], seq: number): Row | null {
  const s = steps.find((x) => x.seq === seq);
  if (!s || s.status !== 'done' || !s.result) return null;
  try { return JSON.parse(String(s.result)) as Row; } catch { return null; }
}

/** The compute step: summary, at most one pending approval card, and the chat message. */
registerComputeStep(ANALYSIS_INTENT, async (ctx, task, steps, args) => {
  const overview = resultOf(steps, 1);
  const camps = resultOf(steps, 2);
  const wastedK = resultOf(steps, 3);
  const wastedT = resultOf(steps, 4);
  const topK = resultOf(steps, 5);
  const convT = steps.some((x) => x.seq === 6 && x.kind === 'read') ? resultOf(steps, 6) : null;
  // Optional reads that failed are skipped with { unavailable }: name them in the summary.
  const LABEL: Record<number, string> = { 1: 'account overview', 3: 'keywords with no sales', 4: 'search terms with no sales', 5: 'best-selling keywords', 6: 'converting search terms' };
  const missingSources = steps.filter((x) => x.kind === 'read' && x.status === 'skipped' && LABEL[x.seq]).map((x) => LABEL[x.seq]!);
  const campCov = (camps?.['coverage'] as Coverage | undefined) ?? null;
  const ct = camps?.['totals_all_matching'] as Row | undefined;
  const totalsOfList = (r: Row | null): ListTotals | null => {
    const t = r?.['totals_all_matching'] as Row | undefined;
    return t ? { rows: n(t['rows']), spend: n(t['spend']) } : null;
  };
  const analysis = buildAnalysis({
    from: String(args['from']), to: String(args['to']),
    currency: String((camps?.['currency'] ?? (overview?.['marketplace'] as Row | undefined)?.['currency']) ?? ''),
    dataFrom: campCov?.available?.from ?? (camps?.['data_available_from'] as string | undefined) ?? null,
    // The campaign reads' own newest report day; the overview's only as a fallback for old results.
    dataThrough: campCov?.data_through ?? (((overview?.['ads'] as Row | undefined)?.['data_through']) as string | undefined) ?? null,
    campaigns: (camps?.['campaigns'] as Row[] | undefined) ?? [],
    totalCampaigns: n(camps?.['total_matching']),
    campaignTotals: ct ? { spend: n(ct['spend']), sales: n(ct['sales']), campaigns: n(ct['campaigns']) } : null,
    coverage: campCov,
    keywordCoverage: (wastedK?.['coverage'] as Coverage | undefined) ?? null,
    wastedKeywords: (wastedK?.['keywords'] as Row[] | undefined) ?? [],
    wastedTerms: (wastedT?.['search_terms'] as Row[] | undefined) ?? [],
    wastedKeywordTotals: totalsOfList(wastedK),
    wastedTermTotals: totalsOfList(wastedT),
    topKeywords: (topK?.['keywords'] as Row[] | undefined) ?? [],
    convertingTerms: convT ? ((convT['search_terms'] as Row[] | undefined) ?? []) : null,
    attributionNote: ((wastedK?.['attribution'] as Row | undefined)?.['note'] as string | undefined) ?? null,
    missingSources,
  });

  // The one approval card. Always pending: the worker never runs a change, whatever its size.
  let cardId: number | null = null;
  let cardNote: string | null = null;
  if (analysis.pause_candidates.length) {
    try {
      const prepared = await bmateWriteTools['pause_or_enable_keywords']!.prepare(ctx, { keyword_ids: analysis.pause_candidates, state: 'PAUSED', reason: 'Spent with no sale in the analysed period' });
      const [res] = await pool.query<ResultSetHeader>(
        `INSERT INTO bmate_actions (conversation_id, admin_id, user_id, marketplace_id, tool, args, summary, status, created_at)
         VALUES (?, ?, ?, ?, 'pause_or_enable_keywords', ?, ?, 'pending', ?)`,
        [task['conversation_id'], task['admin_id'], task['user_id'], task['marketplace_id'], JSON.stringify(prepared.args), prepared.summary, nowSec()],
      );
      cardId = res.insertId;
    } catch (err) {
      cardNote = err instanceof ToolRefused ? err.message : 'The pause card could not be prepared.';
      if (!(err instanceof ToolRefused)) logger.warn(`bmate-analysis: task=${task['id']} card failed: ${(err as Error).message}`);
    }
  }
  const text = `${analysis.text}${cardNote ? `\n\n(No pause card: ${cardNote})` : ''}`;
  await pool.query('UPDATE bmate_tasks SET summary = ?, updated_at = ? WHERE id = ?', [text, nowSec(), task['id']]);
  // The chat is the notice: the answer arrives in the same conversation.
  await pool.query(
    `INSERT INTO bmate_messages (conversation_id, role, content, tool_calls, tool_call_id, created_at) VALUES (?, 'assistant', ?, NULL, NULL, ?)`,
    [task['conversation_id'], text, nowSec()],
  );
  await pool.query('UPDATE bmate_conversations SET updated_at = ? WHERE id = ?', [nowSec(), task['conversation_id']]);
  return { ...analysis, text, card_id: cardId };
});

export const bmateAnalysisTaskService = {
  /**
   * Writes the task and its steps, then queues it. Returns at once with the task id; the
   * result arrives as a message in the chat and in GET /bmate/tasks/:id.
   */
  async start(i: { conversationId: number; adminId: number; userId: number; marketplaceId: string; days?: unknown; start_date?: unknown; end_date?: unknown; deferQueue?: boolean }): Promise<{ task_id: number; status: 'queued' | 'planned'; period: { from: string; to: string } }> {
    let per: { from: string; to: string };
    try {
      per = periodOf({ days: i.days, start_date: i.start_date, end_date: i.end_date });
    } catch (err) {
      throw new TaskRefused((err as Error).message);
    }
    const [conv] = await pool.query<RowDataPacket[]>('SELECT user_id, marketplace_id FROM bmate_conversations WHERE id = ? LIMIT 1', [i.conversationId]);
    const c = (conv as RowDataPacket[])[0];
    if (!c || Number(c['user_id']) !== i.userId || String(c['marketplace_id']) !== i.marketplaceId) throw new TaskRefused('That conversation was not found for this account.');
    const range = { start_date: per.from, end_date: per.to };
    const taskId = await bmateTaskService.createTask({
      conversationId: i.conversationId, adminId: i.adminId, userId: i.userId, marketplaceId: i.marketplaceId,
      intent: ANALYSIS_INTENT, title: `Performance analysis ${per.from} to ${per.to}`,
      steps: [
        // Only the campaign read is required; the others are left out (and named) if they fail.
        { kind: 'read', tool: 'account_overview', args: { optional: true } },
        { kind: 'read', tool: 'list_campaigns', args: { ...range, sort_by: 'spend', limit: 50 } },
        { kind: 'read', tool: 'list_keywords', args: { ...range, only_no_sales: true, sort_by: 'spend', limit: 50, optional: true } },
        { kind: 'read', tool: 'list_search_terms', args: { ...range, only_no_sales: true, limit: 50, optional: true } },
        { kind: 'read', tool: 'list_keywords', args: { ...range, sort_by: 'sales', limit: 20, optional: true } },
        { kind: 'read', tool: 'list_search_terms', args: { ...range, only_converting: true, sort_by: 'sales', limit: 20, check_targeting: true, optional: true } },
        { kind: 'compute', tool: ANALYSIS_INTENT, args: { from: per.from, to: per.to } },
      ],
    });
    // deferQueue: the chat queues it once its reply is stored (if that never happens, the
    // stalled-task sweep queues the planned task).
    const queued = i.deferQueue ? false : await bmateTaskService.enqueue(taskId, i.userId);
    logger.info(`bmate-task: analysis task=${taskId} ${per.from}..${per.to} admin=${i.adminId} user=${i.userId} queued=${queued}${i.deferQueue ? ' (after the reply)' : ''}`);
    return { task_id: taskId, status: queued ? 'queued' : 'planned', period: per };
  },
};
