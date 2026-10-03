/**
 * Merge-field values for lifecycle emails (spec section 9).
 *
 * Returns two things for an email:
 *  - `fields`: formatted merge-field values. A value that cannot be known — or a
 *    number that is zero where the copy needs one (spec rule 5) — is null, and a
 *    template that uses it holds the email. Values are never guessed at.
 *  - `facts`: the raw numbers behind them, for the email's send condition
 *    ("est_loss > 0" is judged on the number, not on "$0").
 */

import type { User } from '../models/user.model.js';
import { CANCEL_REASONS, type CancelReason, type LifecycleEmailDef, type LifecycleFacts } from '../config/lifecycle-flows.js';
import type { FlowStateRow } from '../repositories/lifecycle.repository.js';
import type { MergeFields } from './email-template.service.js';
import type { AuditSnapshot } from './lifecycle-audit.service.js';
import { trackUrl, unsubscribeUrl } from './mail.service.js';
import { currencyFor, planMonthlyPrice, primaryMarketplace } from './lifecycle-account.service.js';
import { actionCounts, hasReportDataThrough, isoDate, performance, savedSpend } from './lifecycle-metrics.service.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { lifecycleRepository } from '../repositories/lifecycle.repository.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import { wastedSpend } from './lifecycle-audit.service.js';
import { LOG_RETENTION_DAYS } from './log-retention.service.js';
import { generateActionToken } from '../utils/lifecycle-action-token.util.js';
import { formatCount, formatDayMonth, formatMoney, formatPercent, positiveCount, positiveMoney, positivePercent } from '../utils/lifecycle-format.util.js';
import { MARKETPLACE_LIST, getMarketplaceById } from '../utils/marketplace.data.js';
import { SECONDS } from '../utils/lifecycle-time.util.js';

export interface FieldContext {
  state: FlowStateRow;
  now: number;
  timeZone: string;
}

export interface ResolvedFields {
  fields: MergeFields;
  facts: LifecycleFacts;
}

/** Signup first name, then the first word of the full name, then the spec's "there". */
export function firstNameOf(user: Pick<User, 'first_name' | 'name'>): string {
  const first = user.first_name?.trim();
  if (first) return first;
  const fromName = user.name?.trim().split(/\s+/)[0];
  return fromName || 'there';
}

function env(name: string): string | null {
  const v = process.env[name]?.trim();
  return v ? v : null;
}

function commonFields(user: User, email: LifecycleEmailDef): MergeFields {
  return {
    first_name:      firstNameOf(user),
    unsubscribe_url: unsubscribeUrl(user.id),
    // Legal postal address, required in every marketing email footer.
    company_address: env('COMPANY_ADDRESS'),
    // All CTAs go through the click-tracking redirect, which records the click
    // and lands on the page with this email's UTM tags.
    connect_url:     trackUrl(user.id, 'connect', email.key),
    activate_url:    trackUrl(user.id, 'activate', email.key),
    dashboard_url:   trackUrl(user.id, 'dashboard', email.key),
    video_url:       env('LIFECYCLE_VIDEO_URL'),
  };
}

/** The audit flow 2 stored on entry. */
export function auditOf(state: FlowStateRow): AuditSnapshot | null {
  const audit = state.data?.['audit'];
  return audit && typeof audit === 'object' ? (audit as AuditSnapshot) : null;
}

