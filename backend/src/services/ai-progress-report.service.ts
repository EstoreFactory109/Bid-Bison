/**
 * ai-progress-report.service.ts
 *
 * The AI progress report: for every account and marketplace the AI manages (the AI Health
 * selection), plus any account whose AI changed bids inside the window, what the AI did and
 * what came of it. Main part: each AI bid change with the reason it was made and the effect
 * measured afterwards. Also the summary (checks, raises/cuts/holds, rollbacks, comparison
 * group, harvesting, before/after KPIs, impact against untouched keywords), harvesting results,
 * a weekly trend, and the engine changes (config/ai-engine-changelog.ts) dated in the window.
 *
 * `build()` returns data, `renderPdf()` the PDF. Used by scripts/ai-progress-report.ts (full
 * history) and the weekly team email (email-sequence job `ai-weekly-progress`).
 *
 * Read-only. Every account is read on its own: one that fails is listed with its error and
 * never stops the report. Every figure comes from a stored row; nothing is estimated.
 */

import type { Pool, RowDataPacket } from 'mysql2/promise';
import { pool as mainPool } from '../config/db.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';
import { aiManagedUsers, aiMarketsOf } from './ai-health.service.js';
import { aiImpactService, type Impact } from './ai-impact.service.js';
import { adTotals, autopilotInsightsService } from './autopilot-insights.service.js';
import { changeEffectService, type ChangeEffect } from './change-effect.service.js';
import type { ChangeEventRow } from '../repositories/change-event.repository.js';
import { AI_ENGINE_CHANGELOG, engineChangesBetween, type EngineChange } from '../config/ai-engine-changelog.js';
import { ROLLBACK_PREFIX } from '../utils/ai-raise.util.js';
import { TARGETING_REPORT } from '../utils/targeting-report.util.js';
import { targetLabel } from '../utils/target-label.util.js';
import { currencySymbolFor, getMarketplaceById } from '../utils/marketplace.data.js';
import { addDays, nowSec, todayYmd, ymd } from '../utils/time.util.js';
import { chunk, round1, round2 } from '../utils/number.util.js';
import {
  BIDBISON_LOGO, dataLayout, makeCurrencyFmt, metricCard, metricLayout, renderPdfDoc, sectionTitle, td, th,
} from './weekly-report-pdf.service.js';
import { sendAiProgressReport, teamRecipients } from './mail.service.js';

// ─── types ────────────────────────────────────────────────────────────────────

export type EffectVerdict = 'worked' | 'flat' | 'worse' | 'measuring' | 'not_judged';

export interface Kpi { spend: number; sales: number; orders: number; acos: number | null }

export interface DecisionLine {
  date: string;
  ad_type: 'SP' | 'SB' | 'SD';
  keyword: string;
  match_type: string | null;
  campaign: string;
  old_bid: number;
  new_bid: number;
  direction: 'raise' | 'lower';
  rollback: boolean;
  /** Spend of this keyword over the whole window; how the shown lines are picked. */
  spend_in_window: number;
  /** Why: the AI's recorded reason, else the strategy tier's change line. */
  why: string;
  rule: string | null;
  effect: {
    verdict: EffectVerdict;
    /** ai_check = the verdict the AI recorded (judged against peers); measured = before/after read now. */
    source: 'ai_check' | 'measured' | null;
    text: string;
    before: { spend: number; sales: number; acos: number | null } | null;
    after: { spend: number; sales: number; acos: number | null; days: number } | null;
  };
}

export interface HarvestLine { date: string; label: string; campaign: string; effect: string }

export interface WeekRow {
  week_start: string;
  week_end: string;
  changes: number;
  raised: number;
  lowered: number;
  worked: number;
  flat: number;
  worse: number;
  spend: number;
  sales: number;
  acos: number | null;
  engine_changes: string[];
}

export interface Counted { reason: string; n: number }

export interface AccountProgress {
  user_id: number;
  name: string;
  marketplace_id: string;
  marketplace: string;
  currency: string;
  /** In the AI Health selection today (false = included only for changes in the window). */
  managed_today: boolean;
  /** Set when the account could not be read; every other section is then empty. */
  error: string | null;
  summary: {
    checks: number;
    keywords_watched: number;
    changes: number;
    keywords_changed: number;
    raised: number;
    lowered: number;
    held: number;
    rollbacks: number;
    holdout: number;
    terms_blocked: number;
    keywords_added: number;
    keyword_sales_since: number;
    wasted_spend_stopped: number;
  };
  verdicts: { worked: number; flat: number; worse: number; too_few: number; measuring: number; not_judged: number };
  /**
   * Verdicts that LANDED inside the window (bid_outcomes.created_at), on changes made before it:
   * a change is judged 7+ days later, so `verdicts` (changes made in the window) is mostly
   * "still measuring" in a weekly report. Too-few-clicks verdicts are left out.
   */
  judged: JudgedSplit;
  reasons: { raised: Counted[]; lowered: Counted[]; held: Counted[] };
  kpis: { current: Kpi; previous: Kpi };
  impact: Impact | null;
  decisions: { shown: DecisionLine[]; more: number };
  harvest: { blocked: HarvestLine[]; added: HarvestLine[] };
  weeks: WeekRow[];
}

export interface VerdictCount { worked: number; flat: number; worse: number }
export interface JudgedSplit { lowered: VerdictCount; raised: VerdictCount }

const noVerdicts = (): VerdictCount => ({ worked: 0, flat: 0, worse: 0 });
const noJudged = (): JudgedSplit => ({ lowered: noVerdicts(), raised: noVerdicts() });

/** Verdict rows (direction, verdict, n) into the lowered / raised split. */
export function judgedSplit(rows: Record<string, unknown>[]): JudgedSplit {
  const out = noJudged();
  for (const r of rows) {
    const side = r['direction'] === 'raise' ? out.raised : r['direction'] === 'lower' ? out.lowered : null;
    const v = String(r['verdict'] ?? '');
    if (side && (v === 'worked' || v === 'flat' || v === 'worse')) side[v] += Number(r['n']) || 0;
  }
  return out;
}

