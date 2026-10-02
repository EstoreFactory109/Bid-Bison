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
};
const findById        = vi.fn();
const connectionState = vi.fn();
const sendLifecycle   = vi.fn();
const isActivated     = vi.fn();
const planPrice       = vi.fn();
const collectCard     = vi.fn();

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
}));
vi.mock('../../repositories/app-settings.repository.js', () => ({
  appSettingsRepository: { getStripeCollectCard: (...a: unknown[]) => collectCard(...a) },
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
    expect(mail['subject']).toBe('Welcome to BidBison, one step left');
    expect(mail['fromName']).toBe('Bid Bison');
    expect(mail['listUnsubUrl']).toBe('https://api.bidbison.com/api/v1/unsubscribe?token=u7');
    expect(mail['html']).toContain('Welcome, Asha.');
    expect(mail['html']).toContain('token=7-connect-flow1_email01');
    expect(mail['html']).not.toMatch(/\{\{|<!--/);
    expect(repo.markSent).toHaveBeenCalledWith(555, '<msg-1@ses>', SIGNUP);
  });

  it('puts the configured logo in the header instead of the text wordmark', async () => {
    vi.stubEnv('LIFECYCLE_LOGO_URL', 'https://members.bidbison.com/assets/media/email-logo.png');
    await lifecycleSweepService.processUser(state, SIGNUP);
    const html = (sendLifecycle.mock.calls[0]![0] as { html: string }).html;
    expect(html).toContain('<img src="https://members.bidbison.com/assets/media/email-logo.png"');
    expect(html).not.toContain('Bid<span style="color:#E8A33D;">Bison</span>');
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
    expect(mail['fromName']).toBe('Jimi from BidBison');
    expect(mail['replyTo']).toBe('jimi@bidbison.com');
  });

  it('holds the email and names the missing field instead of sending it half-filled', async () => {
    vi.stubEnv('LIFECYCLE_VIDEO_URL', '');
    await lifecycleSweepService.processUser(state, SIGNUP);

    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([['flow1_email01', 'held', 'missing: video_url']]);
  });

  it('skips marketing email for an unsubscribed user', async () => {
    findById.mockResolvedValue(user({ email_subscribed: 0 }));
    await lifecycleSweepService.processUser(state, SIGNUP);
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([['flow1_email01', 'skipped', 'unsubscribed from marketing email']]);
  });

  it('waits a day — without logging anything — when today\'s lifecycle email has gone', async () => {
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

  it('skips email 04 (blocked until it has real figures) and leaves the schedule alone', async () => {
    repo.listRunLog.mockResolvedValue(['01', '02', '03'].map((n) => logRow(`flow1_email${n}`)));
    await lifecycleSweepService.processUser(state, SIGNUP + 3 * DAY);

    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(outcomes()[0]?.slice(0, 2)).toEqual(['flow1_email04', 'skipped']);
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

  it('ends the flow once the user has a card and automation on', async () => {
    isActivated.mockResolvedValue(true);
    await lifecycleSweepService.processUser(flow2State(), AUDIT + 2 * DAY);
    expect(repo.endFlow).toHaveBeenCalledWith(7, 2, 'card_added', AUDIT + 2 * DAY);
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

  it('holds the trial-copy emails in no-card mode', async () => {
    collectCard.mockResolvedValue(false);
    await lifecycleSweepService.processUser(flow2State(), AUDIT);
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(outcomes()[0]?.slice(0, 2)).toEqual(['flow2_email01', 'held']);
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

  it('05 compares a percent-of-spend tool with the flat fee', async () => {
    vi.stubEnv('LIFECYCLE_PCT_RATE', '3');
    repo.listRunLog.mockResolvedValue(sentAt('flow2_email01', 'flow2_email02', 'flow2_email03', 'flow2_email04'));
    await lifecycleSweepService.processUser(flow2State(), AUDIT + 8 * DAY);
    const html = (sendLifecycle.mock.calls[0]![0] as { html: string }).html;
    // 10,000 x 3% x 12 = 3,600 vs 49 x 12 = 588 -> keeps 3,012
    for (const text of ['3.0%', '$3,600', '$588', '$3,012', '$10,000']) expect(html).toContain(text);
  });

  it('holds 05 until the competitor rate is configured', async () => {
    repo.listRunLog.mockResolvedValue(sentAt('flow2_email01', 'flow2_email02', 'flow2_email03', 'flow2_email04'));
    await lifecycleSweepService.processUser(flow2State(), AUDIT + 8 * DAY);
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(outcomes()[0]?.[0]).toBe('flow2_email05');
    expect(outcomes()[0]?.[1]).toBe('held');
    expect(String(outcomes()[0]?.[2])).toContain('pct_rate');
  });

  it('skips 05 when the flat fee would not actually be cheaper', async () => {
    vi.stubEnv('LIFECYCLE_PCT_RATE', '3');
    planPrice.mockResolvedValue(400);
    repo.listRunLog.mockResolvedValue(sentAt('flow2_email01', 'flow2_email02', 'flow2_email03', 'flow2_email04'));
    await lifecycleSweepService.processUser(flow2State(), AUDIT + 8 * DAY);
    expect(sendLifecycle).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([['flow2_email05', 'skipped', 'BidBison would not save this account money']]);
  });

  it("06 is Jimi's note and needs no audit data", async () => {
    repo.listRunLog.mockResolvedValue(sentAt('flow2_email01', 'flow2_email02', 'flow2_email03', 'flow2_email04', 'flow2_email05'));
    await lifecycleSweepService.processUser(flow2State({}), AUDIT + 11 * DAY);
    const mail = sendLifecycle.mock.calls[0]![0] as Record<string, string>;
    expect(mail['emailKey']).toBe('flow2_email06');
    expect(mail['fromName']).toBe('Jimi from BidBison');
  });
});