async function flow2(user: User, email: LifecycleEmailDef, ctx: FieldContext): Promise<ResolvedFields> {
  const audit = auditOf(ctx.state);
  const currency = audit?.currency ?? null;

  const daysSinceConnect = user.connected_at
    ? Math.max(1, Math.floor((ctx.now - user.connected_at) / SECONDS.DAY))
    : null;
  // Spec: est_loss = wasted_spend / 30 × days_since_connect.
  const estLoss = audit && daysSinceConnect ? (audit.wasted_spend / 30) * daysSinceConnect : null;

  const fields: MergeFields = {
    wasted_spend:         positiveMoney(audit?.wasted_spend, currency),
    zero_sale_keywords:   positiveCount(audit?.zero_sale_keywords),
    high_acos_campaigns:  positiveCount(audit?.high_acos_campaigns),
    missed_terms:         positiveCount(audit?.missed_terms),
    worst_keyword:        audit?.worst_keyword ?? null,
    worst_keyword_spend:  positiveMoney(audit?.worst_keyword_spend, currency),
    worst_keyword_clicks: positiveCount(audit?.worst_keyword_clicks),
    days_since_connect:   positiveCount(daysSinceConnect),
    est_loss:             positiveMoney(estLoss, currency),
    monthly_ad_spend:     positiveMoney(audit?.monthly_ad_spend, currency),
  };
  const facts: LifecycleFacts = {
    worst_keyword: audit?.worst_keyword ?? null,
    est_loss: estLoss,
    collect_card: await appSettingsRepository.getStripeCollectCard(),
  };
  // No-card mode copy names the end of the trial the user is already on.
  if (facts['collect_card'] === false && user.db_name) {
    const sub = await subscriptionRepository.getSubscription(user.db_name, String(user.id)).catch(() => null);
    const trialEnd = Number(sub?.trial_end);
    fields['trial_end'] = trialEnd > ctx.now ? formatDayMonth(trialEnd, ctx.timeZone) : null;
  }

  if (email.key === 'flow2_email05') {
    // pct_rate: what percentage-of-spend tools charge, from published competitor
    // pricing (LIFECYCLE_PCT_RATE, a percent — "3" is 3%). Business-supplied.
    const pctRate = Number(env('LIFECYCLE_PCT_RATE'));
    const spend = audit?.monthly_ad_spend ?? 0;
    const monthlyPlan = currency ? await planMonthlyPrice(user, currency) : null;
    const pctToolYearly = pctRate > 0 && spend > 0 ? spend * (pctRate / 100) * 12 : null;
    const bidbisonYearly = monthlyPlan !== null ? monthlyPlan * 12 : null;
    const yearlySavings = pctToolYearly !== null && bidbisonYearly !== null ? pctToolYearly - bidbisonYearly : null;

    fields['pct_rate'] = positivePercent(pctRate);
    fields['pct_tool_yearly'] = positiveMoney(pctToolYearly, currency);
    fields['bidbison_yearly'] = positiveMoney(bidbisonYearly, currency);
    fields['yearly_savings'] = positiveMoney(yearlySavings, currency);
    facts['yearly_savings'] = yearlySavings;
  }

  return { fields, facts };
}

/**
 * Flow 3 email 03, the first week: days 0-6 from card_added against the 7 days
 * before it. Sends the template's honest version — no headline stat — when the
 * week was flat or bad (nothing saved, ACoS up) or its stats cannot all be shown.
 */
async function firstWeek(user: User, ctx: FieldContext): Promise<ResolvedFields> {
  const fields: MergeFields = {};
  const facts: LifecycleFacts = { week1_data_ready: false };

  const marketplaceId = await primaryMarketplace(user);
  if (!user.db_name || !marketplaceId) return { fields, facts };
  const startedAt = ctx.state.entered_at;
  const week = { start: isoDate(startedAt), end: isoDate(startedAt, 6) };
  const before = { start: isoDate(startedAt, -7), end: isoDate(startedAt, -1) };

  facts['week1_data_ready'] = await hasReportDataThrough(user.db_name, marketplaceId, week.end);
  if (!facts['week1_data_ready']) return { fields, facts };

  const [acts, prior, now, saved] = await Promise.all([
    actionCounts(user.db_name, marketplaceId, week),
    performance(user.db_name, marketplaceId, before),
    performance(user.db_name, marketplaceId, week),
    savedSpend(user.db_name, marketplaceId, startedAt, week),
  ]);
  const bidChanges = acts.raised + acts.lowered;
  const pausedOrLowered = acts.paused + acts.lowered;

  // Only judged once "saved" can be measured; until then the email is held for
  // saved_week1 rather than defaulting everyone to the flat-week copy.
  facts['week1_honest'] = saved !== null && (
    saved <= 0 ||
    prior.acos === null || now.acos === null || now.acos > prior.acos ||
    pausedOrLowered === 0 || acts.harvested === 0
  );

  const currency = currencyFor(marketplaceId);
  Object.assign(fields, {
    saved_week1:        positiveMoney(saved, currency),
    bid_changes_week1:  positiveCount(bidChanges),
    paused_week1:       positiveCount(pausedOrLowered),
    new_keywords_week1: positiveCount(acts.harvested),
    acos_start:         prior.acos === null ? null : formatPercent(prior.acos),
    acos_now:           now.acos === null ? null : formatPercent(now.acos),
  });
  return { fields, facts };
}

const API_URL = process.env['API_URL'] ?? 'https://api.bidbison.com';

/**
 * Minutes a person spends on one bid change done by hand — the figure behind
 * F4-01's "hours of manual bid work saved". What BidBison's rule engine does per
 * change (rule-evaluation.worker): pull the keyword's 30-day spend, clicks,
 * orders and ACoS, compare against the target, work out the new bid, apply it.
 * By hand in Campaign Manager that is find the keyword, read its numbers,
 * decide, edit and save — about 1–3 minutes; 2 is the conservative middle.
 */
