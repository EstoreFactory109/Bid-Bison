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
import { currencyFor, fromUsd, planMonthlyPrice, primaryMarketplace, usesFba } from './lifecycle-account.service.js';
import { actionCounts, hasReportDataThrough, isoDate, performance, savedSpend } from './lifecycle-metrics.service.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { lifecycleRepository } from '../repositories/lifecycle.repository.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import { LOG_RETENTION_DAYS } from './log-retention.service.js';
import { generateActionToken } from '../utils/lifecycle-action-token.util.js';
import { formatCount, formatDayMonth, formatMoney, formatMoneyCompact, formatPercent, formatRate, positiveCount, positiveMoney } from '../utils/lifecycle-format.util.js';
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

/** Legal postal address for every marketing footer (COMPANY_ADDRESS overrides). */
export const DEFAULT_COMPANY_ADDRESS = '15233 Ventura Blvd Suite 500, Sherman Oaks, CA 91403';
/** The 2-minute connection walkthrough (LIFECYCLE_VIDEO_URL overrides). */
export const DEFAULT_VIDEO_URL = 'https://youtu.be/qDJiOmesrFU';
/** Where flow 3 email 09 asks for a review (LIFECYCLE_REVIEW_URL overrides). */
export const DEFAULT_REVIEW_URL = 'https://www.g2.com/sellers/bidbison';

export const companyAddress = (): string => env('COMPANY_ADDRESS') ?? DEFAULT_COMPANY_ADDRESS;

/**
 * F2-05's comparison: percentage-of-spend tools charge PCT_RATE of ad spend
 * above PCT_THRESHOLD_USD a month (LIFECYCLE_PCT_RATE / LIFECYCLE_PCT_THRESHOLD_USD).
 */
export const DEFAULT_PCT_RATE = 3;
export const DEFAULT_PCT_THRESHOLD_USD = 10_000;

/** Annual plan: 12 months of the monthly price with 2 months free. */
export const ANNUAL_MONTHS_CHARGED = 10;

