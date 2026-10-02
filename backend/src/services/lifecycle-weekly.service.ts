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
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { getTenantConnectionState } from '../lib/tenant-connection.js';
import { currencyFor, isLifecycleAccount, primaryMarketplace, targetAcos } from './lifecycle-account.service.js';
import { actionCounts, campaignRows, performance, savedSpend, type CampaignPerformance } from './lifecycle-metrics.service.js';
import { loadFragment, loadTemplate, removeTableContaining, renderTemplate, replaceBlock, type MergeFields } from './email-template.service.js';
import { firstNameOf } from './lifecycle-fields.service.js';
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

const API_URL = process.env['API_URL'] ?? 'https://api.bidbison.com';
const LIVE_STATUSES = new Set(['trialing', 'active', 'canceling']);
export const TIP_BANK_KEY = 'lifecycle_tip_bank';

const nowUnix = () => Math.floor(Date.now() / 1000);

export interface Tip { title: string; body: string }

/** The tip bank (spec: slot 1 "needs a bank of real tips"), kept in app_settings as JSON. */
async function tipBank(): Promise<Tip[]> {
  const raw = await appSettingsRepository.getValue(TIP_BANK_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((t): t is Tip => !!t && typeof t.title === 'string' && typeof t.body === 'string' && !!t.title && !!t.body)
      : [];
  } catch {
    return [];
  }
}

/**
 * Which rotating slot report `n` carries: report number mod 5 (1 → slot 1 …
 * 0 → slot 5), each falling back to slot 1 when its own content cannot go out.
 * None of slots 2-5 can yet: there is no SellerQI or Refunzo customer list to
 * keep their users out, no referral program, and no real case study.
 */
export function slotFor(reportNumber: number, hasTip: boolean): 1 | 2 | 3 | 4 | 5 | null {
  const wanted = (reportNumber % 5 || 5) as 1 | 2 | 3 | 4 | 5;
  const available: Record<2 | 3 | 4 | 5, boolean> = { 2: false, 3: false, 4: false, 5: false };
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
  | { kind: 'send'; subject: string; html: string; sourceKey: string }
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
      logger.warn(`lifecycle: held weekly report ${key} for user ${user.id} — ${report.reason}`);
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
        fromName: 'Bid Bison',
        listUnsubUrl: weeklyUnsubscribeUrl(user.id),
        emailKey: report.sourceKey,
      });
      await lifecycleRepository.markSent(logId, messageId, now);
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
    const [acts, now, before, saved, campaigns, target, tips] = await Promise.all([
      actionCounts(user.db_name, marketplaceId, week),
      performance(user.db_name, marketplaceId, week),
      performance(user.db_name, marketplaceId, prior),
      savedSpend(user.db_name, marketplaceId, activatedAt, week),
      campaignRows(user.db_name, marketplaceId, week),
      targetAcos(user.db_name, marketplaceId),
      tipBank(),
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

    const tip = tips.length ? tips[(reportNumber - 1) % tips.length]! : null;
    const slot = slotFor(reportNumber, tip !== null);
    html = replaceBlock(html, 'ROTATING SLOT', slot ? loadFragment(WEEKLY_REPORT.slots[slot]) : '');
    const sourceKey = slot ? `${WEEKLY_REPORT.key}_slot${slot}` : WEEKLY_REPORT.key;

    const weekDate = (d: string) => formatDayMonth(Date.parse(`${d}T12:00:00Z`) / 1000, 'UTC');
    const fields: MergeFields = {
      first_name:      firstNameOf(user),
      company_address: process.env['COMPANY_ADDRESS']?.trim() || null,
      unsubscribe_url: weeklyUnsubscribeUrl(user.id),
      email_prefs_url: emailPreferencesUrl(user.id),
      dashboard_url:   trackUrl(user.id, 'dashboard', sourceKey),
      week_start:      weekDate(week.start),
      week_end:        weekDate(week.end),
      saved_week:      positiveMoney(saved, currency),
      spend:           formatMoney(now.spend, currency),
      sales:           formatMoney(now.sales, currency),
      acos:            now.acos === null ? '—' : formatPercent(now.acos),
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
      tip_title:       tip?.title ?? null,
      tip_body:        tip?.body ?? null,
      week_explanation: explanation,
    };

    const rendered = renderTemplate({ ...template, html }, fields, {
      utm: lifecycleUtm(sourceKey),
      skipUtmFor: [API_URL],
      logoUrl: process.env['LIFECYCLE_LOGO_URL']?.trim() || undefined,
    });
    if (!rendered.ok) return { kind: 'held', reason: `missing: ${rendered.missing.join(', ')}` };
    return { kind: 'send', subject: rendered.subject, html: rendered.html, sourceKey };
  },
};
