/**
 * Flow 5 — the weekly report (spec section 8).
 *
 * Who:     every account that reached card_added (card on file + automation on),
 *          while its subscription is live.
 * When:    Monday 08:00 in the user's time zone, covering the previous Monday to
 *          Sunday. Starts the first Monday at least 5 days after flow 3 email 03
 *          (their first weekly report), so nobody gets two reports in one week.
 * Stops:   when the subscription ends. Pauses while a payment has failed or the
 *          Amazon connection is down.
 * Template: the tough-week version when ACoS rose more than 10% or ad sales fell
 *          more than 10% week on week — or nothing was saved, since "saved you $0"
 *          is the email the spec's rule 5 forbids — and only when there is a
 *          week_explanation to give; otherwise the good-week version. Always one
 *          of the two: a bad week is never skipped.
 * Blocks:  the WATCH BLOCK only with a real item (a campaign more than 50% above
 *          target ACoS); the ROTATING SLOT by report number, falling back to slot 1.
 *
 * An "account update", not marketing: it has its own opt-out
 * (users.weekly_report_subscribed), and a marketing unsubscribe does not stop it.
 * Every week is logged in lifecycle_email_log as `flow5_weekly_<monday>`.
 */

import { WEEKLY_REPORT, WEEKLY_REPORT_FLOW, isLifecycleFlowEnabled } from '../config/lifecycle-flows.js';
import { lifecycleRepository, type EmailLogEntry } from '../repositories/lifecycle.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { getTenantConnectionState } from '../lib/tenant-connection.js';
import { currencyFor, isLifecycleAccount, primaryMarketplace, targetAcos, usesFba } from './lifecycle-account.service.js';
import { actionCounts, campaignRows, performance, savedSpend, type CampaignPerformance } from './lifecycle-metrics.service.js';
import { loadFragment, loadTemplate, removeTableContaining, renderTemplate, replaceBlock, type MergeFields } from './email-template.service.js';
import { companyAddress, firstNameOf } from './lifecycle-fields.service.js';
import { isRetryable, MAX_SEND_ATTEMPTS } from './lifecycle-sweep.service.js';
import {
  emailPreferencesUrl,
  sendLifecycleEmail,
  trackUrl,
  weeklyUnsubscribeUrl,
} from './mail.service.js';
import {
  describeChange,
  formatChange,
  formatCount,
  formatDayMonth,
  formatMoney,
  formatPercent,
  percentChange,
  positiveMoney,
} from '../utils/lifecycle-format.util.js';
import { lifecycleUtm } from '../utils/lifecycle-links.util.js';
import { addDays, localMonday, resolveUserTimeZone, SECONDS } from '../utils/lifecycle-time.util.js';
import type { User } from '../models/user.model.js';
import { logger } from '../utils/logger.js';
import { nowSec as nowUnix } from '../utils/time.util.js';
import { LIVE_SUBSCRIPTION_STATUSES } from '../constants/subscription-status.js';

const API_URL = process.env['API_URL'] ?? 'https://api.bidbison.com';
const LIVE_STATUSES = LIVE_SUBSCRIPTION_STATUSES;

export interface Tip { key: string; title: string; body: string }

/** What chooseTip needs to know about the week. */
export interface TipContext {
  harvested: number;
  paused: number;
  cpcChange: number | null;
  watchCampaign: string | null;
  /** The tip the user got last week — never repeated the very next week. */
  lastTipKey: string | null;
  reportNumber: number;
}

/**
 * Tips that always apply, each about a BidBison feature the seller can use
 * today. Rotated by report number when no tip fits the week better.
 */
