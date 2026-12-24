/**
 * Tests for the weekly AI digest.
 *
 * Three properties decide whether this email is worth sending at all, and each is a claim the
 * product makes to a paying customer:
 *
 *  1. ONLY accounts the automation is actually running get it. "Has an AI strategy" is not
 *     the same thing — a seller can apply one by hand from the AI Strategies page without ever
 *     handing over bid management, and reporting on automation they did not switch on is the
 *     product talking about itself.
 *  2. A quiet week sends NOTHING. An email that arrives every week saying "0 changes" is how
 *     a seller learns to delete this one unopened, and the one that matters goes with it.
 *  3. Sales growth appears only when sales grew. Not because a fall is embarrassing, but
 *     because this reports what the automation DID — and a market that moved against the
 *     seller is not something it did. Claiming the good weeks while hiding the bad ones is
 *     the version that would deserve the criticism.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../repositories/autopilot.repository.js', () => ({
  autopilotRepository: { listSettings: vi.fn(), getAutomationSummary: vi.fn(), listOwnMasterIds: vi.fn() },
}));
vi.mock('../../repositories/change-history.repository.js', async () => {
  const actual = await vi.importActual<typeof import('../../repositories/change-history.repository.js')>(
    '../../repositories/change-history.repository.js',
  );
  return {
    ...actual,
    changeHistoryRepository: { rollupWeek: vi.fn(), listSummaries: vi.fn() },
  };
});
vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: { getCampaignMetricsSnapshot: vi.fn() },
}));
vi.mock('../../services/autopilot-approval.service.js', () => ({
  autopilotApprovalService: { planWaiting: vi.fn(), whileWaiting: vi.fn(async () => ({ guarded: 14, blocks: true, cap: false })) },
}));

const { aiWeeklyDigestService } = await import('../../services/ai-weekly-digest.service.js');
const { autopilotRepository } = await import('../../repositories/autopilot.repository.js');
const { changeHistoryRepository } = await import('../../repositories/change-history.repository.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');
const { getTenantPool } = await import('../../lib/tenant-db.js');
const { autopilotApprovalService } = await import('../../services/autopilot-approval.service.js');

const DB = 'esf_db_test';
const MKT = 'ATVPDKIKX0DER';

const settings = (over: Record<string, unknown> = {}) => ({
  id: 1, marketplace_id: MKT, mode: 'auto', paused_at: null, ...over,
}) as never;

/** A summary row with everything zeroed, so each test sets only what it is about. */
const row = (over: Record<string, unknown> = {}) => ({
  id: 1, marketplace_id: MKT, feature: 'bid', week_start: '', scope_id: 1, scope_name: 'S',
  changes_applied: 0, changes_failed: 0, entities_touched: 0,
  bid_increases: 0, bid_decreases: 0, avg_bid_change_pct: null, budget_changes: 0,
  keywords_added: 0, keywords_negated: 0, entities_paused: 0, entities_enabled: 0,
  first_change_at: null, last_change_at: null, undone_at: null, undone_entities: 0,
  ...over,
});

/** The empty pool every test starts from; individual tests override the query. */
const poolReturning = (handler: (sql: string) => unknown) =>
  vi.mocked(getTenantPool).mockReturnValue({
    query: vi.fn(async (sql: string) => handler(sql)),
  } as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(autopilotApprovalService.planWaiting).mockResolvedValue(null);
  vi.mocked(changeHistoryRepository.rollupWeek).mockResolvedValue(0);
  vi.mocked(changeHistoryRepository.listSummaries).mockResolvedValue({ rows: [], weeks: 0 });
  vi.mocked(autopilotRepository.getAutomationSummary).mockResolvedValue({
    harvest: null, stock: null, strategies: { active: 3 },
  } as never);
  // Every summary row the tests build uses scope_id 1, so this owns them by default.
  vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([1]));
  vi.mocked(advertisingRepository.getCampaignMetricsSnapshot).mockResolvedValue({ sp: [], sb: [], sd: [] } as never);
  poolReturning(() => [[], null]);
});