function commonFields(user: User, email: LifecycleEmailDef): MergeFields {
  return {
    first_name:      firstNameOf(user),
    unsubscribe_url: unsubscribeUrl(user.id),
    // Legal postal address, required in every marketing email footer.
    company_address: companyAddress(),
    // All CTAs go through the click-tracking redirect, which records the click
    // and lands on the page with this email's UTM tags.
    connect_url:     trackUrl(user.id, 'connect', email.key),
    activate_url:    trackUrl(user.id, 'activate', email.key),
    dashboard_url:   trackUrl(user.id, 'dashboard', email.key),
    video_url:       env('LIFECYCLE_VIDEO_URL') ?? DEFAULT_VIDEO_URL,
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
    // Unknown → the undated wording is used instead of holding the email.
    facts['trial_end_known'] = fields['trial_end'] !== null;
  }

  if (email.key === 'flow2_email05') {
    // The best known percentage tools charge a cut of ad spend once a seller
    // passes a monthly threshold: pct_tool_yearly = rate × (spend − threshold) × 12.
    // Sent only above the threshold (converted into the marketplace currency).
    const pctRate = Number(env('LIFECYCLE_PCT_RATE')) || DEFAULT_PCT_RATE;
    const thresholdUsd = Number(env('LIFECYCLE_PCT_THRESHOLD_USD')) || DEFAULT_PCT_THRESHOLD_USD;
    const threshold = currency ? await fromUsd(thresholdUsd, currency) : null;
    const spend = audit?.monthly_ad_spend ?? 0;
    const over = threshold !== null && spend > threshold;
    const monthlyPlan = currency ? await planMonthlyPrice(user, currency) : null;
    const pctToolYearly = over ? (pctRate / 100) * (spend - threshold) * 12 : null;
    const bidbisonYearly = monthlyPlan !== null ? monthlyPlan * 12 : null;
    const yearlySavings = pctToolYearly !== null && bidbisonYearly !== null ? pctToolYearly - bidbisonYearly : null;

    fields['pct_rate'] = formatRate(pctRate);
    fields['pct_threshold'] = threshold !== null && currency ? formatMoneyCompact(threshold, currency) : null;
    fields['pct_tool_yearly'] = positiveMoney(pctToolYearly, currency);
    fields['bidbison_yearly'] = positiveMoney(bidbisonYearly, currency);
    fields['yearly_savings'] = positiveMoney(yearlySavings, currency);
    facts['over_threshold'] = threshold === null ? null : over;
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

/**
 * Flow 4 email 05's answer to the reason a seller gave for leaving — fixed,
 * true statements about the product, not claims of a change. Only the three
 * reasons with something real to say get one; the email is skipped otherwise.
 */
export const REASON_REPLIES: Partial<Record<CancelReason, string>> = {
  price:
    'eStore Factory is one flat fee from $49 a month, with no cut of your ad spend or sales. Plans are priced only by how many marketplaces you connect, and an annual plan gets you 2 months free.',
  results:
    "Results usually come down to setup: a target ACoS that doesn't fit the product, or campaigns left without a strategy. Book 30 minutes and our team will go through your account and tell you honestly what to change.",
  complex:
    "You don't have to set it up alone. On a 30 minute call we'll configure your presets, targets and campaigns with you, or our managed service can run your Amazon ads for you.",
};

/** Saved since BidBison started managing the account (card_added), for flows 3 and 4. */
async function savedToDate(user: User, now: number): Promise<{ saved: number | null; currency: string | null }> {
  const marketplaceId = user.db_name ? await primaryMarketplace(user) : null;
  const startedAt = await lifecycleRepository.eventTime(user.id, 'card_added');
  if (!user.db_name || !marketplaceId || !startedAt) return { saved: null, currency: null };
  const saved = await savedSpend(user.db_name, marketplaceId, startedAt, { start: isoDate(startedAt), end: isoDate(now) });
  return { saved, currency: currencyFor(marketplaceId) };
}

/** Annual plan figures (2 months free) and the user's billing interval. */
async function annualFields(user: User, currency: string | null): Promise<{ fields: MergeFields; monthly: boolean | null }> {
  const monthly = currency ? await planMonthlyPrice(user, currency) : null;
  const sub = user.db_name ? await subscriptionRepository.getSubscription(user.db_name, String(user.id)).catch(() => null) : null;
  const interval = String(sub?.billing_interval ?? '').toLowerCase();
  return {
    monthly: interval ? interval !== 'year' : null,
    fields: {
      monthly_yearly_total: positiveMoney(monthly !== null ? monthly * 12 : null, currency),
      annual_price:         positiveMoney(monthly !== null ? monthly * ANNUAL_MONTHS_CHARGED : null, currency),
      annual_saving:        positiveMoney(monthly !== null ? monthly * (12 - ANNUAL_MONTHS_CHARGED) : null, currency),
      // No annual checkout exists yet; the emails that need it are held until it does.
      annual_url:           null,
    },
  };
}

/** Flow 3's later emails: the cross sells, the annual offer and the review ask. */
async function flow3(user: User, email: LifecycleEmailDef, ctx: FieldContext): Promise<ResolvedFields> {
  const fields: MergeFields = {};
  const facts: LifecycleFacts = {};
  if (email.key === 'flow3_email06') {
    facts['uses_fba'] = await usesFba(user.db_name);
  }
  if (email.key === 'flow3_email07' || email.key === 'flow3_email09') {
    const { saved, currency } = await savedToDate(user, ctx.now);
    fields['saved_to_date'] = positiveMoney(saved, currency);
    facts['saved_to_date'] = saved;
    if (email.key === 'flow3_email07') {
      const annual = await annualFields(user, currency);
      Object.assign(fields, annual.fields);
      facts['on_monthly_plan'] = annual.monthly;
    } else {
      fields['review_url'] = env('LIFECYCLE_REVIEW_URL') ?? DEFAULT_REVIEW_URL;
      // "No open support ticket": no support message in the last two weeks.
      const lastAsked = await lifecycleRepository.lastEventTime(user.id, 'support_request');
      facts['recent_support_request'] = lastAsked !== null && ctx.now - lastAsked < 14 * SECONDS.DAY;
    }
  }
  return { fields, facts };
}

const numberOr = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Flow 4, the cancel flow. Every email gets the cancel date and the signed
 * one-click links; 01, 03a and 05 add their own.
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

  if (email.key === 'flow4_email03a') {
    // The retention offer for "too expensive": the annual plan, 2 months free,
    // open until the paid period ends.
    const { saved } = await savedToDate(user, ctx.now);
    fields['saved_to_date'] = positiveMoney(saved, currency);
    fields['retention_offer'] = '2 months free when you switch to an annual plan';
    fields['offer_expiry'] = fields['cancel_date'];
    fields['retention_offer_url'] = (await annualFields(user, currency)).fields['annual_url'] ?? null;
  }

  if (email.key === 'flow4_email05' && reasonKey) {
    fields['cancel_reason'] = CANCEL_REASONS[reasonKey];
    fields['reason_reply'] = REASON_REPLIES[reasonKey] ?? null;
    facts['reason_reply'] = fields['reason_reply'] as string | null;
  }

  return { fields, facts };
}

export async function lifecycleFields(user: User, email: LifecycleEmailDef, ctx: FieldContext): Promise<ResolvedFields> {
  const common = commonFields(user, email);
  let own: ResolvedFields = { fields: {}, facts: {} };
  if (email.key === 'flow1_email04') own = { fields: await exampleAudit(user, ctx.now), facts: {} };
  else if (ctx.state.flow === 2) own = await flow2(user, email, ctx);
  else if (email.key === 'flow3_email03') own = await firstWeek(user, ctx);
  else if (ctx.state.flow === 3) own = await flow3(user, email, ctx);
  else if (ctx.state.flow === 4) own = await flow4(user, email, ctx);
  return { fields: { ...common, ...own.fields }, facts: own.facts };
}
