/**
 * The seller-facing AI numbers: the diary and the scoreboard.
 *
 * THE RULES THESE PIN. Every line is built from rows that exist — a day with no results
 * produces no "results are in" line. The success rate stays hidden until there are enough
 * verdicts. And a broken read degrades to "nothing yet", never to an error page or an
 * invented figure.
 */

import { describe, expect, it, vi } from 'vitest';

const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query }) }));
vi.mock('../../services/user-db-migration.service.js', () => ({
  aiCheckSchemaService: { ensureForTenant: vi.fn(async () => undefined) },
}));
const outcomes = vi.fn();
vi.mock('../../services/autopilot-insights.service.js', () => ({ autopilotInsightsService: { outcomes } }));

const getSettings = vi.fn();
vi.mock('../../repositories/autopilot.repository.js', () => ({ autopilotRepository: { getSettings } }));
// What waits for an Ask me first seller is read by its own service (tested in autopilot-approval.util.test).
vi.mock('../../services/autopilot-approval.service.js', () => ({ autopilotApprovalService: { waiting: async () => null } }));

const { aiActivityService } = await import('../../services/ai-activity.service.js');

type Handler = [needle: string, rows: unknown[]];
function answer(handlers: Handler[]): void {
  query.mockReset();
  query.mockImplementation(async (sql: string) => {
    for (const [needle, rows] of handlers) if (sql.includes(needle)) return [rows, null];
    return [[], null];
  });
}

describe('summary autopilot_on', () => {
  const read = async () => {
    answer([['FROM master_rule_data', [{ n: 2 }]]]);
    return aiActivityService.summary('esf_db_x', 'MP1');
  };

  it('is false when Autopilot was never set up, even with AI strategies on', async () => {
    getSettings.mockResolvedValue(null);
    const s = await read();
    expect(s.active).toBe(true);
    expect(s.autopilot_on).toBe(false);
  });

  it('is false when Autopilot is off or paused, true for Do it for me and Ask me first', async () => {
    getSettings.mockResolvedValue({ mode: 'off', paused_at: null });
    expect((await read()).autopilot_on).toBe(false);
    getSettings.mockResolvedValue({ mode: 'auto', paused_at: 1700000000 });
    expect((await read()).autopilot_on).toBe(false);
    getSettings.mockResolvedValue({ mode: 'auto', paused_at: null });
    expect((await read()).autopilot_on).toBe(true);
    getSettings.mockResolvedValue({ mode: 'suggest', paused_at: null });
    expect((await read()).autopilot_on).toBe(true);
  });

  it('an unreadable setting reads as not set up', async () => {
    getSettings.mockRejectedValue(new Error('no table'));
    expect((await read()).autopilot_on).toBe(false);
  });
});

describe('timeline', () => {
  it('merges checks, results and discoveries newest first, numbering checks from the total', async () => {
    answer([
      ['SELECT * FROM ai_check_runs', [
        { id: 9, created_at: 3000, seen: 100, raised: 2, lowered: 1, measuring: 4, kept: 0, left_alone: 93 },
        { id: 8, created_at: 1000, seen: 90, raised: 0, lowered: 0, measuring: 0, kept: 0, left_alone: 90 },
      ]],
      ['COUNT(*) AS n FROM ai_check_runs', [{ n: 14 }]],
      ['FROM bid_outcomes', [{ d: '2026-10-12', at: 2000, worked: 3, flat: 1, worse: 0 }]],
      ['FROM change_events', [{ d: '2026-10-11', added: 2, added_at: 2500, blocked: 0 }]],
    ]);
    const items = await aiActivityService.timeline('esf_db_x', 'MP1', 40);
    expect(items.map((i) => i.kind)).toEqual(['check', 'found', 'results', 'check']);
    expect(items[0]!.title).toBe('Check #14 · 100 keywords checked · 2 raised, 1 lowered · 93 left alone · 4 measuring');
    expect(items[0]!.check_id).toBe(9);
    expect(items[3]!.title.startsWith('Check #13')).toBe(true);
    expect(items[1]!.title).toBe('Found 2 new profitable keywords and added them to your campaigns.');
  });

  it('gives each line the time of its own rows, and says a move is a move (That Mouse, Dec 2026)', async () => {
    // Moved at 06:21 UTC; that day's last automated change was the 12:21 bid check.
    answer([['FROM change_events', [{ d: '2026-11-30', added: 0, added_at: null, moved: 1, moved_at: 1796019664, blocked: 2, blocked_at: 1796019600 }]]]);
    const items = await aiActivityService.timeline('esf_db_x', 'MP1', 40);
    expect(items.map((i) => [i.kind, i.at])).toEqual([['moved', 1796019664], ['blocked', 1796019600]]);
    expect(items[0]!.title).toBe('Moved 1 selling search term from automatic campaigns to manual campaigns '
      + '(added as a keyword there and blocked in the automatic campaign, so the two do not compete).');
    expect(items[1]!.title).toBe('Blocked 2 search terms that kept spending without selling.');
    const sql = String(query.mock.calls.find(([q]) => String(q).includes('FROM change_events'))?.[0]);
    expect(sql).not.toMatch(/MAX\(ce\.created_at\) AS at/);
  });

  it('writes no line for a day with nothing in it', async () => {
    answer([
      ['FROM bid_outcomes', [{ d: '2026-10-12', at: 2000, worked: 0, flat: 0, worse: 0 }]],
      ['FROM change_events', [{ d: '2026-10-11', at: 2500, added: 0, blocked: 0 }]],
    ]);
    expect(await aiActivityService.timeline('esf_db_x', 'MP1', 40)).toEqual([]);
  });

  it('is empty rather than an error when every read fails', async () => {
    query.mockReset();
    query.mockRejectedValue(new Error('db down'));
    expect(await aiActivityService.timeline('esf_db_x', 'MP1', 40)).toEqual([]);
  });
});