const EVERGREEN_TIPS: Tip[] = [
  {
    key: 'dayparting',
    title: 'Spend when your buyers shop',
    body: 'If your sales cluster at certain hours, Day-Parting can pause campaigns overnight and keep budget for the hours that convert.',
  },
  {
    key: 'alerts',
    title: 'Check your Recommendation Alerts',
    body: 'Out-of-stock products, lost Buy Box and ineligible ads quietly waste ad spend. Recommendation Alerts lists them in one place.',
  },
  {
    key: 'ad_type_presets',
    title: 'Give each ad type its own preset',
    body: 'Sponsored Brands and Sponsored Display have presets of their own, like SB · Grow the Brand and SD · Contextual Targeting. Use them instead of a Sponsored Products one.',
  },
  {
    key: 'rule_book',
    title: 'Write a rule of your own',
    body: 'The Rule Book lets you set your own conditions, for example, lower bids on any keyword above your break-even ACoS, and BidBison runs it on schedule.',
  },
];

/**
 * The weekly report's tip of the week (spec: rotating slot 1 "needs a bank of
 * real tips … so no user sees the same tip twice in a row"). Generated from the
 * week itself: a tip that fits what just happened in the account comes first;
 * otherwise one of the evergreen tips, by report number. Never last week's.
 */
export function chooseTip(c: TipContext): Tip {
  const fitting: Tip[] = [];
  if (c.watchCampaign) {
    fitting.push({
      key: 'campaign_target',
      title: `Give ${c.watchCampaign} its own target`,
      body: 'One target can be too tight for some campaigns and too loose for others. Set a target ACoS for this campaign in AI Strategies so BidBison bids it on its own terms.',
    });
  }
  if (c.cpcChange !== null && c.cpcChange > 5) {
    fitting.push({
      key: 'bid_ceiling',
      title: 'Put a ceiling on bids',
      body: `Clicks cost ${Math.round(c.cpcChange)}% more last week. A bid ceiling on your AI Strategy caps how high BidBison will go while prices are up.`,
    });
  }
  if (c.paused > 0) {
    fitting.push({
      key: 'negatives',
      title: 'Turn paused keywords into negatives',
      body: `BidBison paused ${formatCount(c.paused)} keywords that spent without selling. If a search term keeps wasting spend, add it under Manage Negatives so it stops matching altogether.`,
    });
  }
  if (c.harvested > 0) {
    fitting.push({
      key: 'harvested_terms',
      title: 'Look over your new keywords',
      body: `BidBison picked up ${formatCount(c.harvested)} converting search terms last week. Check their bids in Keyword Targeting so they have room to grow.`,
    });
  }

  const fresh = fitting.find((t) => t.key !== c.lastTipKey);
  if (fresh) return fresh;
  const start = (Math.max(1, c.reportNumber) - 1) % EVERGREEN_TIPS.length;
  for (let i = 0; i < EVERGREEN_TIPS.length; i++) {
    const tip = EVERGREEN_TIPS[(start + i) % EVERGREEN_TIPS.length]!;
    if (tip.key !== c.lastTipKey) return tip;
  }
  return EVERGREEN_TIPS[start]!;
}

/**
 * Which rotating slot report `n` carries: report number mod 5 (1 → slot 1 …
 * 0 → slot 5), each falling back to slot 1 when its own content cannot go out:
 * SellerQI goes to everyone, Refunzo to FBA sellers only; there is no referral
 * program and no real case study yet.
 */
export function slotFor(reportNumber: number, hasTip: boolean, fba = false): 1 | 2 | 3 | 4 | 5 | null {
  const wanted = (reportNumber % 5 || 5) as 1 | 2 | 3 | 4 | 5;
  const available: Record<2 | 3 | 4 | 5, boolean> = { 2: true, 3: fba, 4: false, 5: false };
  const slot = wanted !== 1 && available[wanted] ? wanted : 1;
  return slot === 1 && !hasTip ? null : slot;
}

/** The watch item: the biggest-spending campaign running more than 50% above target ACoS. */
export function watchItem(campaigns: CampaignPerformance[], target: number | null): { title: string; detail: string } | null {
  if (target === null || !(target > 0)) return null;
  const over = campaigns
    .filter((c) => c.spend > 0 && c.sales > 0 && (c.spend / c.sales) * 100 > target * 1.5)
    .sort((a, b) => b.spend - a.spend)[0];
  if (!over) return null;
  return {
    title: over.name || 'One campaign',
    detail: `ACoS was ${formatPercent((over.spend / over.sales) * 100)} last week, more than 50% above your ${formatPercent(target)} target.`,
  };
}

