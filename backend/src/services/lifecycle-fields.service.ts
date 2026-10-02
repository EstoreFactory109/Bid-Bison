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
import type { LifecycleEmailDef, LifecycleFacts } from '../config/lifecycle-flows.js';
import type { FlowStateRow } from '../repositories/lifecycle.repository.js';
import type { MergeFields } from './email-template.service.js';
import type { AuditSnapshot } from './lifecycle-audit.service.js';
import { trackUrl, unsubscribeUrl } from './mail.service.js';
import { planMonthlyPrice } from './lifecycle-account.service.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { positiveCount, positiveMoney, positivePercent } from '../utils/lifecycle-format.util.js';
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

export async function lifecycleFields(user: User, email: LifecycleEmailDef, ctx: FieldContext): Promise<ResolvedFields> {
  const common = commonFields(user, email);
  if (ctx.state.flow === 2) {
    const own = await flow2(user, email, ctx);
    return { fields: { ...common, ...own.fields }, facts: own.facts };
  }
  return { fields: common, facts: {} };
}