describe('scoreboard', () => {
  const base = {
    currency: '£',
    wasted_spend_stopped: { amount: 342.5, terms: 12 },
    keywords_found: { count: 4, sales_since: 1280, orders_since: 30 },
    bids: { lowered: 0, raised: 0, avg_cut_pct: null },
    performance: { available: false, reason: 'Not enough days yet.' },
  };

  it('hides the success rate until there are enough verdicts', async () => {
    outcomes.mockResolvedValue(base);
    answer([
      ['COUNT(*) AS n, MIN(created_at)', [{ n: 3, first: 1000 }]],
      ["action IN ('raise','lower')", [{ n: 41 }]],
      ['GROUP BY verdict', [{ verdict_group: 'worked', n: 2 }, { verdict_group: 'flat', n: 1 }]],
    ]);
    const s = await aiActivityService.scoreboard('esf_db_x', 'MP1');
    expect(s.success).toMatchObject({ worked: 2, flat: 1, worse: 0, total: 3, rate: null, min_needed: 5 });
    expect(s).toMatchObject({ currency: '£', checks: 3, decisions: 41, since: 1000 });
    expect(s.saved).toEqual({ amount: 342.5, terms: 12 });
    expect(s.found).toEqual({ count: 4, sales_since: 1280 });
  });

  it('shows the rate once enough results are in', async () => {
    outcomes.mockResolvedValue(base);
    answer([
      ['COUNT(*) AS n, MIN(created_at)', [{ n: 9, first: 1000 }]],
      ['GROUP BY verdict', [{ verdict_group: 'worked', n: 8 }, { verdict_group: 'flat', n: 1 }, { verdict_group: 'worse', n: 1 }]],
    ]);
    expect((await aiActivityService.scoreboard('esf_db_x', 'MP1')).success.rate).toBe(80);
  });

  it('leaves changes with too few clicks to judge out of the rate', async () => {
    outcomes.mockResolvedValue(base);
    answer([
      ['COUNT(*) AS n, MIN(created_at)', [{ n: 9, first: 1000 }]],
      ['GROUP BY verdict', [{ verdict_group: 'worked', n: 4 }, { verdict_group: 'flat', n: 1 }, { verdict_group: 'too_few', n: 30 }]],
    ]);
    const s = (await aiActivityService.scoreboard('esf_db_x', 'MP1')).success;
    expect(s).toMatchObject({ worked: 4, flat: 1, too_few: 30, total: 5, rate: 80 });
  });

  it('reports zeros and no start date for an account with no checks, instead of failing', async () => {
    outcomes.mockResolvedValue(base);
    query.mockReset();
    query.mockRejectedValue(new Error('no table'));
    const s = await aiActivityService.scoreboard('esf_db_x', 'MP1');
    expect(s).toMatchObject({ checks: 0, decisions: 0, since: null });
    expect(s.success.rate).toBeNull();
  });
});

describe('check details add up', () => {
  it('lists a keyword with rows from two strategies once, in the group it is counted in, and rebuilds an older run', async () => {
    answer([
      ['FROM ai_check_runs WHERE id', [{
        id: 40, created_at: 1, seen: 6, raised: 1, lowered: 0, measuring: 2, kept: 0, left_alone: 3, held: 0, watching: 0, holdout: 0,
        headline: 'AI checked 6 keywords: 3 already fine and left alone; 1 keyword left alone because you changed its bid in the last 14 days',
      }]],
      ['SELECT bucket', [{ bucket: 'raised', n: 1 }, { bucket: 'measuring', n: 1 }]],
      ['FROM bid_decisions WHERE check_id', [
        { id: 1, action: 'raise', entity_id: 'A' },
        { id: 2, action: 'measuring', entity_id: 'A' },
        { id: 3, action: 'measuring', entity_id: 'B' },
        { id: 4, action: 'measuring', entity_id: 'B' },
      ]],
    ]);
    const r = await aiActivityService.check('esf_db_x', 'MP1', 40);
    expect(r!.decisions.map((d) => [d.entity_id, d.action])).toEqual([['A', 'raise'], ['B', 'measuring']]);
    // Old run: the seller-changed keyword moves out of on track; the double-counted one is counted once.
    expect(r!.check.buckets).toMatchObject({ raised: 1, measuring: 1, on_track: 2, yours: 1, other: 1, total: 6 });
  });
});