/**
 * week_explanation (spec: "one or two honest sentences on what happened …
 * generated from rules"). null when no rule applies — the good-week template is
 * then used instead.
 */
export function weekExplanation(w: {
  acosBefore: number | null; acosNow: number | null;
  acosChange: number | null; salesChange: number | null; spendChange: number | null; cpcChange: number | null;
  bidChanges: number; saved: number | null;
}): string | null {
  const did = w.bidChanges > 0 ? ` BidBison made ${formatCount(w.bidChanges)} bid changes in response.` : '';
  const spend = describeChange(w.spendChange);
  if (w.acosChange !== null && w.acosChange > WEEKLY_REPORT.toughWeekPercent && w.acosNow !== null) {
    if (w.cpcChange !== null && w.cpcChange > 5) {
      return `Clicks cost ${Math.round(w.cpcChange)}% more across your account than the week before, which pushed ACoS up to ${formatPercent(w.acosNow)}.${did}`;
    }
    const sales = describeChange(w.salesChange);
    if (w.acosBefore !== null && sales && spend) {
      return `ACoS rose from ${formatPercent(w.acosBefore)} to ${formatPercent(w.acosNow)}: ad sales ${sales} while spend ${spend}.${did}`;
    }
  }
  if (w.salesChange !== null && w.salesChange < -WEEKLY_REPORT.toughWeekPercent && spend) {
    return `Ad sales fell ${Math.round(Math.abs(w.salesChange))}% from the week before, while spend ${spend}.${did}`;
  }
  if (w.saved !== null && w.saved <= 0) {
    return `There was little zero-sale spend left to cut this week.${did}`;
  }
  return null;
}

type Report =
  | { kind: 'send'; subject: string; html: string; sourceKey: string; tipKey: string | null }
  | { kind: 'held'; reason: string };

