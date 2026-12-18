/**
 * Tests for the lifecycle sweep — the part that decides, at send time, whether
 * a flow email goes out. Real templates, real schedule, real field resolution;
 * the database, the tenant connection check and SMTP are mocked.
 *
 * THE RULES UNDER TEST (spec section 2)
 *  - exit on behaviour, checked before every send — and when the check cannot
 *    be made, nothing sends;
 *  - unsubscribed users get no marketing email;
 *  - one lifecycle email per local day, a capped email waiting rather than dropped;
 *  - a missing field holds the email;
 *  - skipped emails do not shift the schedule, and a sweep that fell behind skips
 *    stale emails instead of sending a burst.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowStateRow, EmailLogRow } from '../../repositories/lifecycle.repository.js';

const repo = {
  listActiveStates: vi.fn(),
  getActiveState:   vi.fn(),
  listRunLog:       vi.fn(),
  endFlow:          vi.fn(),
  recordOutcome:    vi.fn(),
  countCappedSent:  vi.fn(),
  claimSend:        vi.fn(),
  claimRetry:       vi.fn(),
  markSent:         vi.fn(),
  markFailed:       vi.fn(),
  eventTime:        vi.fn(),
  recentAudits:     vi.fn(),
  lastEventTime:    vi.fn(),
};
const findById        = vi.fn();
const connectionState = vi.fn();
const sendLifecycle   = vi.fn();
const isActivated     = vi.fn();
const planPrice       = vi.fn();
const collectCard     = vi.fn();
const activation      = vi.fn();
const actions         = vi.fn();
const perf            = vi.fn();
const dataThrough     = vi.fn();
const saved           = vi.fn();
const wasted          = vi.fn();
const settingValue    = vi.fn();
const getSubscription = vi.fn();
const fba             = vi.fn();

vi.mock('../../repositories/lifecycle.repository.js', () => ({
  lifecycleRepository: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => repo[k as keyof typeof repo](...a) }),
}));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: (...a: unknown[]) => findById(...a) },
}));
vi.mock('../../lib/tenant-connection.js', () => ({
  getTenantConnectionState: (...a: unknown[]) => connectionState(...a),
}));
vi.mock('../../services/mail.service.js', () => ({
  sendLifecycleEmail: (...a: unknown[]) => sendLifecycle(...a),
  unsubscribeUrl: (id: unknown) => `https://api.bidbison.com/api/v1/unsubscribe?token=u${String(id)}`,
  trackUrl: (id: unknown, type: string, src: string) =>
    `https://api.bidbison.com/api/v1/email-track/click?token=${String(id)}-${type}-${src}`,
}));

vi.mock('../../services/lifecycle-account.service.js', () => ({
  isActivated: (...a: unknown[]) => isActivated(...a),
  planMonthlyPrice: (...a: unknown[]) => planPrice(...a),
  primaryMarketplace: async () => 'ATVPDKIKX0DER',
  currencyFor: () => 'USD',
  fromUsd: async (usd: number) => usd,
  usesFba: (...a: unknown[]) => fba(...a),
}));
vi.mock('../../services/lifecycle-activation.service.js', () => ({
  lifecycleActivationService: { activationChanged: (...a: unknown[]) => activation(...a) },
}));
vi.mock('../../repositories/subscription.repository.js', () => ({
  subscriptionRepository: { getSubscription: (...a: unknown[]) => getSubscription(...a) },
}));
vi.mock('../../services/lifecycle-audit.service.js', () => ({
  wastedSpend: (...a: unknown[]) => wasted(...a),
}));
vi.mock('../../services/lifecycle-metrics.service.js', () => ({
  isoDate: (unix: number, days = 0) => new Date((unix + days * 86_400) * 1000).toISOString().slice(0, 10),
  actionCounts: (...a: unknown[]) => actions(...a),
  performance: (...a: unknown[]) => perf(...a),
  hasReportDataThrough: (...a: unknown[]) => dataThrough(...a),
  savedSpend: (...a: unknown[]) => saved(...a),
}));
vi.mock('../../repositories/app-settings.repository.js', () => ({
  appSettingsRepository: {
    getStripeCollectCard: (...a: unknown[]) => collectCard(...a),
    getValue: (...a: unknown[]) => settingValue(...a),
  },
}));

const { lifecycleSweepService } = await import('../../services/lifecycle-sweep.service.js');

const HOUR = 3600;
const DAY = 24 * HOUR;
// Monday 2026-10-05 10:00 in Los Angeles (the user's marketplace zone below).
const SIGNUP = Date.parse('2026-10-05T17:00:00Z') / 1000;

const state: FlowStateRow = {
  user_id: 7, flow: 1, entry_event: 'signed_up', entered_at: SIGNUP, ended_at: null, end_reason: null, data: null,
};

function user(over: Record<string, unknown> = {}) {
  return {
    id: 7, email: 'asha@example.com', name: 'Asha Rao', first_name: 'Asha', db_name: 'esf_db_x_asha',
    email_subscribed: 1, deleted_at: null, default_marketplace: 'ATVPDKIKX0DER', country_code: 'US',
    ...over,
  };
}

function logRow(key: string, over: Partial<EmailLogRow> = {}): EmailLogRow {
  return { id: 100, email_key: key, status: 'sent', reason: null, attempts: 1, last_attempt_at: SIGNUP, sent_at: SIGNUP, ...over };
}

const sentKeys = () => sendLifecycle.mock.calls.map((c) => (c[0] as { emailKey: string }).emailKey);
const outcomes = () => repo.recordOutcome.mock.calls.map((c) => [(c[0] as { emailKey: string }).emailKey, c[1], c[2]]);

beforeEach(() => {
  vi.stubEnv('LIFECYCLE_FLOWS', '1');
  vi.stubEnv('COMPANY_ADDRESS', '1 Example Street, Springfield');
  vi.stubEnv('LIFECYCLE_VIDEO_URL', 'https://video.example.com/setup');
  vi.stubEnv('LIFECYCLE_JIMI_REPLY_TO', 'jimi@bidbison.com');

  findById.mockResolvedValue(user());
  connectionState.mockResolvedValue({ spApi: false, advertisingApi: false, both: false });
  repo.listRunLog.mockResolvedValue([]);
  repo.countCappedSent.mockResolvedValue(0);
  repo.claimSend.mockResolvedValue(555);
  repo.claimRetry.mockResolvedValue(true);
  repo.endFlow.mockResolvedValue(true);
  repo.recordOutcome.mockResolvedValue(undefined);
  repo.markSent.mockResolvedValue(undefined);
  repo.markFailed.mockResolvedValue(undefined);
  sendLifecycle.mockResolvedValue('<msg-1@ses>');
  isActivated.mockResolvedValue(false);
  planPrice.mockResolvedValue(49);
  collectCard.mockResolvedValue(true);
  activation.mockResolvedValue(undefined);
  repo.eventTime.mockResolvedValue(null);
  repo.recentAudits.mockResolvedValue([]);
  repo.lastEventTime.mockResolvedValue(null);
  fba.mockResolvedValue(true);
  settingValue.mockResolvedValue(null);
  wasted.mockResolvedValue(0);
  getSubscription.mockResolvedValue(null);
});

describe('switch', () => {
  it('does nothing at all while no flow is enabled', async () => {
    vi.stubEnv('LIFECYCLE_FLOWS', '');
    await lifecycleSweepService.run(SIGNUP);
    expect(repo.listActiveStates).not.toHaveBeenCalled();
    expect(sendLifecycle).not.toHaveBeenCalled();
  });
});

describe('flow 1', () => {
  it('sends email 01 the moment the user enters the flow', async () => {
    await lifecycleSweepService.processUser(state, SIGNUP);

    expect(sendLifecycle).toHaveBeenCalledTimes(1);
    const mail = sendLifecycle.mock.calls[0]![0] as Record<string, string>;
    expect(mail['emailKey']).toBe('flow1_email01');
    expect(mail['to']).toBe('asha@example.com');
    expect(mail['subject']).toBe('Welcome to eStore Factory, one step left');
    expect(mail['fromName']).toBe('eStore Factory');
    expect(mail['listUnsubUrl']).toBe('https://api.bidbison.com/api/v1/unsubscribe?token=u7');
    expect(mail['html']).toContain('Welcome, Asha.');
    expect(mail['html']).toContain('token=7-connect-flow1_email01');
    expect(mail['html']).not.toMatch(/\{\{|<!--/);
    expect(repo.markSent).toHaveBeenCalledWith(555, '<msg-1@ses>', SIGNUP);
  });

  it('puts the eStore Factory logo in the header, whatever LIFECYCLE_LOGO_URL says', async () => {
    vi.stubEnv('LIFECYCLE_LOGO_URL', 'https://members.bidbison.com/assets/media/email-logo.png');
    await lifecycleSweepService.processUser(state, SIGNUP);
    const html = (sendLifecycle.mock.calls[0]![0] as { html: string }).html;
    expect(html).toContain('<img src="cid:esf-logo@estorefactory"');
    expect(html).not.toContain('email-logo.png');
    expect(html).not.toContain('Bison</span>');
  });

  it('ends the flow instead of sending once both APIs are connected', async () => {
    connectionState.mockResolvedValue({ spApi: true, advertisingApi: true, both: true });
    await lifecycleSweepService.processUser(state, SIGNUP + DAY);

    expect(repo.endFlow).toHaveBeenCalledWith(7, 1, 'apis_connected', SIGNUP + DAY);
    expect(sendLifecycle).not.toHaveBeenCalled();
  });

  it('keeps a half-connected user (Seller Central only) in the flow', async () => {
    connectionState.mockResolvedValue({ spApi: true, advertisingApi: false, both: false });
    await lifecycleSweepService.processUser(state, SIGNUP);
    expect(sentKeys()).toEqual(['flow1_email01']);
  });

  it('sends nothing when the connection cannot be checked', async () => {
    connectionState.mockResolvedValue(null);
    await lifecycleSweepService.processUser(state, SIGNUP);
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(repo.endFlow).not.toHaveBeenCalled();
  });

  it('touches neither the tenant DB nor SMTP when nothing is due yet', async () => {
    repo.listRunLog.mockResolvedValue([logRow('flow1_email01')]);
    await lifecycleSweepService.processUser(state, SIGNUP + HOUR);
    expect(connectionState).not.toHaveBeenCalled();
    expect(sendLifecycle).not.toHaveBeenCalled();
  });

  it('sends email 02 at +4 hours', async () => {
    repo.listRunLog.mockResolvedValue([logRow('flow1_email01')]);
    await lifecycleSweepService.processUser(state, SIGNUP + 4 * HOUR);
    expect(sentKeys()).toEqual(['flow1_email02']);
  });

  it('signs emails 03 and 06 as Jimi, with replies to a monitored inbox', async () => {
    repo.listRunLog.mockResolvedValue([logRow('flow1_email01'), logRow('flow1_email02')]);
    await lifecycleSweepService.processUser(state, SIGNUP + DAY);

    const mail = sendLifecycle.mock.calls[0]![0] as Record<string, string>;
    expect(mail['emailKey']).toBe('flow1_email03');
    expect(mail['fromName']).toBe('Jimi from eStore Factory');
    expect(mail['replyTo']).toBe('jimi@bidbison.com');
  });

  it('uses the built-in postal address and walkthrough video when none is configured', async () => {
    vi.stubEnv('LIFECYCLE_VIDEO_URL', '');
    vi.stubEnv('COMPANY_ADDRESS', '');
    await lifecycleSweepService.processUser(state, SIGNUP);
    const html = (sendLifecycle.mock.calls[0]![0] as { html: string }).html;
    expect(html).toContain('15233 Ventura Blvd Suite 500, Sherman Oaks, CA 91403');
    expect(html).toContain('href="https://youtu.be/qDJiOmesrFU?utm_source=email');
  });

  it('skips marketing email for an unsubscribed user', async () => {
    findById.mockResolvedValue(user({ email_subscribed: 0 }));
    await lifecycleSweepService.processUser(state, SIGNUP);
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([['flow1_email01', 'skipped', 'unsubscribed from marketing email']]);
  });

  it('waits a day, without logging anything, when today\'s lifecycle email has gone', async () => {
    repo.listRunLog.mockResolvedValue([logRow('flow1_email01'), logRow('flow1_email02')]);
    repo.countCappedSent.mockResolvedValue(1);
    await lifecycleSweepService.processUser(state, SIGNUP + DAY);

    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(repo.recordOutcome).not.toHaveBeenCalled();
    expect(repo.claimSend).not.toHaveBeenCalled();
  });

  it('does not count the entry email against the daily limit', async () => {
    repo.countCappedSent.mockResolvedValue(5);
    await lifecycleSweepService.processUser(state, SIGNUP);
    expect(sentKeys()).toEqual(['flow1_email01']);
    expect(repo.countCappedSent).not.toHaveBeenCalled();
  });

  describe('email 04, a real audit from another seller', () => {
    const DAY4 = SIGNUP + 3 * DAY;
    const audit = (over: Record<string, unknown> = {}) => ({
      currency: 'USD', wasted_spend: 2337.6, zero_sale_keywords: 47, high_acos_campaigns: 9, missed_terms: 12,
      computed_at: DAY4 - 5 * DAY, ...over,
    });
    const before04 = () => repo.listRunLog.mockResolvedValue(['01', '02', '03'].map((n) => logRow(`flow1_email${n}`)));

    it('quotes the newest real audit, money rounded to the nearest 10', async () => {
      before04();
      repo.recentAudits.mockResolvedValue([{ user_id: 31, audit: audit() }]);
      await lifecycleSweepService.processUser(state, DAY4);
      const html = (sendLifecycle.mock.calls[0]![0] as { html: string }).html;
      for (const text of ['$2,340', '47 keywords spending', '9 campaigns running', '12 converting']) expect(html).toContain(text);
    });

    it('prefers an audit in the currency the user will sell in', async () => {
      before04();
      findById.mockResolvedValue(user({ default_marketplace: null, country_code: 'GB' }));
      repo.recentAudits.mockResolvedValue([
        { user_id: 31, audit: audit() },
        { user_id: 32, audit: audit({ currency: 'GBP', wasted_spend: 1204 }) },
      ]);
      await lifecycleSweepService.processUser(state, DAY4);
      expect((sendLifecycle.mock.calls[0]![0] as { html: string }).html).toContain('£1,200');
    });

    it('never quotes the user themself, a stale audit, or one with a zero in it', async () => {
      before04();
      repo.recentAudits.mockResolvedValue([
        { user_id: 7, audit: audit() },                                   // the recipient
        { user_id: 31, audit: audit({ computed_at: DAY4 - 120 * DAY }) },  // too old
        { user_id: 32, audit: audit({ missed_terms: 0 }) },                // a zero
      ]);
      await lifecycleSweepService.processUser(state, DAY4);
      expect(sendLifecycle).not.toHaveBeenCalled();
      expect(outcomes()[0]?.slice(0, 2)).toEqual(['flow1_email04', 'held']);
      expect(String(outcomes()[0]?.[2])).toContain('example_wasted_spend');
    });
  });

  it('after falling behind, skips stale emails and sends only the current one', async () => {
    repo.listRunLog.mockResolvedValue([logRow('flow1_email01')]);
    await lifecycleSweepService.processUser(state, SIGNUP + 5 * DAY);

    expect(outcomes()).toEqual([
      ['flow1_email02', 'skipped', 'superseded by a later email'],
      ['flow1_email03', 'skipped', 'superseded by a later email'],
      ['flow1_email04', 'skipped', 'superseded by a later email'],
    ]);
    expect(sentKeys()).toEqual(['flow1_email05']);
  });

  it('sends the earlier of two emails due at the same moment, and the other next tick', async () => {
    // 22:00 IST signup: email 02 (+4h → 09:00) and email 03 (+1 day 09:00) coincide.
    const late = { ...state, entered_at: Date.parse('2026-10-05T16:30:00Z') / 1000 };
    findById.mockResolvedValue(user({ default_marketplace: 'A21TJRUUN4KGV', country_code: 'IN' }));
    repo.listRunLog.mockResolvedValue([logRow('flow1_email01')]);
    await lifecycleSweepService.processUser(late, Date.parse('2026-10-06T03:30:00Z') / 1000);

    expect(sentKeys()).toEqual(['flow1_email02']);
    expect(repo.recordOutcome).not.toHaveBeenCalled();
  });

  it('records an SMTP failure and retries it on a later tick', async () => {
    sendLifecycle.mockRejectedValueOnce(new Error('SMTP 421'));
    await lifecycleSweepService.processUser(state, SIGNUP);
    expect(repo.markFailed).toHaveBeenCalledWith(555, 'SMTP 421', SIGNUP);

    vi.clearAllMocks();
    sendLifecycle.mockResolvedValue('<msg-2@ses>');
    repo.listRunLog.mockResolvedValue([logRow('flow1_email01', { id: 555, status: 'failed', attempts: 1, last_attempt_at: SIGNUP })]);
    await lifecycleSweepService.processUser(state, SIGNUP + HOUR);

    expect(repo.claimRetry).toHaveBeenCalledWith(555, 3, SIGNUP + HOUR);
    expect(repo.claimSend).not.toHaveBeenCalled();
    expect(sentKeys()).toEqual(['flow1_email01']);
  });

  it('sends nothing when another sweep already claimed the email', async () => {
    repo.claimSend.mockResolvedValue(null);
    await lifecycleSweepService.processUser(state, SIGNUP);
    expect(sendLifecycle).not.toHaveBeenCalled();
  });

  it('closes the flow once every email has a final outcome', async () => {
    repo.listRunLog.mockResolvedValue(['01', '02', '03', '04', '05', '06'].map((n) => logRow(`flow1_email${n}`)));
    await lifecycleSweepService.processUser(state, SIGNUP + 9 * DAY);
    expect(repo.endFlow).toHaveBeenCalledWith(7, 1, 'completed', SIGNUP + 9 * DAY);
  });

  it('keeps the flow open while a send still has retries left', async () => {
    repo.listRunLog.mockResolvedValue([
      ...['01', '02', '03', '04', '05'].map((n) => logRow(`flow1_email${n}`)),
      logRow('flow1_email06', { status: 'failed', attempts: 1, last_attempt_at: SIGNUP + 9 * DAY }),
    ]);
    await lifecycleSweepService.processUser(state, SIGNUP + 9 * DAY);
    expect(repo.endFlow).not.toHaveBeenCalled();
  });

  it('ends the flow for a deleted user', async () => {
    findById.mockResolvedValue(user({ deleted_at: SIGNUP }));
    await lifecycleSweepService.processUser(state, SIGNUP);
    expect(repo.endFlow).toHaveBeenCalledWith(7, 1, 'user_deleted', SIGNUP);
    expect(sendLifecycle).not.toHaveBeenCalled();
  });
});

describe('run', () => {
  it('keeps going past a user whose processing throws', async () => {
    repo.listActiveStates.mockResolvedValue([state, { ...state, user_id: 8 }]);
    findById.mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce(user({ id: 8 }));
    await lifecycleSweepService.run(SIGNUP);
    expect(repo.listActiveStates).toHaveBeenCalledWith([1]);
    expect(sendLifecycle).toHaveBeenCalledTimes(1);
  });
});

describe('flow 2', () => {
  // Audit at 16:00 PDT on Mon 2026-10-05; connected two days earlier.
  const AUDIT = Date.parse('2026-10-05T23:00:00Z') / 1000;
  const audit = {
    marketplace_id: 'ATVPDKIKX0DER', currency: 'USD', wasted_spend: 2340.4, zero_sale_keywords: 47,
    worst_keyword: 'kids toys', worst_keyword_spend: 310.5, worst_keyword_clicks: 120,
    high_acos_campaigns: 9, target_acos: 30, missed_terms: 12, monthly_ad_spend: 10_000, computed_at: AUDIT,
  };
  const flow2State = (data: Record<string, unknown> = { audit }): FlowStateRow => ({
    user_id: 7, flow: 2, entry_event: 'audit_ready', entered_at: AUDIT, ended_at: null, end_reason: null, data,
  });
  const sentAt = (...keys: string[]) => keys.map((k) => logRow(k));

  beforeEach(() => {
    vi.stubEnv('LIFECYCLE_FLOWS', '1,2');
    findById.mockResolvedValue(user({ connected_at: AUDIT - 2 * DAY }));
  });

  it('sends 01 straight away, with the audit numbers in the marketplace currency', async () => {
    await lifecycleSweepService.processUser(flow2State(), AUDIT);

    const mail = sendLifecycle.mock.calls[0]![0] as Record<string, string>;
    expect(mail['emailKey']).toBe('flow2_email01');
    expect(mail['subject']).toBe('Your ad audit is ready: $2,340 found');
    for (const text of ['$2,340', '47 keywords spending', '9 campaigns running above', '12 converting']) expect(mail['html']).toContain(text);
    expect(mail['html']).toContain('token=7-activate-flow2_email01');
    expect(mail['html']).toContain('token=7-dashboard-flow2_email01');
  });

  it('ends the flow once the user has a card and automation on, and hands over to flow 3', async () => {
    isActivated.mockResolvedValue(true);
    await lifecycleSweepService.processUser(flow2State(), AUDIT + 2 * DAY);
    expect(repo.endFlow).toHaveBeenCalledWith(7, 2, 'card_added', AUDIT + 2 * DAY);
    expect(activation).toHaveBeenCalledWith(7);
    expect(sendLifecycle).not.toHaveBeenCalled();
  });

  it('sends nothing while Stripe or the tenant DB cannot say', async () => {
    isActivated.mockResolvedValue(null);
    await lifecycleSweepService.processUser(flow2State(), AUDIT);
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(repo.endFlow).not.toHaveBeenCalled();
  });

  it('holds 01 when an audit number is zero, rather than saying "0 found"', async () => {
    await lifecycleSweepService.processUser(flow2State({ audit: { ...audit, missed_terms: 0 } }), AUDIT);
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([['flow2_email01', 'held', 'missing: missed_terms']]);
  });

  it('in no-card mode, names the end of the trial the user is already on', async () => {
    collectCard.mockResolvedValue(false);
    getSubscription.mockResolvedValue({ trial_end: Date.parse('2026-12-30T12:00:00Z') / 1000 });
    await lifecycleSweepService.processUser(flow2State(), AUDIT);
    const html = (sendLifecycle.mock.calls[0]![0] as { html: string }).html;
    expect(html).toContain("You're already on your free trial until 30 Dec");
    expect(html).not.toContain('14 day free trial');
  });

  it('in no-card mode, leaves the date out, still sending, when the trial end is unknown', async () => {
    collectCard.mockResolvedValue(false);
    await lifecycleSweepService.processUser(flow2State(), AUDIT);
    const html = (sendLifecycle.mock.calls[0]![0] as { html: string }).html;
    expect(html).toContain("You're already on your free trial, and you won't be charged before it ends.");
    expect(html).not.toMatch(/\{\{|14 day free trial/);
  });

  it('02 names the worst keyword in its subject', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('flow2_email01'));
    await lifecycleSweepService.processUser(flow2State(), AUDIT + 2 * DAY);
    const mail = sendLifecycle.mock.calls[0]![0] as Record<string, string>;
    expect(mail['subject']).toBe('kids toys spent $311 and sold nothing');
  });

  it('skips 02 when the audit found no zero-sale keyword', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('flow2_email01'));
    await lifecycleSweepService.processUser(
      flow2State({ audit: { ...audit, worst_keyword: null, worst_keyword_spend: null, worst_keyword_clicks: null } }),
      AUDIT + 2 * DAY,
    );
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([['flow2_email02', 'skipped', 'no zero-sale keyword in the audit']]);
  });

  it('03 estimates the leak from the days since connecting', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('flow2_email01', 'flow2_email02'));
    await lifecycleSweepService.processUser(flow2State(), AUDIT + 4 * DAY);
    const mail = sendLifecycle.mock.calls[0]![0] as Record<string, string>;
    // connected 6 days before this send: 2340.4 / 30 x 6 = 468.08
    expect(mail['subject']).toBe('About $468 leaked since you connected');
  });

  it('05 compares a 3%-above-$10K tool with the flat fee', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('flow2_email01', 'flow2_email02', 'flow2_email03', 'flow2_email04'));
    await lifecycleSweepService.processUser(flow2State({ audit: { ...audit, monthly_ad_spend: 25_000 } }), AUDIT + 8 * DAY);
    const html = (sendLifecycle.mock.calls[0]![0] as { html: string }).html;
    // 3% x (25,000 - 10,000) x 12 = 5,400 vs 49 x 12 = 588 -> keeps 4,812
    expect(html).toContain('A tool charging 3% of ad spend above $10K');
    expect(html).toContain('once you pass $10K a month');
    for (const text of ['$5,400', '$588', '$4,812', '$25,000']) expect(html).toContain(text);
  });

  it('skips 05 for a seller spending under $10K a month', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('flow2_email01', 'flow2_email02', 'flow2_email03', 'flow2_email04'));
    await lifecycleSweepService.processUser(flow2State(), AUDIT + 8 * DAY); // 10,000: not over
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(outcomes()[0]?.slice(0, 2)).toEqual(['flow2_email05', 'skipped']);
  });

  it('skips 05 when the flat fee would not actually be cheaper', async () => {
    planPrice.mockResolvedValue(1_000); // 12,000 a year vs 5,400
    repo.listRunLog.mockResolvedValue(sentAt('flow2_email01', 'flow2_email02', 'flow2_email03', 'flow2_email04'));
    await lifecycleSweepService.processUser(flow2State({ audit: { ...audit, monthly_ad_spend: 25_000 } }), AUDIT + 8 * DAY);
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([['flow2_email05', 'skipped', 'BidBison would not save this account money']]);
  });

  it("06 is Jimi's note and needs no audit data", async () => {
    repo.listRunLog.mockResolvedValue(sentAt('flow2_email01', 'flow2_email02', 'flow2_email03', 'flow2_email04', 'flow2_email05'));
    await lifecycleSweepService.processUser(flow2State({}), AUDIT + 11 * DAY);
    const mail = sendLifecycle.mock.calls[0]![0] as Record<string, string>;
    expect(mail['emailKey']).toBe('flow2_email06');
    expect(mail['fromName']).toBe('Jimi from eStore Factory');
  });
});

describe('flow 3', () => {
  // card_added at 11:00 PDT on Mon 2026-10-05.
  const CARD = Date.parse('2026-10-05T18:00:00Z') / 1000;
  const flow3State: FlowStateRow = {
    user_id: 7, flow: 3, entry_event: 'card_added', entered_at: CARD, ended_at: null, end_reason: null, data: null,
  };
  const sentAt = (...nums: string[]) => nums.map((n) => logRow(`flow3_email${n}`));

  beforeEach(() => {
    vi.stubEnv('LIFECYCLE_FLOWS', '1,2,3');
    findById.mockResolvedValue(user({ stripe_status: 'trialing' }));
    connectionState.mockResolvedValue({ spApi: true, advertisingApi: true, both: true });
    dataThrough.mockResolvedValue(true);
    actions.mockResolvedValue({ raised: 14, lowered: 32, paused: 6, harvested: 5 });
    perf.mockImplementation(async (_db: string, _m: string, w: { start: string }) =>
      w.start === '2026-09-28' ? { spend: 900, sales: 2000, acos: 45 } : { spend: 800, sales: 2400, acos: 33.3 });
    saved.mockResolvedValue(212);
  });

  it('sends 01 the moment automation and a card are both on', async () => {
    await lifecycleSweepService.processUser(flow3State, CARD);
    const mail = sendLifecycle.mock.calls[0]![0] as Record<string, string>;
    expect(mail['emailKey']).toBe('flow3_email01');
    expect(mail['subject']).toBe('eStore Factory is now managing your bids');
  });

  it('ends when the user cancels or the subscription ends', async () => {
    findById.mockResolvedValue(user({ stripe_status: 'canceling' }));
    await lifecycleSweepService.processUser(flow3State, CARD);
    expect(repo.endFlow).toHaveBeenCalledWith(7, 3, 'cancel_requested', CARD);

    vi.clearAllMocks();
    repo.endFlow.mockResolvedValue(true);
    findById.mockResolvedValue(user({ stripe_status: 'inactive' }));
    await lifecycleSweepService.processUser(flow3State, CARD);
    expect(repo.endFlow).toHaveBeenCalledWith(7, 3, 'subscription_ended', CARD);
  });

  it('pauses, sends and logs nothing, while a payment has failed or Amazon is disconnected', async () => {
    findById.mockResolvedValue(user({ stripe_status: 'past_due' }));
    await lifecycleSweepService.processUser(flow3State, CARD);

    findById.mockResolvedValue(user({ stripe_status: 'active' }));
    connectionState.mockResolvedValue({ spApi: true, advertisingApi: false, both: false });
    await lifecycleSweepService.processUser(flow3State, CARD);

    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(repo.recordOutcome).not.toHaveBeenCalled();
    expect(repo.endFlow).not.toHaveBeenCalled();
  });

  it("02 names the app's real presets", async () => {
    repo.listRunLog.mockResolvedValue(sentAt('01'));
    await lifecycleSweepService.processUser(flow3State, CARD + 2 * DAY);
    const html = (sendLifecycle.mock.calls[0]![0] as { html: string }).html;
    for (const name of ['New Launch', 'Scale Winners', 'Maintain ACoS', 'Reduce ACoS', 'Liquidate / Clear Stock']) {
      expect(html).toContain(name);
    }
    expect(html).not.toMatch(/>Growth<|>Balanced<|>Profit</);
  });

  it('leaves Jimi\'s reply-to to mail.service (the eStore Factory inbox) by default', async () => {
    vi.stubEnv('LIFECYCLE_JIMI_REPLY_TO', '');
    vi.stubEnv('SUPPORT_EMAIL', 'support@bidbison.com');
    // F3-09 is held for its own reasons, so this checks through flow 1's Jimi email (03).
    findById.mockResolvedValue(user());
    repo.listRunLog.mockResolvedValue([logRow('flow1_email01'), logRow('flow1_email02')]);
    connectionState.mockResolvedValue({ spApi: false, advertisingApi: false, both: false });
    await lifecycleSweepService.processUser(state, SIGNUP + DAY);
    // undefined here: send() then sets Reply-To to ESF_FROM_EMAIL (support@estorefactory.com).
    expect((sendLifecycle.mock.calls[0]![0] as { replyTo?: string }).replyTo).toBeUndefined();
  });

  it('03 quotes the first week against the week before', async () => {
    vi.stubEnv('LIFECYCLE_APPROVED_EMAILS', 'flow3_email02');
    repo.listRunLog.mockResolvedValue(sentAt('01', '02'));
    await lifecycleSweepService.processUser(flow3State, CARD + 7 * DAY);

    const mail = sendLifecycle.mock.calls[0]![0] as Record<string, string>;
    expect(mail['emailKey']).toBe('flow3_email03');
    // 14 raised + 32 lowered = 46 changes; 6 paused + 32 lowered = 38; ACoS 45.0% → 33.3%
    for (const text of ['$212', '46 bid adjustments', '38 bleeding keywords', '5 converting', '45.0%', '33.3%']) {
      expect(mail['html']).toContain(text);
    }
    expect(actions.mock.calls[0]?.[2]).toEqual({ start: '2026-10-05', end: '2026-10-11' });
  });

  it('03 uses the honest copy when nothing was saved', async () => {
    saved.mockResolvedValue(0);
    repo.listRunLog.mockResolvedValue(sentAt('01', '02'));
    await lifecycleSweepService.processUser(flow3State, CARD + 7 * DAY);

    const html = (sendLifecycle.mock.calls[0]![0] as { html: string }).html;
    expect(html).toContain('Week one was mostly clean up. eStore Factory made 46 adjustments');
    expect(html).not.toContain('spend cut from keywords');
  });

  it('03 uses the honest copy when ACoS rose', async () => {
    perf.mockImplementation(async (_db: string, _m: string, w: { start: string }) =>
      w.start === '2026-09-28' ? { spend: 900, sales: 3000, acos: 30 } : { spend: 900, sales: 2000, acos: 45 });
    repo.listRunLog.mockResolvedValue(sentAt('01', '02'));
    await lifecycleSweepService.processUser(flow3State, CARD + 7 * DAY);
    expect((sendLifecycle.mock.calls[0]![0] as { html: string }).html).toContain('Week one was mostly clean up.');
  });

  it('03 is held while "saved" has no agreed formula', async () => {
    saved.mockResolvedValue(null);
    repo.listRunLog.mockResolvedValue(sentAt('01', '02'));
    await lifecycleSweepService.processUser(flow3State, CARD + 7 * DAY);
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([['flow3_email03', 'held', 'missing: saved_week1']]);
  });

  it('03 waits, logging nothing, until week 1 reports are in, then gives up after six days', async () => {
    dataThrough.mockResolvedValue(false);
    repo.listRunLog.mockResolvedValue(sentAt('01', '02'));
    await lifecycleSweepService.processUser(flow3State, CARD + 9 * DAY);
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(repo.recordOutcome).not.toHaveBeenCalled();

    await lifecycleSweepService.processUser(flow3State, CARD + 13 * DAY + 2 * HOUR);
    expect(outcomes()).toEqual([['flow3_email03', 'skipped', 'gave up waiting: week 1 reports are not in yet']]);
  });

  it('sends the SellerQI cross sell to everyone, and Refunzo only to FBA sellers', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('01', '02', '03', '04'));
    await lifecycleSweepService.processUser(flow3State, CARD + 21 * DAY);
    expect(sentKeys()).toEqual(['flow3_email05']);

    vi.clearAllMocks();
    repo.recordOutcome.mockResolvedValue(undefined);
    fba.mockResolvedValue(false);
    repo.listRunLog.mockResolvedValue(sentAt('01', '02', '03', '04', '05'));
    await lifecycleSweepService.processUser(flow3State, CARD + 30 * DAY);
    expect(outcomes()).toEqual([['flow3_email06', 'skipped', 'seller does not use FBA']]);
  });

  it('07 is hidden until annual plans can be bought, and the flow carries on past it', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('01', '02', '03', '04', '05', '06'));
    await lifecycleSweepService.processUser(flow3State, CARD + 45 * DAY);
    expect(outcomes()).toEqual([['flow3_email07', 'skipped', 'hidden until annual plans can be bought']]);
    expect(sendLifecycle).not.toHaveBeenCalled();
  });

  it('skips 08 while there is no referral program', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('01', '02', '03', '04', '05', '06', '07'));
    await lifecycleSweepService.processUser(flow3State, CARD + 60 * DAY);
    expect(outcomes()).toEqual([['flow3_email08', 'skipped', 'the referral program is not live']]);
  });

  it('09 asks for a G2 review, unless the seller asked support for help lately', async () => {
    repo.eventTime.mockResolvedValue(CARD);
    saved.mockResolvedValue(1_250);
    repo.listRunLog.mockResolvedValue(sentAt('01', '02', '03', '04', '05', '06', '07', '08'));
    await lifecycleSweepService.processUser(flow3State, CARD + 75 * DAY);
    const html = (sendLifecycle.mock.calls[0]![0] as { html: string }).html;
    expect(html).toContain('$1,250');
    expect(html).toContain('href="https://www.g2.com/sellers/bidbison?utm_source=email');

    vi.clearAllMocks();
    repo.recordOutcome.mockResolvedValue(undefined);
    repo.lastEventTime.mockResolvedValue(CARD + 70 * DAY);
    repo.listRunLog.mockResolvedValue(sentAt('01', '02', '03', '04', '05', '06', '07', '08'));
    await lifecycleSweepService.processUser(flow3State, CARD + 75 * DAY);
    expect(outcomes()).toEqual([['flow3_email09', 'skipped', 'asked support for help in the last two weeks']]);
  });
});

describe('flow 4', () => {
  const REQ = Date.parse('2026-10-05T18:00:00Z') / 1000;      // cancel request, Mon 11:00 PDT
  const CANCEL = Date.parse('2026-10-20T07:00:00Z') / 1000;   // paid period ends
  const run = (data: Record<string, unknown> = {}): FlowStateRow => ({
    user_id: 7, flow: 4, entry_event: 'cancel_requested', entered_at: REQ, ended_at: null, end_reason: null,
    data: { cancel_date: CANCEL, ...data },
  });
  const sentAt = (...keys: string[]) => keys.map((k) => logRow(`flow4_email${k}`));
  const mail = () => sendLifecycle.mock.calls[0]![0] as Record<string, string | undefined>;

  beforeEach(() => {
    vi.stubEnv('LIFECYCLE_FLOWS', '1,2,3,4');
    findById.mockResolvedValue(user({ stripe_status: 'canceling' }));
  });

  it('01 goes at once: no pause option, no empty stats, and a one-click confirm link', async () => {
    await lifecycleSweepService.processUser(run(), REQ);
    const m = mail();
    expect(m['emailKey']).toBe('flow4_email01');
    expect(m['subject']).toBe("Before you go, here's what eStore Factory did for you");
    expect(m['html']).toContain('It goes through on 20 Oct.');
    expect(m['html']).not.toContain('Pause for a month');
    expect(m['html']).not.toContain('bid adjustments made');
    expect(m['html']).toMatch(/href="https:\/\/api\.bidbison\.com\/api\/v1\/lifecycle\/cancel\/confirm\?token=[^"]+"/);
    expect(m['html']).not.toMatch(/\{\{|<!--/);
  });

  it('01 shows what BidBison did when every number is known', async () => {
    vi.stubEnv('LIFECYCLE_MINUTES_PER_BID_CHANGE', '2');
    repo.eventTime.mockResolvedValue(REQ - 30 * DAY);
    saved.mockResolvedValue(640);
    actions.mockResolvedValue({ raised: 40, lowered: 80, paused: 10, harvested: 4 });
    await lifecycleSweepService.processUser(run(), REQ);
    const html = mail()['html']!;
    // 120 changes × 2 min = 4 hours; paused or lowered = 90
    for (const text of ['$640', '120 bid adjustments', '90 bleeding keywords', 'About 4 hours']) expect(html).toContain(text);
  });

  it('ends the flow when the user reactivates', async () => {
    findById.mockResolvedValue(user({ stripe_status: 'active' }));
    await lifecycleSweepService.processUser(run(), REQ);
    expect(repo.endFlow).toHaveBeenCalledWith(7, 4, 'reactivated', REQ);
    expect(sendLifecycle).not.toHaveBeenCalled();
  });

  it('02 is transactional: it reaches an unsubscribed user, with no List-Unsubscribe header', async () => {
    findById.mockResolvedValue(user({ stripe_status: 'canceling', email_subscribed: 0 }));
    repo.listRunLog.mockResolvedValue(sentAt('01'));
    await lifecycleSweepService.processUser(run(), REQ + DAY);
    const m = mail();
    expect(m['emailKey']).toBe('flow4_email02');
    expect(m['subject']).toBe('Your cancellation is confirmed');
    expect(m['listUnsubUrl']).toBeUndefined();
    expect(m['html']).toContain('/api/v1/lifecycle/cancel/reason?token=');
  });

  it('02 goes as soon as the confirm link is clicked', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('01'));
    await lifecycleSweepService.processUser(run({ finalised_at: REQ + 600 }), REQ + 601);
    expect(mail()['emailKey']).toBe('flow4_email02');
  });

  it('sends the 03 for the reason given, Jimi signs the "results" one', async () => {
    const reasonAt = REQ + 3 * HOUR;
    repo.listRunLog.mockResolvedValue(sentAt('01', '02'));
    await lifecycleSweepService.processUser(run({ reason: 'results', reason_at: reasonAt }), REQ + DAY);
    // 03a is checked first and skipped (not its reason); the next tick reaches 03b.
    expect(outcomes()).toEqual([['flow4_email03a', 'skipped', 'cancel reason is not "price"']]);

    vi.clearAllMocks();
    repo.listRunLog.mockResolvedValue([...sentAt('01', '02'), logRow('flow4_email03a', { status: 'skipped' })]);
    await lifecycleSweepService.processUser(run({ reason: 'results', reason_at: reasonAt }), REQ + DAY);
    expect(mail()['emailKey']).toBe('flow4_email03b');
    expect(mail()['fromName']).toBe('Jimi from eStore Factory');
  });

  it('05 answers the reason they gave, and is skipped for "something else"', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('01', '02', '03a', '03b', '03c', '03d'));
    await lifecycleSweepService.processUser(run({ reason: 'complex' }), CANCEL + 30 * DAY + 12 * HOUR);
    const m = mail();
    expect(m['subject']).toBe('About what you told us when you left');
    expect(m['html']).toContain('It was too complicated to set up or use');
    expect(m['html']).toContain('You don&#39;t have to set it up alone.'); // apostrophe HTML-escaped
    expect(m['html']).not.toContain('We fixed it');

    vi.clearAllMocks();
    repo.listRunLog.mockResolvedValue(sentAt('01', '02', '03a', '03b', '03c', '03d'));
    await lifecycleSweepService.processUser(run({ reason: 'other' }), CANCEL + 30 * DAY + 12 * HOUR);
    expect(outcomes()).toEqual([['flow4_email05', 'skipped', 'no tailored answer for their reason']]);
  });

  it('03a (the annual offer) is hidden until annual plans can be bought', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('01', '02'));
    await lifecycleSweepService.processUser(run({ reason: 'price', reason_at: REQ + HOUR }), REQ + 2 * DAY);
    expect(outcomes()[0]?.slice(0, 2)).toEqual(['flow4_email03a', 'skipped']);
    expect(String(outcomes()[0]?.[2])).toContain('hidden until annual plans can be bought');
  });

  it('06 is hidden until a free-month offer is approved', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('01', '02', '03a', '03b', '03c', '03d', '05'));
    await lifecycleSweepService.processUser(run({ reason: 'price' }), CANCEL + 60 * DAY + 12 * HOUR);
    expect(outcomes()).toEqual([['flow4_email06', 'skipped', 'hidden until a free-month win-back offer is approved']]);
  });
});