export interface ProgressReport {
  from: string;
  to: string;
  generated_at: number;
  engine_changes: EngineChange[];
  accounts: AccountProgress[];
  totals: {
    accounts: number;
    failed: number;
    changes: number;
    raised: number;
    lowered: number;
    worked: number;
    flat: number;
    worse: number;
    /** Verdicts that landed in the window, on earlier changes (see AccountProgress.judged). */
    judged: JudgedSplit;
    /** One line per account where the AI's changes did more harm than good. */
    hurt: string[];
  };
}

export interface BuildOptions {
  from: string;
  to: string;
  userIds?: number[];
  /** Decision lines shown in full per account (the rest are counted). Default 40. */
  topN?: number;
}

// ─── constants and small helpers ──────────────────────────────────────────────

const CONCURRENCY = 4;
const DEFAULT_TOP_N = 40;
const HARVEST_LINES = 15;
/** Fewer than this many days of data after a change and no verdict = still measuring. */
const MEASURING_DAYS = 7;
const AUTO_SOURCES = `source IN ('rule','autopilot','harvest','stock_guard')`;
const AD_NAME: Record<string, 'SP' | 'SB' | 'SD'> = {
  SPONSORED_PRODUCTS: 'SP', SPONSORED_BRANDS: 'SB', SPONSORED_DISPLAY: 'SD', SP: 'SP', SB: 'SB', SD: 'SD',
};
export const IMPACT_CAVEAT =
  'Other things also move ACoS (seasonality, prices, stock, competitors, the seller\'s own changes), so before/after figures are not proof on their own; the impact figures compare with keywords the AI did not change over the same days.';

type Q = [RowDataPacket[]];
const none = [[]] as unknown as Q;
const daySec = (d: string): number => Math.floor(Date.parse(`${d}T00:00:00Z`) / 1000);
const kpiOf = (t: { spend: number; sales: number; orders: number }): Kpi => ({
  spend: round2(t.spend), sales: round2(t.sales), orders: Math.round(t.orders),
  acos: t.sales > 0 ? round1((t.spend / t.sales) * 100) : null,
});
const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const isTransient = (err: unknown): boolean =>
  /ETIMEDOUT|ECONNRESET|PROTOCOL_CONNECTION_LOST|EPIPE|ER_CON_COUNT_ERROR/.test(`${(err as { code?: string })?.code ?? ''} ${errText(err)}`);

/** Retries a transient connection failure twice (remote DB from a laptop times out now and then). */
async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= tries || !isTransient(err)) throw err;
      await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
}

/** Runs `fn` over `items`, `limit` at a time. */
async function eachLimited<T>(items: T[], limit: number, fn: (t: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** Reasons with their numbers taken out, so "20 clicks" and "31 clicks" count as one. */
export function groupReasons(rows: Array<{ reason: string; n: number }>, max = 8): Counted[] {
  const by = new Map<string, number>();
  for (const r of rows) {
    const key = String(r.reason ?? '').replace(/[$£€¥₹]?\d+(?:[.,]\d+)?%?/g, 'N').replace(/\s+/g, ' ').trim().slice(0, 160) || 'No reason recorded';
    by.set(key, (by.get(key) ?? 0) + Number(r.n || 0));
  }
  return [...by.entries()].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n).slice(0, max);
}

/** Monday-start weeks covering [from, to], clipped to the window. */
export function weeksOf(from: string, to: string): Array<{ start: string; end: string }> {
  const dow = (new Date(`${from}T00:00:00Z`).getUTCDay() + 6) % 7;
  const out: Array<{ start: string; end: string }> = [];
  for (let s = addDays(from, -dow); s <= to; s = addDays(s, 7)) {
    const e = addDays(s, 6);
    out.push({ start: s < from ? from : s, end: e > to ? to : e });
  }
  return out;
}

const verdictWord: Record<EffectVerdict, string> = {
  worked: 'Worked', flat: 'No real change', worse: 'Made it worse', measuring: 'Still measuring', not_judged: 'Not judged',
};

// ─── per account ──────────────────────────────────────────────────────────────

interface LogRow {
  id: number; d: string; ad: 'SP' | 'SB' | 'SD'; campaignId: string; campaign: string; keywordId: string;
  keyword: string; match: string | null; oldBid: number; newBid: number; text: string; ruleId: number | null;
}

async function loadLogs(tp: Pool, mkt: string, aiIds: number[], from: string, to: string): Promise<LogRow[]> {
  if (!aiIds.length) return [];
  const [rows] = await tp.query<RowDataPacket[]>(
    `SELECT id, DATE_FORMAT(date, '%Y-%m-%d') AS d, advertising_type, campaign_id, campaign_name, keyword_id,
            COALESCE(NULLIF(keyword_text, ''), target_text) AS keyword, match_type, old_bid, new_bid,
            display_change_text, rule_id
       FROM adv_applied_rule_logs
      WHERE marketplace_id = ? AND rule_type = 'bid' AND status = 'success'
        AND master_rule_id IN (${aiIds.map(() => '?').join(',')})
        AND date BETWEEN ? AND ? AND keyword_id IS NOT NULL AND keyword_id <> ''
      ORDER BY date ASC, id ASC`,
    [mkt, ...aiIds, from, to],
  );
  const out: LogRow[] = [];
  for (const r of rows) {
    const oldBid = Number(r['old_bid']);
    const newBid = Number(r['new_bid']);
    if (!Number.isFinite(oldBid) || !Number.isFinite(newBid) || oldBid === newBid) continue;
    out.push({
      id: Number(r['id']), d: String(r['d']), ad: AD_NAME[String(r['advertising_type'] ?? 'SP')] ?? 'SP',
      campaignId: String(r['campaign_id'] ?? ''), campaign: String(r['campaign_name'] ?? r['campaign_id'] ?? ''),
      keywordId: String(r['keyword_id']), keyword: String(r['keyword'] ?? ''), match: r['match_type'] ? String(r['match_type']) : null,
      oldBid, newBid, text: String(r['display_change_text'] ?? ''), ruleId: r['rule_id'] != null ? Number(r['rule_id']) : null,
    });
  }
  return out;
}

/** Window spend per keyword id, per ad type: ranks the decision lines. */
async function spendByKeyword(tp: Pool, mkt: string, logs: LogRow[], from: string, to: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const ad of ['SP', 'SB', 'SD'] as const) {
    const ids = [...new Set(logs.filter((l) => l.ad === ad).map((l) => l.keywordId))];
    const t = TARGETING_REPORT[ad];
    for (const part of chunk(ids, 500)) {
      const [rows] = await tp.query<RowDataPacket[]>(
        `SELECT ${t.id} AS id, SUM(cost) AS spend FROM ${t.table}
          WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND ${t.id} IN (${part.map(() => '?').join(',')})
          GROUP BY ${t.id}`,
        [mkt, from, to, ...part],
      ).catch(() => none);
      for (const r of rows) out.set(`${ad}|${String(r['id'])}`, Number(r['spend']) || 0);
    }
  }
  return out;
}

