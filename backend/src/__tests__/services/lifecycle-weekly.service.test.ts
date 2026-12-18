/**
 * Tests for flow 5, the weekly report. Real templates are rendered; the data,
 * the database and SMTP are mocked.
 *
 * WHAT IS PINNED
 *  - timing: Monday 08:00 in the user's zone, the previous Monday–Sunday, never
 *    before the first Monday 5+ days after flow 3 email 03, never sent late;
 *  - audience: live subscriptions only; paused (no send, no log) while payment
 *    has failed or Amazon is disconnected; its own opt-out, which a marketing
 *    unsubscribe does not trigger;
 *  - content: good vs tough template by the 10% rule (and "saved nothing"), the
 *    watch block only with a real item, the rotating slot by report number with
 *    its fallback — and never an unfilled merge tag or a build note.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const repo = {
  listActivatedUsers: vi.fn(),
  getLogRow: vi.fn(),
  lastSentAt: vi.fn(),
  countSentWithPrefix: vi.fn(),
  lastEventPayload: vi.fn(),
  recordEvent: vi.fn(),
  recordOutcome: vi.fn(),
  claimSend: vi.fn(),
  claimRetry: vi.fn(),
  markSent: vi.fn(),
  markFailed: vi.fn(),
};
const findById = vi.fn();
const getValue = vi.fn();
const connection = vi.fn();
const target = vi.fn();
const actions = vi.fn();
const rows = vi.fn();
const perf = vi.fn();
const saved = vi.fn();
const send = vi.fn();

vi.mock('../../repositories/lifecycle.repository.js', () => ({
  lifecycleRepository: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => repo[k as keyof typeof repo](...a) }),
}));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: (...a: unknown[]) => findById(...a) },
}));
vi.mock('../../repositories/app-settings.repository.js', () => ({
  appSettingsRepository: { getValue: (...a: unknown[]) => getValue(...a), getStripeCollectCard: async () => true },
}));
vi.mock('../../lib/tenant-connection.js', () => ({
  getTenantConnectionState: (...a: unknown[]) => connection(...a),
}));
vi.mock('../../services/lifecycle-account.service.js', () => ({
  isLifecycleAccount: (u: { user_type: number; parent: number }) => u.user_type === 3 && !u.parent,
  primaryMarketplace: async () => 'ATVPDKIKX0DER',
  currencyFor: () => 'USD',
  targetAcos: (...a: unknown[]) => target(...a),
  usesFba: async () => false,
  isActivated: async () => true,
  planMonthlyPrice: async () => 49,
}));
vi.mock('../../services/lifecycle-metrics.service.js', () => ({
  isoDate: (unix: number, days = 0) => new Date((unix + days * 86_400) * 1000).toISOString().slice(0, 10),
  actionCounts: (...a: unknown[]) => actions(...a),
  campaignRows: (...a: unknown[]) => rows(...a),
  performance: (...a: unknown[]) => perf(...a),
  savedSpend: (...a: unknown[]) => saved(...a),
  hasReportDataThrough: async () => true,
}));
vi.mock('../../services/mail.service.js', () => ({
  sendLifecycleEmail: (...a: unknown[]) => send(...a),
  unsubscribeUrl: (id: unknown) => `https://api.bidbison.com/api/v1/unsubscribe?token=u${String(id)}`,
  weeklyUnsubscribeUrl: (id: unknown) => `https://api.bidbison.com/api/v1/unsubscribe?token=u${String(id)}&list=weekly`,
  emailPreferencesUrl: (id: unknown) => `https://api.bidbison.com/api/v1/email-preferences?token=u${String(id)}`,
  trackUrl: (id: unknown, type: string, src: string) => `https://api.bidbison.com/api/v1/email-track/click?token=${String(id)}-${type}-${src}`,
}));

const { chooseTip, lifecycleWeeklyService, slotFor, watchItem, weekExplanation } = await import('../../services/lifecycle-weekly.service.js');

const u = (iso: string) => Date.parse(iso) / 1000;
const HOUR = 3600;
// Mon 2026-10-12, 09:00 PDT — an hour after this week's report fell due.
const MONDAY_9AM = u('2026-10-12T16:00:00Z');
const ACTIVATED = u('2026-09-21T17:00:00Z');

function user(over: Record<string, unknown> = {}) {
  return {
    id: 7, email: 'asha@example.com', name: 'Asha Rao', first_name: 'Asha', db_name: 'esf_db_x',
    user_type: 3, parent: 0, stripe_status: 'active', email_subscribed: 1, weekly_report_subscribed: 1,
    default_marketplace: 'ATVPDKIKX0DER', country_code: 'US', deleted_at: null,
    ...over,
  };
}

const WEEK = { start: '2026-10-05', end: '2026-10-11' };
function weekData(over: { now?: object; before?: object } = {}) {
  perf.mockImplementation(async (_db: string, _m: string, w: { start: string }) =>
    w.start === WEEK.start
      ? { spend: 1000, sales: 3000, clicks: 500, acos: 33.3, ...over.now }
      : { spend: 1000, sales: 2800, clicks: 520, acos: 35.7, ...over.before });
}

const sent = () => send.mock.calls[0]?.[0] as Record<string, string> | undefined;
const outcomes = () => repo.recordOutcome.mock.calls.map((c) => [(c[0] as { emailKey: string }).emailKey, c[1], c[2]]);

beforeEach(() => {
  vi.stubEnv('LIFECYCLE_FLOWS', '5');
  vi.stubEnv('COMPANY_ADDRESS', '1 Example Street, Springfield');
  findById.mockResolvedValue(user());
  connection.mockResolvedValue({ spApi: true, advertisingApi: true, both: true });
  target.mockResolvedValue(30);
  actions.mockResolvedValue({ raised: 12, lowered: 30, paused: 5, harvested: 3 });
  rows.mockResolvedValue([{ name: 'Kids toys - exact', spend: 400, sales: 1500, clicks: 200 }]);
  weekData();
  saved.mockResolvedValue(150);
  repo.listActivatedUsers.mockResolvedValue([{ user_id: 7, activated_at: ACTIVATED }]);
  repo.getLogRow.mockResolvedValue(null);
  repo.lastSentAt.mockResolvedValue(u('2026-09-28T16:00:00Z')); // flow 3 email 03
  repo.countSentWithPrefix.mockResolvedValue(0);
  repo.lastEventPayload.mockResolvedValue(null);
  repo.recordEvent.mockResolvedValue(undefined);
  repo.claimSend.mockResolvedValue(901);
  repo.claimRetry.mockResolvedValue(true);
  repo.recordOutcome.mockResolvedValue(undefined);
  repo.markSent.mockResolvedValue(undefined);
  repo.markFailed.mockResolvedValue(undefined);
  send.mockResolvedValue('<w1@ses>');
});

describe('the good-week report', () => {
  it('goes out on Monday morning with last week\'s numbers, logged under that Monday', async () => {
    await lifecycleWeeklyService.run(MONDAY_9AM);

    const mail = sent()!;
    expect(mail['subject']).toBe('Last week eStore Factory saved you $150');
    for (const text of ['5 Oct', '11 Oct', '$1,000', '$3,000', '33.3%', '▲ 7%', '▼ 7%', '>12<', '>30<']) {
      expect(mail['html'], text).toContain(text);
    }
    expect(mail['html']).not.toMatch(/\{\{|<!--/);
    expect(mail['listUnsubUrl']).toContain('list=weekly');
    expect(repo.claimSend.mock.calls[0]?.[0]).toMatchObject({
      flow: 5, flowEnteredAt: 0, emailKey: 'flow5_weekly_2026-10-12', category: 'account', countsTowardCap: false,
    });
    expect(actions.mock.calls[0]?.[2]).toEqual(WEEK);
  });

  it('carries a tip generated from the week in rotating slot 1, tagged utm_content=slot1', async () => {
    await lifecycleWeeklyService.run(MONDAY_9AM);
    const mail = sent()!;
    // 5 keywords paused last week → the negatives tip.
    expect(mail['html']).toContain('Turn paused keywords into negatives');
    expect(mail['html']).toContain('eStore Factory paused 5 keywords');
    expect(mail['emailKey']).toBe('flow5_weekly_slot1');
    expect(mail['html']).toContain('token=7-dashboard-flow5_weekly_slot1');
  });

  it('remembers the tip it sent, and does not repeat it next week', async () => {
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(repo.recordEvent).toHaveBeenCalledWith(7, 'weekly_report_sent', { week: '2026-10-12', tip: 'negatives' }, MONDAY_9AM);

    send.mockClear();
    repo.lastEventPayload.mockResolvedValue({ week: '2026-10-05', tip: 'negatives' });
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(sent()!['html']).not.toContain('Turn paused keywords into negatives');
    expect(sent()!['html']).toContain('Look over your new keywords'); // 3 terms harvested
  });

  it('leaves out the watch block with nothing to watch, and shows it with a real item', async () => {
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(sent()!['html']).not.toContain('One thing to watch');

    send.mockClear();
    rows.mockResolvedValue([{ name: 'Broad - gifts', spend: 500, sales: 900, clicks: 300 }]); // 55.6% vs 30%
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(sent()!['html']).toContain('One thing to watch');
    expect(sent()!['html']).toContain('Broad - gifts');
  });

  it('still goes to a user who unsubscribed from marketing email', async () => {
    findById.mockResolvedValue(user({ email_subscribed: 0 }));
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('the tough-week report', () => {
  it('is used when ACoS rose more than 10%, with an explanation built from the data', async () => {
    weekData({ now: { spend: 1000, sales: 2500, clicks: 500, acos: 40 }, before: { spend: 900, sales: 3000, clicks: 600, acos: 30 } });
    await lifecycleWeeklyService.run(MONDAY_9AM);
    const mail = sent()!;
    expect(mail['subject']).toBe("Your weekly eStore Factory report: a tougher week, and what's next");
    expect(mail['html']).toContain('Clicks cost 33% more across your account than the week before, which pushed ACoS up to 40.0%. eStore Factory made 42 bid changes in response.');
  });

  it('is used when ad sales fell more than 10%', async () => {
    weekData({ now: { spend: 1000, sales: 2400, clicks: 500, acos: 31 }, before: { spend: 1000, sales: 3000, clicks: 500, acos: 33.3 } });
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(sent()!['html']).toContain('Ad sales fell 20% from the week before, while spend held steady.');
  });

  it('is used when nothing was saved, without a "$0 cut" headline', async () => {
    saved.mockResolvedValue(0);
    await lifecycleWeeklyService.run(MONDAY_9AM);
    const html = sent()!['html'];
    expect(html).toContain('There was little zero-sale spend left to cut this week.');
    expect(html).not.toContain('still cut from keywords');
    expect(html).not.toMatch(/\{\{/);
  });
});

describe('holds and skips', () => {
  it('holds the week while "saved" has no agreed formula', async () => {
    saved.mockResolvedValue(null);
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(send).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([['flow5_weekly_2026-10-12', 'held', 'missing: saved_week']]);
  });

  it('respects the weekly report\'s own opt-out', async () => {
    findById.mockResolvedValue(user({ weekly_report_subscribed: 0 }));
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(send).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([['flow5_weekly_2026-10-12', 'skipped', 'unsubscribed from the weekly report']]);
  });

  it('pauses without logging while a payment has failed or Amazon is disconnected', async () => {
    findById.mockResolvedValue(user({ stripe_status: 'past_due' }));
    await lifecycleWeeklyService.run(MONDAY_9AM);
    findById.mockResolvedValue(user());
    connection.mockResolvedValue({ spApi: true, advertisingApi: false, both: false });
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(send).not.toHaveBeenCalled();
    expect(repo.recordOutcome).not.toHaveBeenCalled();
  });

  it('keeps reporting through the paid time left after a cancel, and stops when it ends', async () => {
    findById.mockResolvedValue(user({ stripe_status: 'canceling' }));
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(send).toHaveBeenCalledTimes(1);

    send.mockClear();
    findById.mockResolvedValue(user({ stripe_status: 'inactive' }));
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('timing', () => {
  it('waits for Monday 08:00 in the user\'s own zone', async () => {
    await lifecycleWeeklyService.run(u('2026-10-12T14:30:00Z')); // 07:30 PDT
    expect(send).not.toHaveBeenCalled();
    expect(repo.getLogRow).not.toHaveBeenCalled();
  });

  it('sends once a week: an existing row for this Monday means done', async () => {
    repo.getLogRow.mockResolvedValue({ id: 1, email_key: 'flow5_weekly_2026-10-12', status: 'sent', attempts: 1, last_attempt_at: 0, sent_at: 0, reason: null });
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(send).not.toHaveBeenCalled();
  });

  it('does not start until the first Monday at least 5 days after flow 3 email 03', async () => {
    repo.lastSentAt.mockResolvedValue(u('2026-10-08T16:00:00Z')); // Thursday → first report Mon 19 Oct
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(send).not.toHaveBeenCalled();

    await lifecycleWeeklyService.run(u('2026-10-19T16:00:00Z'));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('counts from when email 03 was due if it never went out', async () => {
    repo.lastSentAt.mockResolvedValue(null); // due 21 Sep + 7d = 28 Sep → +5d → Mon 5 Oct onward
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('skips a week it missed by more than a day rather than sending it late', async () => {
    await lifecycleWeeklyService.run(u('2026-10-13T16:30:00Z')); // Tuesday 09:30 PDT
    expect(send).not.toHaveBeenCalled();
    expect(outcomes()).toEqual([['flow5_weekly_2026-10-12', 'skipped', 'missed the Monday send window']]);
  });

  it('does nothing while flow 5 is off', async () => {
    vi.stubEnv('LIFECYCLE_FLOWS', '1,2,3');
    await lifecycleWeeklyService.run(MONDAY_9AM);
    expect(repo.listActivatedUsers).not.toHaveBeenCalled();
  });
});

describe('content rules', () => {
  it('picks the tip that fits the week, then evergreen ones, never last week\'s', () => {
    const base = { harvested: 0, paused: 0, cpcChange: null, watchCampaign: null, lastTipKey: null, reportNumber: 1 };
    expect(chooseTip({ ...base, watchCampaign: 'Broad - gifts' }).title).toBe('Give Broad - gifts its own target');
    expect(chooseTip({ ...base, cpcChange: 12.4 }).body).toContain('Clicks cost 12% more');
    expect(chooseTip({ ...base, harvested: 4 }).key).toBe('harvested_terms');

    // Nothing in the week: evergreen tips rotate by report number, skipping last week's.
    const keys = [1, 2, 3, 4, 5].map((n) => chooseTip({ ...base, reportNumber: n }).key);
    expect(new Set(keys.slice(0, 4)).size).toBe(4);
    expect(chooseTip({ ...base, reportNumber: 1, lastTipKey: keys[0]! }).key).not.toBe(keys[0]);
    for (const n of [1, 2, 3, 4, 5, 6, 7]) {
      const prev = chooseTip({ ...base, reportNumber: n - 1 || 1 }).key;
      expect(chooseTip({ ...base, reportNumber: n, lastTipKey: prev }).key).not.toBe(prev);
    }
  });

  it('rotates slots by report number, falling back to slot 1, or none without a tip', () => {
    // SellerQI (slot 2) goes to everyone; Refunzo (slot 3) only to FBA sellers; 4 and 5 fall back.
    expect([1, 2, 3, 4, 5, 6].map((n) => slotFor(n, true))).toEqual([1, 2, 1, 1, 1, 1]);
    expect(slotFor(3, true, true)).toBe(3);
    expect(slotFor(3, false)).toBeNull();
  });

  it('watches only a campaign more than 50% above target, the biggest spender first', () => {
    expect(watchItem([{ name: 'A', spend: 100, sales: 300, clicks: 1 }], 30)).toBeNull(); // 33%: within 50%
    expect(watchItem([
      { name: 'small', spend: 50, sales: 100, clicks: 1 },
      { name: 'big', spend: 400, sales: 800, clicks: 1 },
    ], 30)?.title).toBe('big');
    expect(watchItem([{ name: 'A', spend: 100, sales: 100, clicks: 1 }], null)).toBeNull();
  });

  it('gives no explanation for a week that was not tough', () => {
    expect(weekExplanation({
      acosBefore: 30, acosNow: 31, acosChange: 3, salesChange: 2, spendChange: 1, cpcChange: 0, bidChanges: 10, saved: 50,
    })).toBeNull();
  });
});