export const lifecycleWeeklyService = {
  async run(now = nowUnix()): Promise<void> {
    if (!isLifecycleFlowEnabled(WEEKLY_REPORT_FLOW)) return;
    const users = await lifecycleRepository.listActivatedUsers();
    for (const u of users) {
      await this.processUser(u.user_id, u.activated_at, now).catch((err: unknown) =>
        logger.warn(`lifecycle: weekly report for user ${u.user_id} failed: ${err instanceof Error ? err.message : String(err)}`),
      );
    }
  },

  /** The first Monday (YYYY-MM-DD) this account's reports may start on. */
  async startMonday(user: User, activatedAt: number, timeZone: string): Promise<string> {
    // Flow 3 email 03 is the first weekly report; when it never went out, count
    // from when it was due.
    const firstWeek = (await lifecycleRepository.lastSentAt(user.id, 'flow3_email03')) ?? activatedAt + 7 * SECONDS.DAY;
    const earliest = firstWeek + WEEKLY_REPORT.startGapDays * SECONDS.DAY;
    const monday = localMonday(earliest, timeZone, WEEKLY_REPORT.sendHour);
    return monday.at >= earliest ? monday.date : addDays(monday.date, 7);
  },

  async processUser(userId: number, activatedAt: number, now: number): Promise<void> {
    const user = await userRepository.findById(userId);
    if (!user || !isLifecycleAccount(user)) return;
    // Stops when the subscription ends; "canceling" still has paid time left.
    if (!LIVE_STATUSES.has(String(user.stripe_status ?? ''))) return;

    const timeZone = resolveUserTimeZone(user);
    const monday = localMonday(now, timeZone, WEEKLY_REPORT.sendHour);
    if (now < monday.at) return; // this week's report is not due yet

    const key = `${WEEKLY_REPORT.key}_${monday.date}`;
    const existing = await lifecycleRepository.getLogRow(user.id, key, 0);
    if (existing && !isRetryable(existing, now)) return;
    if (monday.date < (await this.startMonday(user, activatedAt, timeZone))) return;

    const entry: EmailLogEntry = {
      userId: user.id, flow: WEEKLY_REPORT_FLOW, flowEnteredAt: 0, emailKey: key,
      category: 'account', countsTowardCap: false, dueAt: monday.at,
    };
    if (now - monday.at > WEEKLY_REPORT.sendWindowHours * SECONDS.HOUR) {
      if (!existing) await lifecycleRepository.recordOutcome(entry, 'skipped', 'missed the Monday send window', now);
      return;
    }

    // Paused while a payment has failed or Amazon is disconnected: no send, no log.
    if (user.stripe_status === 'past_due' || user.stripe_status === 'paused') return;
    const connection = await getTenantConnectionState(user.db_name);
    if (!connection?.both) return;

    if (user.weekly_report_subscribed === 0) {
      await lifecycleRepository.recordOutcome(entry, 'skipped', 'unsubscribed from the weekly report', now);
      return;
    }
    if (!user.email) {
      await lifecycleRepository.recordOutcome(entry, 'held', 'user has no email address', now);
      return;
    }

    const reportNumber = (await lifecycleRepository.countSentWithPrefix(user.id, `${WEEKLY_REPORT.key}_`)) + 1;
    const report = await this.build(user, activatedAt, monday.date, reportNumber);
    if (report.kind === 'held') {
      await lifecycleRepository.recordOutcome(entry, 'held', report.reason, now);
      logger.warn(`lifecycle: held weekly report ${key} for user ${user.id} - ${report.reason}`);
      return;
    }

    const logId = existing
      ? ((await lifecycleRepository.claimRetry(existing.id, MAX_SEND_ATTEMPTS, now)) ? existing.id : null)
      : await lifecycleRepository.claimSend(entry, now);
    if (logId === null) return;

    try {
      const messageId = await sendLifecycleEmail({
        to: user.email,
        subject: report.subject,
        html: report.html,
        fromName: 'eStore Factory',
        listUnsubUrl: weeklyUnsubscribeUrl(user.id),
        emailKey: report.sourceKey,
      });
      await lifecycleRepository.markSent(logId, messageId, now);
      // Remembers the tip, so next week's is a different one.
      await lifecycleRepository.recordEvent(user.id, 'weekly_report_sent', { week: monday.date, tip: report.tipKey }, now)
        .catch(() => undefined);
      logger.info(`lifecycle: sent weekly report ${key} (#${reportNumber}) to user ${user.id}`);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await lifecycleRepository.markFailed(logId, reason, now);
      logger.warn(`lifecycle: weekly report ${key} failed for user ${user.id}: ${reason}`);
    }
  },

  /** Builds one report: picks the template, fills the blocks and fields, renders. */
  async build(user: User, activatedAt: number, monday: string, reportNumber: number): Promise<Report> {
    const marketplaceId = await primaryMarketplace(user);
    const currency = marketplaceId ? currencyFor(marketplaceId) : null;
    if (!user.db_name || !marketplaceId || !currency) return { kind: 'held', reason: 'no marketplace or currency to report on' };

    const week = { start: addDays(monday, -7), end: addDays(monday, -1) };
    const prior = { start: addDays(monday, -14), end: addDays(monday, -8) };
    const [acts, now, before, saved, campaigns, target, lastTip] = await Promise.all([
      actionCounts(user.db_name, marketplaceId, week),
      performance(user.db_name, marketplaceId, week),
      performance(user.db_name, marketplaceId, prior),
      savedSpend(user.db_name, marketplaceId, activatedAt, week),
      campaignRows(user.db_name, marketplaceId, week),
      targetAcos(user.db_name, marketplaceId),
      lifecycleRepository.lastEventPayload(user.id, 'weekly_report_sent'),
    ]);

    const acosChange = percentChange(before.acos, now.acos);
    const salesChange = percentChange(before.sales, now.sales);
    const spendChange = percentChange(before.spend, now.spend);
    const cpcChange = percentChange(
      before.clicks > 0 ? before.spend / before.clicks : null,
      now.clicks > 0 ? now.spend / now.clicks : null,
    );

    const tough =
      (acosChange !== null && acosChange > WEEKLY_REPORT.toughWeekPercent) ||
      (salesChange !== null && salesChange < -WEEKLY_REPORT.toughWeekPercent) ||
      (saved !== null && saved <= 0);
    const explanation = tough
      ? weekExplanation({
        acosBefore: before.acos, acosNow: now.acos, acosChange, salesChange, spendChange, cpcChange,
        bidChanges: acts.raised + acts.lowered, saved,
      })
      : null;
    const useTough = tough && explanation !== null;

    const template = loadTemplate(useTough ? WEEKLY_REPORT.toughWeek : WEEKLY_REPORT.goodWeek);
    let html = template.html;
    // "$0 still cut" is not a headline: on a nothing-saved tough week the saved
    // stat comes out. (A nothing-saved good week cannot happen — that is tough.)
    if (useTough && saved !== null && saved <= 0) html = removeTableContaining(html, '{{saved_week}}');

    const watch = watchItem(campaigns, target);
    if (!watch) html = replaceBlock(html, 'WATCH BLOCK', '');

    const tip = chooseTip({
      harvested: acts.harvested,
      paused: acts.paused,
      cpcChange,
      watchCampaign: watch ? watch.title : null,
      lastTipKey: typeof lastTip?.['tip'] === 'string' ? lastTip['tip'] : null,
      reportNumber,
    });
    const slot = slotFor(reportNumber, true, (await usesFba(user.db_name)) === true);
    html = replaceBlock(html, 'ROTATING SLOT', slot ? loadFragment(WEEKLY_REPORT.slots[slot]) : '');
    const sourceKey = slot ? `${WEEKLY_REPORT.key}_slot${slot}` : WEEKLY_REPORT.key;

    const weekDate = (d: string) => formatDayMonth(Date.parse(`${d}T12:00:00Z`) / 1000, 'UTC');
    const fields: MergeFields = {
      first_name:      firstNameOf(user),
      company_address: companyAddress(),
      unsubscribe_url: weeklyUnsubscribeUrl(user.id),
      email_prefs_url: emailPreferencesUrl(user.id),
      dashboard_url:   trackUrl(user.id, 'dashboard', sourceKey),
      week_start:      weekDate(week.start),
      week_end:        weekDate(week.end),
      saved_week:      positiveMoney(saved, currency),
      spend:           formatMoney(now.spend, currency),
      sales:           formatMoney(now.sales, currency),
      acos:            now.acos === null ? '-' : formatPercent(now.acos),
      spend_change:    formatChange(spendChange),
      sales_change:    formatChange(salesChange),
      // For ACoS, down is good; the arrow still shows the direction of the number.
      acos_change:     formatChange(acosChange),
      bids_raised:     formatCount(acts.raised),
      bids_lowered:    formatCount(acts.lowered),
      keywords_paused: formatCount(acts.paused),
      new_terms:       formatCount(acts.harvested),
      watch_title:     watch?.title ?? null,
      watch_detail:    watch?.detail ?? null,
      tip_title:       tip.title,
      tip_body:        tip.body,
      week_explanation: explanation,
    };

    const rendered = renderTemplate({ ...template, html }, fields, {
      utm: lifecycleUtm(sourceKey),
      skipUtmFor: [API_URL],
      logoUrl: process.env['LIFECYCLE_LOGO_URL']?.trim() || undefined,
    });
    if (!rendered.ok) return { kind: 'held', reason: `missing: ${rendered.missing.join(', ')}` };
    return { kind: 'send', subject: rendered.subject, html: rendered.html, sourceKey, tipKey: slot === 1 ? tip.key : null };
  },
};