export const DEFAULT_MINUTES_PER_BID_CHANGE = 2;

/** How far back flow 1 email 04 looks for a real audit to quote. */
const EXAMPLE_AUDIT_MAX_AGE_DAYS = 90;

/** The currency the user will most likely sell in: their marketplace, else their signup country's. */
function likelyCurrency(user: Pick<User, 'default_marketplace' | 'country_code'>): string {
  const byMarketplace = user.default_marketplace ? getMarketplaceById(user.default_marketplace)?.currency_code : null;
  if (byMarketplace) return byMarketplace;
  const country = (user.country_code ?? '').trim().toUpperCase();
  const iso = country === 'GB' ? 'UK' : country; // the marketplace list spells the UK 'UK'
  return MARKETPLACE_LIST.find((m) => m.country_code === iso)?.currency_code ?? 'USD';
}

/**
 * Flow 1 email 04, "what BidBison would have found": the user has not connected,
 * so the figures are another seller's real first audit — the newest from the last
 * EXAMPLE_AUDIT_MAX_AGE_DAYS with all four numbers above zero, in the user's
 * likely currency if one exists (else USD, else any). The money figure is rounded
 * to the nearest 10 ("details changed for privacy", as the copy says); nothing
 * that identifies the account is used. No usable audit → the fields stay empty
 * and the email is held.
 */
async function exampleAudit(user: User, now: number): Promise<MergeFields> {
  const audits = await lifecycleRepository.recentAudits(100);
  const fresh = (a: Record<string, unknown>) => Number(a['computed_at']) >= now - EXAMPLE_AUDIT_MAX_AGE_DAYS * SECONDS.DAY;
  const usable = audits.filter(({ user_id, audit }) =>
    user_id !== user.id && fresh(audit) && typeof audit['currency'] === 'string' &&
    ['wasted_spend', 'zero_sale_keywords', 'high_acos_campaigns', 'missed_terms'].every((k) => Number(audit[k]) >= 1));
  const wanted = likelyCurrency(user);
  const pick = usable.find((u) => u.audit['currency'] === wanted)?.audit
    ?? usable.find((u) => u.audit['currency'] === 'USD')?.audit
    ?? usable[0]?.audit;
  if (!pick) return {};

  const wasted = Math.max(10, Math.round(Number(pick['wasted_spend']) / 10) * 10);
  return {
    example_wasted_spend:        formatMoney(wasted, String(pick['currency'])),
    example_zero_sale_keywords:  formatCount(Number(pick['zero_sale_keywords'])),
    example_high_acos_campaigns: formatCount(Number(pick['high_acos_campaigns'])),
    example_missed_terms:        formatCount(Number(pick['missed_terms'])),
  };
}

/** app_settings JSON a business user maintains: what shipped for each cancel reason (email 05). */
export const FIX_SUMMARIES_KEY = 'lifecycle_fix_summaries';