describe('isOnAiAutomation, who gets this email instead of the normal one', () => {
  it('is true when a marketplace is switched on', async () => {
    vi.mocked(autopilotRepository.listSettings).mockResolvedValue([settings({ mode: 'auto' })]);
    expect(await aiWeeklyDigestService.isOnAiAutomation(DB)).toBe(true);
  });

  it('is true in manual-approval mode too, the planning is still automatic', async () => {
    vi.mocked(autopilotRepository.listSettings).mockResolvedValue([settings({ mode: 'suggest' })]);
    expect(await aiWeeklyDigestService.isOnAiAutomation(DB)).toBe(true);
  });

  it('is false when every marketplace is off', async () => {
    vi.mocked(autopilotRepository.listSettings).mockResolvedValue([settings({ mode: 'off' })]);
    expect(await aiWeeklyDigestService.isOnAiAutomation(DB)).toBe(false);
  });

  it('is false while paused, a paused account is not being managed', async () => {
    vi.mocked(autopilotRepository.listSettings).mockResolvedValue([settings({ paused_at: 1_700_000_000 })]);
    expect(await aiWeeklyDigestService.isOnAiAutomation(DB)).toBe(false);
  });

  it('is true when one of several marketplaces is on', async () => {
    vi.mocked(autopilotRepository.listSettings).mockResolvedValue([
      settings({ marketplace_id: 'A', mode: 'off' }),
      settings({ marketplace_id: 'B', mode: 'auto' }),
    ]);
    expect(await aiWeeklyDigestService.isOnAiAutomation(DB)).toBe(true);
  });

  it('reports only the marketplaces actually running', async () => {
    vi.mocked(autopilotRepository.listSettings).mockResolvedValue([
      settings({ marketplace_id: 'A', mode: 'off' }),
      settings({ marketplace_id: 'B', mode: 'auto' }),
      settings({ marketplace_id: 'C', mode: 'auto', paused_at: 1 }),
    ]);
    expect(await aiWeeklyDigestService.activeMarketplaces(DB)).toEqual(['B']);
  });

  it('treats an unreadable settings table as "not on AI" rather than guessing', async () => {
    vi.mocked(autopilotRepository.listSettings).mockRejectedValue(new Error('Unknown database'));
    expect(await aiWeeklyDigestService.isOnAiAutomation(DB)).toBe(false);
  });
});

describe('build, a quiet week', () => {
  it('returns null when nothing changed, so no email goes out', async () => {
    expect(await aiWeeklyDigestService.build(DB, MKT)).toBeNull();
  });

  it('returns null even when the account has live strategies, if none of them did anything', async () => {
    // Having strategies is not news; what they did is. A weekly "3 strategies running, 0
    // changes" is the email that teaches someone to stop opening these.
    vi.mocked(autopilotRepository.getAutomationSummary).mockResolvedValue({
      harvest: null, stock: null, strategies: { active: 9 },
    } as never);
    expect(await aiWeeklyDigestService.build(DB, MKT)).toBeNull();
  });

  it('an Ask me first plan waiting for approval is news on its own', async () => {
    // Nothing changed because the plan was never approved: that is exactly what to tell them.
    vi.mocked(autopilotApprovalService.planWaiting).mockResolvedValueOnce({ id: 9, campaigns: 14, since: 0 });
    const d = await aiWeeklyDigestService.build(DB, MKT);
    expect(d?.approval_waiting?.campaigns).toBe(14);
    // And what Autopilot does meanwhile: cuts waste, raises nothing.
    expect(d?.approval_waiting?.meanwhile).toMatch(/clicks but no sales.*raises no bids/);
    expect(d?.bid_changes).toBe(0);
  });

  it('a harvest campaign Autopilot created is news on its own, named from the diary', async () => {
    poolReturning((sql) => (sql.includes('FROM autopilot_events')
      ? [[{ detail: JSON.stringify({ campaign_name: 'BB Harvest | B0PARENT01 | Exact', budget: 12.5, keywords: 3 }) }], null]
      : [[], null]));
    const d = await aiWeeklyDigestService.build(DB, MKT);
    expect(d?.harvest_campaigns).toEqual([{ name: 'BB Harvest | B0PARENT01 | Exact', budget: 12.5, keywords: 3 }]);
  });
});

