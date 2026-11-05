/**
 * The AI's retention numbers and emails: what a seller is told when deciding whether to keep
 * paying.
 *
 * THE RULES THESE PIN. Nothing is said about the AI until a real check exists. The first-check
 * email is sent once, to a live trial that has not unsubscribed, and only when that check looked
 * at something. And the results block lists only facts that are non-zero.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query }) }));
vi.mock('../../services/user-db-migration.service.js', () => ({
  aiCheckSchemaService: { ensureForTenant: vi.fn(async () => undefined) },
}));
vi.mock('../../services/autopilot-insights.service.js', () => ({
  autopilotInsightsService: {
    outcomes: vi.fn(async () => ({
      currency: '£',
      wasted_spend_stopped: { amount: 120, terms: 4 },
      keywords_found: { count: 2, sales_since: 300, orders_since: 9 },
      bids: { lowered: 0, raised: 0, avg_cut_pct: null },
      performance: null,
    })),
  },
}));
const add = vi.fn();
vi.mock('../../queues/email-sequence.queue.js', () => ({ emailSequenceQueue: { add } }));
const findById = vi.fn();
vi.mock('../../repositories/user.repository.js', () => ({ userRepository: { findById } }));
vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() }, db: {} }));

const { aiActivityService } = await import('../../services/ai-activity.service.js');
const { maybeQueueFirstCheckEmail } = await import('../../services/ai-check-email.service.js');
const { aiResultsBlock } = await import('../../services/mail.service.js');

function route(handlers: Array<[string, unknown[]]>): void {
  query.mockReset();
  query.mockImplementation(async (sql: string) => {
    for (const [needle, rows] of handlers) if (sql.includes(needle)) return [rows, null];
    return [[], null];
  });
}

describe('retention', () => {
  it('says nothing until a check has run', async () => {
    route([['GROUP BY marketplace_id', []]]);
    expect((await aiActivityService.retention('esf_db_x')).has_ai).toBe(false);
  });

  it('sums the latest check of each marketplace and uses the busiest one for results', async () => {
    route([
      ['GROUP BY marketplace_id', [
        { marketplace_id: 'UK', n: 6, first: 1000, last_id: 20 },
        { marketplace_id: 'DE', n: 2, first: 2000, last_id: 15 },
      ]],
      ['SUM(seen)', [{ n: 450 }]],
      ['COUNT(*) AS n, MIN(created_at)', [{ n: 6, first: 1000 }]],
      ["action IN ('raise','lower')", [{ n: 80 }]],
      ['GROUP BY verdict', [{ verdict_group: 'worked', n: 4 }, { verdict_group: 'flat', n: 1 }]],
    ]);
    const r = await aiActivityService.retention('esf_db_x');
    expect(r).toMatchObject({ has_ai: true, marketplace_id: 'UK', keywords_managed: 450, checks: 8, since: 1000, currency: '£' });
    expect(r.saved).toEqual({ amount: 120, terms: 4 });
    expect(r.success).toEqual({ worked: 4, total: 5, rate: 80 }); // 5 verdicts is enough to show a rate
  });

  it('degrades to "no AI" instead of failing when a read breaks', async () => {
    query.mockReset();
    query.mockRejectedValue(new Error('db down'));
    expect((await aiActivityService.retention('esf_db_x')).has_ai).toBe(false);
  });
});

describe('maybeQueueFirstCheckEmail', () => {
  const check = (seen = 100) => ({
    id: 7,
    counts: () => ({ seen, raised: 2, lowered: 1, measuring: 4, kept: 0, left_alone: 93 }),
  }) as never;

  beforeEach(() => {
    add.mockReset();
    findById.mockReset();
    findById.mockResolvedValue({ email: 'a@b.com', name: 'Ann', stripe_status: 'trialing', email_subscribed: 1 });
    route([['COUNT(*) AS n FROM ai_check_runs', [{ n: 1 }]]]);
  });

  it('queues one email, with the check as the email states it, under a per-user job id', async () => {
    await maybeQueueFirstCheckEmail('42', 'esf_db_x', check());
    expect(add).toHaveBeenCalledTimes(1);
    const [name, data, opts] = add.mock.calls[0]!;
    expect(name).toBe('ai-first-check');
    expect(data.aiCheck).toEqual({ seen: 100, left_alone: 93, adjusted: 3, measuring: 4 });
    expect(opts.jobId).toBe('email-ai-first-check-42');
  });

  it('does nothing after the first check, for non-trials, unsubscribed users, empty checks or previews', async () => {
    route([['COUNT(*) AS n FROM ai_check_runs', [{ n: 2 }]]]);
    await maybeQueueFirstCheckEmail('42', 'esf_db_x', check());
    route([['COUNT(*) AS n FROM ai_check_runs', [{ n: 1 }]]]);
    findById.mockResolvedValueOnce({ stripe_status: 'active', email_subscribed: 1 });
    await maybeQueueFirstCheckEmail('42', 'esf_db_x', check());
    findById.mockResolvedValueOnce({ stripe_status: 'trialing', email_subscribed: 0 });
    await maybeQueueFirstCheckEmail('42', 'esf_db_x', check());
    await maybeQueueFirstCheckEmail('42', 'esf_db_x', check(0));
    await maybeQueueFirstCheckEmail('42', 'esf_db_x', { id: 0, counts: () => ({ seen: 5 }) } as never);
    expect(add).not.toHaveBeenCalled();
  });

  it('never throws into the rule engine', async () => {
    query.mockReset();
    query.mockRejectedValue(new Error('db down'));
    await expect(maybeQueueFirstCheckEmail('42', 'esf_db_x', check())).resolves.toBeUndefined();
  });
});

describe('aiResultsBlock', () => {
  const stats = { checks: 6, keywordsManaged: 450, currency: '£', savedAmount: 120.4, savedTerms: 4, foundKeywords: 2, successRate: 80 };

  it('lists only what is non-zero', () => {
    const html = aiResultsBlock({ ...stats, savedAmount: 0, foundKeywords: 0, successRate: null });
    expect(html).toContain('6</b> checks');
    expect(html).toContain('450</b> keywords');
    expect(html).not.toContain('wasted spend');
    expect(html).not.toContain('new profitable');
    expect(html).not.toContain('worked so far');
  });

  it('states the money and the success rate when they exist', () => {
    const html = aiResultsBlock(stats);
    expect(html).toContain('£120</b> of wasted spend stopped (4 search terms blocked)');
    expect(html).toContain('80%</b> of its bid changes have worked so far');
  });

  it('is empty when there is no AI to talk about', () => {
    expect(aiResultsBlock(null)).toBe('');
    expect(aiResultsBlock({ ...stats, checks: 0 })).toBe('');
  });
});