/** Keyword text, or the target in plain words; the AI check's label when the log has only an id. */
function keywordName(l: LogRow, labels: Map<string, string>): string {
  const raw = l.keyword && l.keyword !== l.keywordId ? l.keyword : labels.get(l.keywordId) ?? l.keywordId;
  return targetLabel(raw);
}

function stat(s: { spend: number; sales: number; acos: number | null } | null | undefined) {
  return s ? { spend: round2(s.spend), sales: round2(s.sales), acos: s.acos } : null;
}

async function buildAccount(
  u: { id: number; name: string; dbName: string; managed: boolean }, mkt: string, o: Required<Pick<BuildOptions, 'from' | 'to' | 'topN'>>,
): Promise<AccountProgress> {
  const { from, to, topN } = o;
  const tp = getTenantPool(u.dbName);
  const fromSec = daySec(from);
  const toSec = daySec(addDays(to, 1));
  const days = Math.round((toSec - fromSec) / 86_400);

  const [masters] = await tp.query<RowDataPacket[]>(
    `SELECT id FROM master_rule_data WHERE rule_mode = 'AI_STRATEGY'`,
  );
  const aiIds = masters.map((m) => Number(m['id']));
  const logs = await loadLogs(tp, mkt, aiIds, from, to);

  const ruleIds = [...new Set(logs.map((l) => l.ruleId).filter((x): x is number => x != null))];
  const [ruleRows, decisionRows, heldRows, outcomeRows, checkRows, holdoutRows, spend, outcomes, current, previous, impact, judgedRows] = await Promise.all([
    ruleIds.length
      ? tp.query<RowDataPacket[]>(`SELECT id, rule_name FROM rule_management WHERE id IN (${ruleIds.map(() => '?').join(',')})`, ruleIds).catch(() => none)
      : Promise.resolve(none),
    tp.query<RowDataPacket[]>(
      `SELECT entity_id, entity_label, created_at, reason FROM bid_decisions
        WHERE marketplace_id = ? AND action IN ('raise','lower') AND created_at >= ? AND created_at < ?`,
      [mkt, fromSec, toSec]).catch(() => none),
    tp.query<RowDataPacket[]>(
      `SELECT reason, COUNT(*) AS n FROM bid_decisions
        WHERE marketplace_id = ? AND action = 'held' AND created_at >= ? AND created_at < ? GROUP BY reason`,
      [mkt, fromSec, toSec]).catch(() => none),
    tp.query<RowDataPacket[]>(
      `SELECT entity_id, changed_on, verdict, reason, acos_before, acos_after,
              (verdict = 'flat' AND reason LIKE 'Only % clicks in %') AS too_few
         FROM bid_outcomes WHERE marketplace_id = ? AND changed_on BETWEEN ? AND ?`,
      [mkt, from, to]).catch(() => none),
    tp.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS n, MAX(seen) AS seen FROM ai_check_runs
        WHERE marketplace_id = ? AND status = 'done' AND created_at >= ? AND created_at < ?`,
      [mkt, fromSec, toSec]).catch(() => none),
    tp.query<RowDataPacket[]>(
      `SELECT MAX(holdout) AS holdout, SUM(held) AS held FROM ai_check_runs
        WHERE marketplace_id = ? AND status = 'done' AND created_at >= ? AND created_at < ?`,
      [mkt, fromSec, toSec]).catch(() => none),
    spendByKeyword(tp, mkt, logs, from, to),
    autopilotInsightsService.outcomes(u.dbName, mkt, { from: fromSec, to: toSec, performance: false }).catch(() => null),
    adTotals(u.dbName, mkt, from, to),
    adTotals(u.dbName, mkt, addDays(from, -days), addDays(from, -1)),
    aiImpactService.impact(u.dbName, mkt).catch(() => null),
    tp.query<RowDataPacket[]>(
      `SELECT direction, verdict, COUNT(*) AS n FROM bid_outcomes
        WHERE marketplace_id = ? AND created_at >= ? AND created_at < ?
          AND NOT (verdict = 'flat' AND reason LIKE 'Only % clicks in %')
        GROUP BY direction, verdict`,
      [mkt, fromSec, toSec]).catch(() => none),
  ]);

  const ruleName = new Map(ruleRows[0].map((r) => [Number(r['id']), String(r['rule_name'] ?? '')]));
  const reasonOf = new Map<string, string>();
  const labelOf = new Map<string, string>();
  for (const r of decisionRows[0]) {
    if (r['entity_label']) labelOf.set(String(r['entity_id']), String(r['entity_label']));
    reasonOf.set(`${String(r['entity_id'])}|${ymd(new Date(Number(r['created_at']) * 1000))}`, String(r['reason'] ?? ''));
  }
  const outcomeOf = new Map<string, RowDataPacket>();
  for (const r of outcomeRows[0]) outcomeOf.set(`${String(r['entity_id'])}|${String(r['changed_on'])}`, r);

  // Effect per change: the AI's recorded verdict, else still measuring / not judged.
  const dataEnd = addDays(todayYmd(), -1);
  const verdictOf = (l: LogRow): EffectVerdict => {
    const v = outcomeOf.get(`${l.keywordId}|${l.d}`);
    if (v) return String(v['verdict']) as EffectVerdict;
    return addDays(l.d, MEASURING_DAYS) > dataEnd ? 'measuring' : 'not_judged';
  };
  const verdicts = { worked: 0, flat: 0, worse: 0, too_few: 0, measuring: 0, not_judged: 0 };
  for (const l of logs) {
    const v = outcomeOf.get(`${l.keywordId}|${l.d}`);
    if (v && Number(v['too_few'])) verdicts.too_few++;
    else verdicts[verdictOf(l)]++;
  }

  // Reasons for raises and cuts, by strategy tier (the rule that fired).
  const tierCount = (dir: 'raise' | 'lower'): Counted[] => groupReasons(
    logs.filter((l) => (l.newBid > l.oldBid ? 'raise' : 'lower') === dir)
      .map((l) => ({ reason: l.text.startsWith(ROLLBACK_PREFIX) ? 'Rollback of an earlier change judged worse' : (l.ruleId != null && ruleName.get(l.ruleId)) || l.text.replace(/:.*$/, ''), n: 1 })),
  );

  // The decision lines: biggest spenders first, each change of a keyword in date order.
  const nextOf = new Map<number, number | null>();
  const byKw = new Map<string, LogRow[]>();
  for (const l of logs) byKw.set(`${l.ad}|${l.keywordId}`, [...(byKw.get(`${l.ad}|${l.keywordId}`) ?? []), l]);
  for (const list of byKw.values()) list.forEach((l, i) => nextOf.set(l.id, list[i + 1] ? daySec(list[i + 1]!.d) + 43_200 : null));
  const ranked = [...logs].sort((a, b) =>
    (spend.get(`${b.ad}|${b.keywordId}`) ?? 0) - (spend.get(`${a.ad}|${a.keywordId}`) ?? 0) || a.keywordId.localeCompare(b.keywordId) || a.d.localeCompare(b.d));
  const shownLogs = ranked.slice(0, topN);
  const asEvent = (l: LogRow): ChangeEventRow => ({
    id: l.id, marketplace_id: mkt, ad_type: l.ad, entity_type: 'keyword', entity_id: l.keywordId, entity_label: l.keyword,
    match_type: l.match, campaign_id: l.campaignId, campaign_name: l.campaign, ad_group_id: null, ad_group_name: null,
    field: 'bid', old_value: String(l.oldBid), new_value: String(l.newBid), source: 'rule', source_id: null, source_name: null,
    status: 'done', undo_of_id: null, undone_by_id: null, undone_at: null, created_at: daySec(l.d) + 43_200,
  });
  const effects: Map<number, ChangeEffect | null> = shownLogs.length
    ? await changeEffectService.effectsFor(u.dbName, mkt, shownLogs.map(asEvent), nextOf).catch(() => new Map())
    : new Map();
  const shown: DecisionLine[] = shownLogs.map((l) => {
    const rec = outcomeOf.get(`${l.keywordId}|${l.d}`);
    const eff = effects.get(l.id) ?? null;
    const verdict: EffectVerdict = rec ? (String(rec['verdict']) as EffectVerdict)
      : eff?.verdict && eff.verdict !== 'measuring' && !eff.too_soon && (eff.days >= MEASURING_DAYS) ? eff.verdict as EffectVerdict
        : verdictOf(l);
    const text = rec ? String(rec['reason'] ?? '') : eff?.reason ?? (verdict === 'measuring' ? 'Too few days of data since the change.' : 'No verdict recorded for this change.');
    return {
      date: l.d, ad_type: l.ad, keyword: keywordName(l, labelOf), match_type: l.match, campaign: l.campaign,
      old_bid: l.oldBid, new_bid: l.newBid, direction: l.newBid > l.oldBid ? 'raise' : 'lower',
      rollback: l.text.startsWith(ROLLBACK_PREFIX), spend_in_window: round2(spend.get(`${l.ad}|${l.keywordId}`) ?? 0),
      why: reasonOf.get(`${l.keywordId}|${l.d}`) || l.text || 'No reason recorded',
      rule: l.ruleId != null ? ruleName.get(l.ruleId) ?? null : null,
      effect: {
        verdict, source: rec ? 'ai_check' : eff && !eff.too_soon ? 'measured' : null, text,
        before: stat(eff?.before), after: eff?.after ? { ...stat(eff.after)!, days: eff.days } : null,
      },
    };
  });

  // Harvesting: what Autopilot / rules blocked and added in the window, with the effect.
  const [harvestRows] = await tp.query<RowDataPacket[]>(
    `SELECT * FROM change_events
      WHERE marketplace_id = ? AND field = 'created' AND ${AUTO_SOURCES}
        AND entity_type IN ('keyword','target','negative_keyword','negative_target')
        AND created_at >= ? AND created_at < ?
      ORDER BY created_at DESC LIMIT 400`,
    [mkt, fromSec, toSec],
  ).catch(() => none);
  const hv = harvestRows as unknown as ChangeEventRow[];
  const blockedRows = hv.filter((r) => r.entity_type.startsWith('negative')).slice(0, HARVEST_LINES);
  const addedRows = hv.filter((r) => !r.entity_type.startsWith('negative')).slice(0, HARVEST_LINES);
  const hEffects: Map<number, ChangeEffect | null> = blockedRows.length + addedRows.length
    ? await changeEffectService.effectsFor(u.dbName, mkt, [...blockedRows, ...addedRows]).catch(() => new Map())
    : new Map();
  const $ = makeCurrencyFmt(currencySymbolFor(mkt), getMarketplaceById(mkt)?.currency_code ?? 'USD');
  const harvestLine = (r: ChangeEventRow): HarvestLine => {
    const e = hEffects.get(r.id);
    const effect = !e ? 'Not measured'
      : e.kind === 'blocked' ? `Cost ${$(e.before?.spend ?? 0)} with ${$(e.before?.sales ?? 0)} sales in the 30 days before`
        : e.too_soon || !e.after ? 'Too soon to tell'
          : `${$(e.after.sales)} sales, ${$(e.after.spend)} spend in ${e.days} days since`;
    return { date: ymd(new Date(r.created_at * 1000)), label: String(r.entity_label ?? r.entity_id ?? ''), campaign: String(r.campaign_name ?? r.campaign_id ?? ''), effect };
  };

  // Weekly trend.
  const changesIn = new Map<string, string[]>();
  for (const e of engineChangesBetween(from, to)) {
    const wk = weeksOf(from, to).find((w) => e.date >= w.start && e.date <= w.end);
    if (wk) changesIn.set(wk.start, [...(changesIn.get(wk.start) ?? []), e.title]);
  }
  const weeks: WeekRow[] = [];
  for (const w of weeksOf(from, to)) {
    const inWeek = logs.filter((l) => l.d >= w.start && l.d <= w.end);
    const v = outcomeRows[0].filter((r) => String(r['changed_on']) >= w.start && String(r['changed_on']) <= w.end);
    const t = await adTotals(u.dbName, mkt, w.start, w.end);
    weeks.push({
      week_start: w.start, week_end: w.end, changes: inWeek.length,
      raised: inWeek.filter((l) => l.newBid > l.oldBid).length, lowered: inWeek.filter((l) => l.newBid < l.oldBid).length,
      worked: v.filter((r) => r['verdict'] === 'worked').length,
      flat: v.filter((r) => r['verdict'] === 'flat').length,
      worse: v.filter((r) => r['verdict'] === 'worse').length,
      spend: round2(t.spend), sales: round2(t.sales), acos: kpiOf(t).acos, engine_changes: changesIn.get(w.start) ?? [],
    });
  }

  const check = checkRows[0][0] ?? {};
  const hold = holdoutRows[0][0] ?? {};
  return {
    user_id: u.id, name: u.name, marketplace_id: mkt, marketplace: getMarketplaceById(mkt)?.name ?? mkt,
    currency: currencySymbolFor(mkt), managed_today: u.managed, error: null,
    summary: {
      checks: Number(check['n']) || 0,
      keywords_watched: Number(check['seen']) || 0,
      changes: logs.length,
      keywords_changed: byKw.size,
      raised: logs.filter((l) => l.newBid > l.oldBid).length,
      lowered: logs.filter((l) => l.newBid < l.oldBid).length,
      held: Number(hold['held']) || heldRows[0].reduce((s, r) => s + (Number(r['n']) || 0), 0),
      rollbacks: logs.filter((l) => l.text.startsWith(ROLLBACK_PREFIX)).length,
      holdout: Number(hold['holdout']) || 0,
      terms_blocked: outcomes?.wasted_spend_stopped.terms ?? 0,
      keywords_added: outcomes?.keywords_found.count ?? 0,
      keyword_sales_since: outcomes?.keywords_found.sales_since ?? 0,
      wasted_spend_stopped: outcomes?.wasted_spend_stopped.amount ?? 0,
    },
    verdicts,
    judged: judgedSplit(judgedRows[0]),
    reasons: {
      raised: tierCount('raise'),
      lowered: tierCount('lower'),
      held: groupReasons(heldRows[0].map((r) => ({ reason: String(r['reason'] ?? ''), n: Number(r['n']) || 0 }))),
    },
    kpis: { current: kpiOf(current), previous: kpiOf(previous) },
    impact,
    decisions: { shown, more: Math.max(0, logs.length - shown.length) },
    harvest: { blocked: blockedRows.map(harvestLine), added: addedRows.map(harvestLine) },
    weeks,
  };
}

function failedAccount(u: { id: number; name: string; managed: boolean }, mkt: string, error: string): AccountProgress {
  const kpi: Kpi = { spend: 0, sales: 0, orders: 0, acos: null };
  return {
    user_id: u.id, name: u.name, marketplace_id: mkt, marketplace: getMarketplaceById(mkt)?.name ?? (mkt || 'Unknown'),
    currency: currencySymbolFor(mkt), managed_today: u.managed, error: error.slice(0, 300),
    summary: { checks: 0, keywords_watched: 0, changes: 0, keywords_changed: 0, raised: 0, lowered: 0, held: 0, rollbacks: 0, holdout: 0, terms_blocked: 0, keywords_added: 0, keyword_sales_since: 0, wasted_spend_stopped: 0 },
    verdicts: { worked: 0, flat: 0, worse: 0, too_few: 0, measuring: 0, not_judged: 0 },
    judged: noJudged(),
    reasons: { raised: [], lowered: [], held: [] }, kpis: { current: kpi, previous: kpi }, impact: null,
    decisions: { shown: [], more: 0 }, harvest: { blocked: [], added: [] }, weeks: [],
  };
}

/** Marketplaces where the AI changed bids or ran a check inside the window. */
async function activeMarkets(tp: Pool, from: string, to: string): Promise<string[]> {
  const [logs, checks] = await Promise.all([
    tp.query<RowDataPacket[]>(
      `SELECT DISTINCT marketplace_id FROM adv_applied_rule_logs
        WHERE rule_type = 'bid' AND status = 'success' AND date BETWEEN ? AND ?
          AND master_rule_id IN (SELECT id FROM master_rule_data WHERE rule_mode = 'AI_STRATEGY')`,
      [from, to]).catch(() => none),
    tp.query<RowDataPacket[]>(
      `SELECT DISTINCT marketplace_id FROM ai_check_runs WHERE created_at >= ? AND created_at < ?`,
      [daySec(from), daySec(addDays(to, 1))]).catch(() => none),
  ]);
  return [...logs[0], ...checks[0]].map((r) => String(r['marketplace_id'] ?? '')).filter(Boolean);
}

/** One line for each account where the AI's changes did more harm than good. */
export function hurtLines(accounts: AccountProgress[]): string[] {
  const out: string[] = [];
  for (const a of accounts) {
    if (a.error) continue;
    const parts: string[] = [];
    if (a.impact?.lowered?.verdict === 'hurt') parts.push('lowering bids hurt against the comparison group');
    if (a.impact?.raised?.verdict === 'hurt') parts.push('raising bids hurt against the comparison group');
    if (a.verdicts.worse > a.verdicts.worked && a.verdicts.worse >= 5) parts.push(`${a.verdicts.worse} changes made it worse vs ${a.verdicts.worked} that worked`);
    if (parts.length) out.push(`${a.name || `User ${a.user_id}`} (${a.marketplace}): ${parts.join('; ')}`);
  }
  return out;
}

// ─── service ──────────────────────────────────────────────────────────────────

export const aiProgressReportService = {
  async build(opts: BuildOptions): Promise<ProgressReport> {
    const o = { from: opts.from, to: opts.to, topN: opts.topN ?? DEFAULT_TOP_N };
    const managed = await withRetry(() => aiManagedUsers());
    const managedIds = new Set(managed.map((u) => Number(u['id'])));
    // Everyone who could have had AI changes, so an account not managed today still shows its window.
    const [all] = await withRetry(() => mainPool.query<RowDataPacket[]>(
      `SELECT id, name, db_name FROM users
        WHERE deleted_at IS NULL AND user_type IN (3, 4) AND db_name IS NOT NULL AND db_name <> '' AND migration_status = 1
        ORDER BY id`,
    ));
    const users = all
      .filter((u) => !opts.userIds?.length || opts.userIds.includes(Number(u['id'])))
      .map((u) => ({ id: Number(u['id']), name: String(u['name'] ?? '').trim(), dbName: String(u['db_name']), managed: managedIds.has(Number(u['id'])) }));

    const accounts: AccountProgress[] = [];
    await eachLimited(users, CONCURRENCY, async (u) => {
      let markets: string[] = [];
      try {
        const tp = getTenantPool(u.dbName);
        const scoped = u.managed ? (await withRetry(() => aiMarketsOf(tp))).markets : [];
        markets = [...new Set([...scoped, ...await withRetry(() => activeMarkets(tp, o.from, o.to))])];
      } catch (err) {
        if (u.managed) accounts.push(failedAccount(u, '', errText(err)));
        logger.warn(`ai-progress: could not list marketplaces user=${u.id}: ${errText(err)}`);
        return;
      }
      for (const mkt of markets) {
        try {
          accounts.push(await withRetry(() => buildAccount(u, mkt, o)));
        } catch (err) {
          logger.warn(`ai-progress: account failed user=${u.id} mkt=${mkt}: ${errText(err)}`);
          accounts.push(failedAccount(u, mkt, errText(err)));
        }
      }
    });

    accounts.sort((a, b) => b.summary.changes - a.summary.changes || a.user_id - b.user_id || a.marketplace.localeCompare(b.marketplace));
    const ok = accounts.filter((a) => !a.error);
    const sum = (f: (a: AccountProgress) => number): number => ok.reduce((s, a) => s + f(a), 0);
    return {
      from: o.from, to: o.to, generated_at: nowSec(),
      engine_changes: engineChangesBetween(o.from, o.to),
      accounts,
      totals: {
        accounts: ok.length, failed: accounts.length - ok.length,
        changes: sum((a) => a.summary.changes), raised: sum((a) => a.summary.raised), lowered: sum((a) => a.summary.lowered),
        worked: sum((a) => a.verdicts.worked), flat: sum((a) => a.verdicts.flat), worse: sum((a) => a.verdicts.worse),
        judged: {
          lowered: { worked: sum((a) => a.judged.lowered.worked), flat: sum((a) => a.judged.lowered.flat), worse: sum((a) => a.judged.lowered.worse) },
          raised: { worked: sum((a) => a.judged.raised.worked), flat: sum((a) => a.judged.raised.flat), worse: sum((a) => a.judged.raised.worse) },
        },
        hurt: hurtLines(accounts),
      },
    };
  },

  renderPdf(data: ProgressReport): Promise<Buffer> {
    return renderPdfDoc(buildDoc(data));
  },

  /**
   * The weekly team email (email-sequence job `ai-weekly-progress`): the last 7 full days,
   * the PDF attached. No-op without NOTIFY_EMAILS (checked before the report is built).
   */
  async sendWeekly(today = new Date()): Promise<void> {
    if (!teamRecipients().length) return;
    const to = addDays(ymd(today), -1);
    const from = addDays(to, -6);
    const data = await this.build({ from, to });
    const pdf = await this.renderPdf(data);
    await sendAiProgressReport({ from, to, totals: data.totals, engineChanges: data.engine_changes.map((e) => `${e.date}: ${e.title}`), pdf });
    logger.info(`ai-progress: weekly report sent (${data.totals.accounts} accounts, ${data.totals.changes} changes, ${data.totals.failed} failed)`);
  },
};

/** The earliest day the AI did anything: first AI strategy log, AI check or Autopilot plan, across accounts. */
export async function earliestAiDay(): Promise<string | null> {
  const [users] = await mainPool.query<RowDataPacket[]>(
    `SELECT id, db_name FROM users WHERE deleted_at IS NULL AND user_type IN (3, 4) AND db_name IS NOT NULL AND db_name <> '' AND migration_status = 1`,
  );
  let min: string | null = null;
  await eachLimited(users, CONCURRENCY, async (u) => {
    const tp = getTenantPool(String(u['db_name']));
    const q = async (sql: string): Promise<string | null> => {
      const [r] = await withRetry(() => tp.query<RowDataPacket[]>(sql)).catch(() => none);
      return r[0]?.['d'] ? String(r[0]['d']) : null;
    };
    const days = await Promise.all([
      q(`SELECT DATE_FORMAT(MIN(date), '%Y-%m-%d') AS d FROM adv_applied_rule_logs
          WHERE status = 'success' AND master_rule_id IN (SELECT id FROM master_rule_data WHERE rule_mode = 'AI_STRATEGY')`),
      q(`SELECT DATE_FORMAT(FROM_UNIXTIME(MIN(created_at)), '%Y-%m-%d') AS d FROM ai_check_runs`),
      q(`SELECT DATE_FORMAT(FROM_UNIXTIME(MIN(created_at)), '%Y-%m-%d') AS d FROM autopilot_plans`),
    ]);
    for (const d of days) if (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && (!min || d < min)) min = d;
  });
  return min;
}

// ─── PDF ──────────────────────────────────────────────────────────────────────

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The bundled Roboto has no arrow glyph: stored reasons say "a → b", printed as "a to b". */
const plain = (text: string): string => text.replace(/\s*→\s*/g, ' to ').replace(/\s*—\s*/g, ', ');
/** A table cell with the same clean-up (stored names can carry old em dashes). */
const cell = (text: string, align: 'left' | 'right' = 'right'): any => td(plain(text), align);
const small = (text: string, extra: Record<string, unknown> = {}): any => ({ text: plain(text), fontSize: 7, color: '#1E293B', ...extra });
const note = (text: string): any => ({ text: plain(text), fontSize: 7.5, color: '#64748B', italics: true, margin: [0, 2, 0, 6] });
const pct = (n: number | null): string => (n == null ? 'n/a' : `${n}%`);
const pts = (n: number | null): string => (n == null ? 'n/a' : `${n > 0 ? '+' : ''}${n}`);
const verdictColor: Record<EffectVerdict, string> = { worked: '#166534', flat: '#475569', worse: '#991B1B', measuring: '#B45309', not_judged: '#94A3B8' };

function table(headers: string[], rows: any[][], widths: any[]): any {
  return { table: { headerRows: 1, widths, body: [headers.map(th), ...rows], dontBreakRows: true }, layout: dataLayout, margin: [0, 0, 0, 8] };
}

function impactBlock(a: AccountProgress): any[] {
  const i = a.impact;
  if (!i || (!i.lowered && !i.raised)) return [note(i?.note ?? 'Impact not measured yet.')];
  const row = (label: string, d: Impact['lowered']): any[] => d
    ? [cell(label, 'left'), cell(String(d.changes)), cell(`${pct(d.ai.acos_before)} > ${pct(d.ai.acos_after)}`), cell(`${pct(d.comparison.acos_before)} > ${pct(d.comparison.acos_after)}`), cell(pts(d.effect.acos_pts)), cell(pts(d.effect.sales_pts)), cell(d.verdict.replace(/_/g, ' '), 'left')]
    : [cell(label, 'left'), cell('0'), cell('n/a'), cell('n/a'), cell('n/a'), cell('n/a'), cell('not enough data', 'left')];
  return [
    table(['Bids', 'Changes', 'AI keywords ACoS', 'Comparison ACoS', 'ACoS pts', 'Sales pts', 'Verdict'],
      [row('Lowered', i.lowered), row('Raised', i.raised)], ['*', 45, 80, 80, 45, 45, 70]),
    note(`Comparison: ${i.comparison === 'holdout' ? `the comparison group (${i.holdout_pct}% of keywords left unchanged on purpose)` : i.comparison === 'untouched' ? 'untouched keywords in the same campaigns (weaker: it favours cuts and penalises raises)' : 'none yet'}. Changes of the last 120 days with 14 full days after. ${i.note}`),
  ];
}

function accountSection(a: AccountProgress, first: boolean): any[] {
  const $ = makeCurrencyFmt(a.currency, getMarketplaceById(a.marketplace_id)?.currency_code ?? 'USD');
  const head: any[] = [
    { text: `${a.name || `User ${a.user_id}`}, ${a.marketplace}`, fontSize: 14, bold: true, color: '#0F1923', pageBreak: first ? undefined : 'before' },
    { text: `User #${a.user_id}${a.managed_today ? '' : ' (not managed by the AI today; included for changes in this period)'}`, fontSize: 8, color: '#64748B', margin: [0, 2, 0, 6] },
  ];
  if (a.error) return [...head, { text: `Could not be read: ${a.error}`, fontSize: 9, color: '#991B1B' }];
  const s = a.summary;
  const card = (label: string, value: string, sub = ''): any => metricCard(label, value, { text: sub, color: '#64748B' });
  const cur = a.kpis.current, prev = a.kpis.previous;
  return [
    ...head,
    {
      table: {
        widths: ['*', '*', '*', '*'],
        body: [
          [card('AI CHECKS', String(s.checks), `${s.keywords_watched} keywords watched`), card('BID CHANGES', String(s.changes), `${s.raised} raised, ${s.lowered} lowered`),
            card('HELD BACK', String(s.held), `${s.rollbacks} rollbacks`), card('COMPARISON GROUP', String(s.holdout), 'would-be changes held back (largest check)')],
          [card('TERMS BLOCKED', String(s.terms_blocked), `${$(s.wasted_spend_stopped)} wasted spend stopped`), card('KEYWORDS ADDED', String(s.keywords_added), `${$(s.keyword_sales_since)} sales since`),
            card('VERDICTS', `${a.verdicts.worked} / ${a.verdicts.flat} / ${a.verdicts.worse}`, 'worked / no change / worse'), card('NOT JUDGED YET', String(a.verdicts.measuring + a.verdicts.not_judged + a.verdicts.too_few), `${a.verdicts.too_few} too few clicks`)],
        ],
      },
      layout: metricLayout, margin: [0, 0, 0, 6],
    },
    ...sectionTitle('Before and after (whole account, all ads)'),
    table(['Period', 'Spend', 'Sales', 'Orders', 'ACoS'], [
      [cell('Equal period before', 'left'), cell($(prev.spend)), cell($(prev.sales)), cell(String(prev.orders)), cell(pct(prev.acos))],
      [cell('This period', 'left'), cell($(cur.spend)), cell($(cur.sales)), cell(String(cur.orders)), cell(pct(cur.acos))],
    ], ['*', 70, 70, 50, 50]),
    ...sectionTitle('Impact of the AI\'s bid changes'),
    ...impactBlock(a),
    note(IMPACT_CAVEAT),
    ...sectionTitle('Why bids were changed or held'),
    table(['Raised by', 'Times', 'Lowered by', 'Times'],
      Array.from({ length: Math.max(1, a.reasons.raised.length, a.reasons.lowered.length) }, (_, i) => [
        cell(a.reasons.raised[i]?.reason ?? (i ? '' : 'None'), 'left'), cell(a.reasons.raised[i] ? String(a.reasons.raised[i]!.n) : ''),
        cell(a.reasons.lowered[i]?.reason ?? (i ? '' : 'None'), 'left'), cell(a.reasons.lowered[i] ? String(a.reasons.lowered[i]!.n) : ''),
      ]), ['*', 35, '*', 35]),
    ...(a.reasons.held.length
      ? [table(['Held back because', 'Times'], a.reasons.held.map((r) => [cell(r.reason, 'left'), cell(String(r.n))]), ['*', 40])]
      : []),
    ...sectionTitle(`Bid changes with reasons and effects${a.decisions.more ? ` (top ${a.decisions.shown.length} by spend)` : ''}`),
    ...(a.decisions.shown.length
      ? [table(['Date', 'Keyword / target', 'Campaign', 'Bid', 'Why', 'Effect'], a.decisions.shown.map((d) => [
        small(d.date), small(`${d.keyword}${d.match_type && /^(exact|phrase|broad)$/i.test(d.match_type) ? ` (${d.match_type.toLowerCase()})` : ''}, ${d.ad_type}`),
        small(d.campaign), small(`${$(d.old_bid)} > ${$(d.new_bid)}${d.rollback ? ' rollback' : ''}`),
        small(d.why.slice(0, 260)),
        { stack: [
          small(verdictWord[d.effect.verdict], { bold: true, color: verdictColor[d.effect.verdict] }),
          small(d.effect.text.slice(0, 200), { color: '#475569' }),
          ...(d.effect.before && d.effect.after
            ? [small(`Before 14d: ${$(d.effect.before.spend)} spend, ${$(d.effect.before.sales)} sales, ACoS ${pct(d.effect.before.acos)}. After ${d.effect.after.days}d: ${$(d.effect.after.spend)}, ${$(d.effect.after.sales)}, ACoS ${pct(d.effect.after.acos)}.`, { color: '#64748B' })]
            : []),
        ] },
      ]), [42, 80, 75, 50, '*', 130])]
      : [note('No AI bid changes in this period.')]),
    ...(a.decisions.more ? [note(`${a.decisions.more} more changes not listed (${s.changes} in all on ${s.keywords_changed} keywords; verdicts above count every one).`)] : []),
    ...sectionTitle('Keyword harvesting and blocking'),
    ...(a.harvest.blocked.length
      ? [table(['Date', 'Blocked search term', 'Campaign', 'Effect'], a.harvest.blocked.map((h) => [small(h.date), small(h.label), small(h.campaign), small(h.effect)]), [45, '*', 110, 150])]
      : [note('No search terms blocked in this period.')]),
    ...(a.harvest.added.length
      ? [table(['Date', 'Keyword added', 'Campaign', 'Effect'], a.harvest.added.map((h) => [small(h.date), small(h.label), small(h.campaign), small(h.effect)]), [45, '*', 110, 150])]
      : [note('No keywords added in this period.')]),
    ...sectionTitle('Week by week'),
    table(['Week', 'Changes', 'Up', 'Down', 'Worked', 'No change', 'Worse', 'Spend', 'Sales', 'ACoS', 'Engine change'], a.weeks.map((w) => [
      small(`${w.week_start} to ${w.week_end.slice(5)}`), cell(String(w.changes)), cell(String(w.raised)), cell(String(w.lowered)),
      cell(String(w.worked)), cell(String(w.flat)), cell(String(w.worse)), cell($(w.spend)), cell($(w.sales)), cell(pct(w.acos)),
      small(w.engine_changes.join('; ')),
    ]), [62, 34, 24, 28, 32, 34, 28, 52, 52, 32, '*']),
  ];
}

function buildDoc(r: ProgressReport): any {
  const t = r.totals;
  const card = (label: string, value: string, sub = ''): any => metricCard(label, value, { text: sub, color: '#64748B' });
  const ok = r.accounts.filter((a) => !a.error);
  const overview = ok.map((a) => [
    small(`${a.name || `User ${a.user_id}`} #${a.user_id}`), small(a.marketplace), cell(String(a.summary.changes)),
    cell(`${a.summary.raised}/${a.summary.lowered}`), cell(`${a.verdicts.worked}/${a.verdicts.flat}/${a.verdicts.worse}`),
    cell(`${pct(a.kpis.previous.acos)} > ${pct(a.kpis.current.acos)}`),
    small(`${a.impact?.lowered?.verdict.replace(/_/g, ' ') ?? 'n/a'} / ${a.impact?.raised?.verdict.replace(/_/g, ' ') ?? 'n/a'}`),
  ]);
  const failed = r.accounts.filter((a) => a.error);
  return {
    pageSize: 'A4',
    pageMargins: [30, 40, 30, 40],
    defaultStyle: { font: 'Roboto', fontSize: 9 },
    info: { title: `AI progress report ${r.from} to ${r.to}` },
    footer: (page: number, pages: number): any => ({ text: `Bid Bison AI progress report, ${r.from} to ${r.to}. Page ${page} of ${pages}`, fontSize: 7, color: '#94A3B8', alignment: 'center', margin: [0, 15, 0, 0] }),
    content: [
      ...(BIDBISON_LOGO ? [{ image: BIDBISON_LOGO, width: 110, margin: [0, 0, 0, 10] }] : []),
      { text: 'AI progress report', fontSize: 20, bold: true, color: '#0F1923' },
      { text: `${r.from} to ${r.to}. Generated ${new Date(r.generated_at * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC.`, fontSize: 9, color: '#64748B', margin: [0, 2, 0, 12] },
      {
        table: { widths: ['*', '*', '*', '*'], body: [[
          card('ACCOUNTS', String(t.accounts), t.failed ? `${t.failed} could not be read` : 'all read'),
          card('BID CHANGES', String(t.changes), `${t.raised} raised, ${t.lowered} lowered`),
          // Verdicts that landed this week (on changes made 7+ days earlier), the same numbers as the
          // email; t.worked / flat / worse cover only changes made inside the window, which are
          // nearly all still being measured, so those tiles read 0 and contradicted the email.
          card('WORKED', String(t.judged.lowered.worked + t.judged.raised.worked), 'verdicts this week'),
          card('NO CHANGE / WORSE', `${t.judged.lowered.flat + t.judged.raised.flat} / ${t.judged.lowered.worse + t.judged.raised.worse}`, 'verdicts this week'),
        ]] },
        layout: metricLayout, margin: [0, 0, 0, 6],
      },
      note('Verdicts this week are on changes made 7 or more days earlier (the same numbers as the email). Verdicts are the AI check\'s own, recorded once 7+ days and 20+ clicks had come in after a change, judged against how untouched keywords moved over the same days. Changes from before the AI check existed (14 Oct 2026) have no recorded verdict; for the listed ones the before/after numbers are read now.'),
      ...(t.hurt.length ? [...sectionTitle('Where the AI hurt'), { ul: t.hurt.map((h) => small(h)), margin: [0, 0, 0, 6] }] : []),
      ...sectionTitle('Engine changes in this period'),
      ...(r.engine_changes.length
        ? [table(['Date', 'Change', 'What changed'], r.engine_changes.map((e) => [small(e.date), small(e.title, { bold: true }), small(e.description)]), [50, 120, '*'])]
        : [note(`No change to the AI's rules in this period (${AI_ENGINE_CHANGELOG.length} changes recorded in all).`)]),
      ...sectionTitle('Accounts'),
      ...(overview.length
        ? [table(['Account', 'Marketplace', 'Changes', 'Up/Down', 'Worked/Flat/Worse', 'ACoS before > now', 'Impact lowered / raised'], overview, ['*', 60, 40, 45, 60, 70, 95])]
        : [note('No account had AI activity in this period.')]),
      ...(failed.length ? [note(`Could not be read: ${failed.map((a) => `#${a.user_id} ${a.marketplace} (${a.error})`).join('; ')}`)] : []),
      ...ok.flatMap((a) => accountSection(a, false)),
    ],
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