describe('build, a week with changes', () => {
  const weekRows = (feature: string) => {
    if (feature === 'bid') {
      return [row({ changes_applied: 360, entities_touched: 289, bid_increases: 312, bid_decreases: 48 })];
    }
    if (feature === 'harvesting') return [row({ keywords_added: 41, keywords_negated: 22 })];
    return [row({ entities_paused: 6, entities_enabled: 3 })];
  };

  beforeEach(() => {
    vi.mocked(changeHistoryRepository.listSummaries).mockImplementation(
      async (_db, _mkt, feature) => {
        // The service filters by week_start itself, so the stub stamps the week it asked for.
        const rollup = vi.mocked(changeHistoryRepository.rollupWeek).mock.calls[0];
        const week = String(rollup?.[2] ?? '');
        return { rows: weekRows(String(feature)).map((r) => ({ ...r, week_start: week })) as never[], weeks: 1 };
      },
    );
  });

  it('totals the week across every rule', async () => {
    const d = await aiWeeklyDigestService.build(DB, MKT);
    expect(d).toMatchObject({
      bid_changes: 360, bids_raised: 312, bids_lowered: 48, campaigns_touched: 289,
      keywords_added: 41, keywords_negated: 22,
      products_paused: 6, products_resumed: 3,
      strategies_running: 3,
    });
  });

  it('reports the week that ENDED, not the one in progress', async () => {
    // A digest of the three days so far reads as the tool having gone quiet.
    const d = await aiWeeklyDigestService.build(DB, MKT, new Date('2026-10-07T10:00:00Z'));
    expect(d!.week_start).toBe('2026-09-28');
    expect(d!.week_end).toBe('2026-10-04');
  });

  it('rolls the week up first, so a missed nightly pass does not empty the email', async () => {
    await aiWeeklyDigestService.build(DB, MKT);
    expect(changeHistoryRepository.rollupWeek).toHaveBeenCalled();
  });

  it('shows sales growth when sales grew', async () => {
    vi.mocked(advertisingRepository.getCampaignMetricsSnapshot)
      .mockResolvedValueOnce({ sp: [{ spend: 1000, sales: 5000 }], sb: [], sd: [] } as never)
      .mockResolvedValueOnce({ sp: [{ spend: 1000, sales: 4000 }], sb: [], sd: [] } as never);

    const d = await aiWeeklyDigestService.build(DB, MKT);
    expect(d!.sales_growth).toMatchObject({ this_week: 5000, last_week: 4000, pct: 25 });
  });

  it('stays silent when sales fell, this reports what the automation did, not the market', async () => {
    vi.mocked(advertisingRepository.getCampaignMetricsSnapshot)
      .mockResolvedValueOnce({ sp: [{ spend: 1000, sales: 3600 }], sb: [], sd: [] } as never)
      .mockResolvedValueOnce({ sp: [{ spend: 1000, sales: 4000 }], sb: [], sd: [] } as never);

    const d = await aiWeeklyDigestService.build(DB, MKT);
    expect(d!.sales_growth).toBeNull();
    // ACoS is still reported either way — it is a fact about the week, not a boast.
    expect(d!.acos).not.toBeNull();
  });

  it('stays silent when the earlier week had no sales at all', async () => {
    // A percentage against zero is either infinite or meaningless, and neither belongs here.
    vi.mocked(advertisingRepository.getCampaignMetricsSnapshot)
      .mockResolvedValueOnce({ sp: [{ spend: 500, sales: 900 }], sb: [], sd: [] } as never)
      .mockResolvedValueOnce({ sp: [{ spend: 0, sales: 0 }], sb: [], sd: [] } as never);

    const d = await aiWeeklyDigestService.build(DB, MKT);
    expect(d!.sales_growth).toBeNull();
  });

  it('counts only blocked terms that truly returned nothing', async () => {
    poolReturning((sql) => {
      if (/FROM adv_applied_rule_logs/i.test(sql)) return [[{ term: 'cheap jeep top' }, { term: 'free soft top' }], null];
      if (/FROM sp_search_term_report/i.test(sql)) {
        return [[{ term: 'cheap jeep top', spend: 23.4, clicks: 15 }, { term: 'free soft top', spend: 11.1, clicks: 9 }], null];
      }
      return [[], null];
    });

    const d = await aiWeeklyDigestService.build(DB, MKT);
    expect(d!.wasted_spend_blocked).toBe(34.5);
    expect(d!.blocked_terms[0]).toMatchObject({ term: 'cheap jeep top', spend: 23.4, clicks: 15 });
  });

  it('asks the report for terms with zero sales only', async () => {
    // The claim is "these took money and returned nothing". A term with a sale was blocked for
    // some other reason, and counting its spend as waste would be a false statement in an
    // email to a paying customer.
    const seen: string[] = [];
    poolReturning((sql) => {
      seen.push(sql);
      // A term has to come back, or the spend lookup is skipped entirely and this asserts
      // against a query that was never issued.
      if (/FROM adv_applied_rule_logs/i.test(sql)) return [[{ term: 'cheap jeep top' }], null];
      return [[], null];
    });
    await aiWeeklyDigestService.build(DB, MKT);
    const spendQuery = seen.find((q) => /FROM sp_search_term_report/i.test(q)) ?? '';
    expect(spendQuery).toMatch(/SUM\(sales14d\)\s*=\s*0/i);
  });

  it('reports no blocked spend rather than a zero when the lookup fails', async () => {
    poolReturning((sql) => {
      if (/FROM adv_applied_rule_logs/i.test(sql)) return [[{ term: 'x' }], null];
      throw new Error('Unknown column');
    });
    const d = await aiWeeklyDigestService.build(DB, MKT);
    expect(d!.wasted_spend_blocked).toBe(0);
    expect(d!.blocked_terms).toEqual([]);
  });
});