async function fixSummaryFor(reason: CancelReason): Promise<string | null> {
  const raw = await appSettingsRepository.getValue(FIX_SUMMARIES_KEY);
  if (!raw) return null;
  try {
    const v = (JSON.parse(raw) as Record<string, unknown>)[reason];
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

const numberOr = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Flow 4, the cancel flow. Every email gets the cancel date and the signed
 * one-click links; 01, 04 and 05 add their own numbers.
 */
async function flow4(user: User, email: LifecycleEmailDef, ctx: FieldContext): Promise<ResolvedFields> {
  const data = ctx.state.data ?? {};
  const cancelDate = numberOr(data['cancel_date']);
  const reasonKey = typeof data['reason'] === 'string' && data['reason'] in CANCEL_REASONS ? (data['reason'] as CancelReason) : null;
  const link = (path: string, action: string) =>
    `${API_URL}/api/v1/lifecycle/cancel/${path}?token=${generateActionToken({ userId: user.id, run: ctx.state.entered_at, action })}`;

  const fields: MergeFields = {
    cancel_date:        cancelDate ? formatDayMonth(cancelDate, ctx.timeZone) : null,
    confirm_cancel_url: link('confirm', 'confirm'),
    reason_url_price:   link('reason', 'reason:price'),
    reason_url_results: link('reason', 'reason:results'),
    reason_url_complex: link('reason', 'reason:complex'),
    reason_url_noneed:  link('reason', 'reason:no_need'),
    reason_url_other:   link('reason', 'reason:other'),
    // There is no pause in the product; email 01 drops that option entirely.
    pause_url:          null,
  };
  const facts: LifecycleFacts = { cancel_reason_key: reasonKey };

  const marketplaceId = user.db_name ? await primaryMarketplace(user) : null;
  const currency = marketplaceId ? currencyFor(marketplaceId) : null;

  if (email.key === 'flow4_email01' && user.db_name && marketplaceId) {
    // "What BidBison did for you", since it started managing the account. The
    // rule log keeps LOG_RETENTION_DAYS, so lifetime counts are only known for
    // accounts younger than that; otherwise the stat block comes out.
    const startedAt = await lifecycleRepository.eventTime(user.id, 'card_added');
    if (startedAt) {
      const sinceStart = { start: isoDate(startedAt), end: isoDate(ctx.now) };
      const complete = ctx.now - startedAt <= LOG_RETENTION_DAYS * SECONDS.DAY;
      const [saved, acts] = await Promise.all([
        savedSpend(user.db_name, marketplaceId, startedAt, sinceStart),
        complete ? actionCounts(user.db_name, marketplaceId, sinceStart) : Promise.resolve(null),
      ]);
      const bidChanges = acts ? acts.raised + acts.lowered : null;
      // hours_saved = bid changes × minutes per change (LIFECYCLE_MINUTES_PER_BID_CHANGE,
      // default DEFAULT_MINUTES_PER_BID_CHANGE).
      const minutes = Number(process.env['LIFECYCLE_MINUTES_PER_BID_CHANGE']) || DEFAULT_MINUTES_PER_BID_CHANGE;
      const hours = bidChanges !== null && minutes > 0 ? (bidChanges * minutes) / 60 : null;
      Object.assign(fields, {
        saved_to_date:     positiveMoney(saved, currency),
        bid_changes_total: positiveCount(bidChanges),
        paused_total:      positiveCount(acts ? acts.paused + acts.lowered : null),
        hours_saved:       positiveCount(hours),
      });
    }
    facts['show_stats'] = ['saved_to_date', 'bid_changes_total', 'paused_total', 'hours_saved'].every((k) => fields[k]);
  }

  if (email.key === 'flow4_email04' && user.db_name && marketplaceId && cancelDate) {
    // Last 7 days before cancel_date vs the first 7 after.
    const before = { start: isoDate(cancelDate, -7), end: isoDate(cancelDate, -1) };
    const after = { start: isoDate(cancelDate), end: isoDate(cancelDate, 6) };
    facts['after_data_ready'] = await hasReportDataThrough(user.db_name, marketplaceId, after.end);
    if (facts['after_data_ready']) {
      const [pBefore, pAfter, wBefore, wAfter] = await Promise.all([
        performance(user.db_name, marketplaceId, before),
        performance(user.db_name, marketplaceId, after),
        wastedSpend(user.db_name, marketplaceId, before),
        wastedSpend(user.db_name, marketplaceId, after),
      ]);
      Object.assign(fields, {
        acos_before:  pBefore.acos === null ? null : formatPercent(pBefore.acos),
        acos_after:   pAfter.acos === null ? null : formatPercent(pAfter.acos),
        waste_before: positiveMoney(wBefore, currency),
        waste_after:  positiveMoney(wAfter, currency),
        sales_before: positiveMoney(pBefore.sales, currency),
        sales_after:  positiveMoney(pAfter.sales, currency),
      });
      // "A real change to show": the week without BidBison was worse.
      facts['got_worse'] =
        (pBefore.acos !== null && pAfter.acos !== null && pAfter.acos > pBefore.acos) ||
        wAfter > wBefore ||
        pAfter.sales < pBefore.sales;
    }
  }

  if (email.key === 'flow4_email05' && reasonKey) {
    fields['cancel_reason'] = CANCEL_REASONS[reasonKey];
    fields['fix_summary'] = await fixSummaryFor(reasonKey);
    facts['fix_summary'] = fields['fix_summary'] as string | null;
  }

  return { fields, facts };
}

export async function lifecycleFields(user: User, email: LifecycleEmailDef, ctx: FieldContext): Promise<ResolvedFields> {
  const common = commonFields(user, email);
  let own: ResolvedFields = { fields: {}, facts: {} };
  if (email.key === 'flow1_email04') own = { fields: await exampleAudit(user, ctx.now), facts: {} };
  else if (ctx.state.flow === 2) own = await flow2(user, email, ctx);
  else if (email.key === 'flow3_email03') own = await firstWeek(user, ctx);
  else if (ctx.state.flow === 4) own = await flow4(user, email, ctx);
  return { fields: { ...common, ...own.fields }, facts: own.facts };
}