describe('build, whose work it counts', () => {
  // The History screen shows every rule by name, so a seller's own sits beside ours with its
  // own line. This email gives ONE total under "what your automation did". Summing their
  // hand-made rules into that would credit us for their work — the kind of claim that is
  // believed right up until the day they check it.
  beforeEach(() => {
    vi.mocked(changeHistoryRepository.listSummaries).mockImplementation(async (_db, _mkt, feature) => {
      const rollup = vi.mocked(changeHistoryRepository.rollupWeek).mock.calls[0];
      const week = String(rollup?.[2] ?? '');
      if (String(feature) !== 'bid') return { rows: [], weeks: 0 };
      return {
        rows: [
          // scope 1 is Autopilot's; scope 77 is a rule the seller wrote.
          { ...row({ scope_id: 1, changes_applied: 100, bid_increases: 100 }), week_start: week },
          { ...row({ scope_id: 77, changes_applied: 900, bid_increases: 900 }), week_start: week },
        ] as never[],
        weeks: 1,
      };
    });
  });

  it('counts only the rules Autopilot wrote', async () => {
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([1]));
    const d = await aiWeeklyDigestService.build(DB, MKT);
    expect(d!.bid_changes).toBe(100);
  });

  it('sends nothing at all when every change came from a hand-made rule', async () => {
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([999]));
    expect(await aiWeeklyDigestService.build(DB, MKT)).toBeNull();
  });

  it('treats the stock rule as ours even though no plan created it', async () => {
    // It is written at onboarding, so it never appears in applied_master_ids — but nothing
    // else creates a rule by that name.
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set<number>());
    vi.mocked(autopilotRepository.getAutomationSummary).mockResolvedValue({
      harvest: null, stock: { id: 77, status: 'ACTIVE', pauseBelowDays: 14, resumeAtDays: 21, name: 'Stock guard (by Bid Bison AI)', owned: true },
      strategies: { active: 0 },
    } as never);

    const d = await aiWeeklyDigestService.build(DB, MKT);
    expect(d!.bid_changes).toBe(900);
  });
});
