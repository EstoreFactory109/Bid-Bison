/**
 * The AI progress report builder: which accounts are in it, the reason and effect on each AI bid
 * change, the counts, an empty account, one account failing without stopping the rest, the PDF,
 * and the weekly email (no-op without team recipients).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() } }));
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../services/ai-health.service.js', () => ({ aiManagedUsers: vi.fn(), aiMarketsOf: vi.fn() }));
vi.mock('../../services/ai-impact.service.js', () => ({ aiImpactService: { impact: vi.fn() } }));
vi.mock('../../services/autopilot-insights.service.js', () => ({
  adTotals: vi.fn(), autopilotInsightsService: { outcomes: vi.fn() },
}));
vi.mock('../../services/change-effect.service.js', () => ({ changeEffectService: { effectsFor: vi.fn() } }));
vi.mock('../../services/mail.service.js', () => ({ sendAiProgressReport: vi.fn(), teamRecipients: vi.fn() }));

const { aiProgressReportService, groupReasons, weeksOf, hurtLines } = await import('../../services/ai-progress-report.service.js');
const { engineChangesBetween, AI_ENGINE_CHANGELOG } = await import('../../config/ai-engine-changelog.js');
const { pool } = await import('../../config/db.js');
const { getTenantPool } = await import('../../lib/tenant-db.js');
const { aiManagedUsers, aiMarketsOf } = await import('../../services/ai-health.service.js');
const { aiImpactService } = await import('../../services/ai-impact.service.js');
const { adTotals, autopilotInsightsService } = await import('../../services/autopilot-insights.service.js');
const { changeEffectService } = await import('../../services/change-effect.service.js');
const { sendAiProgressReport, teamRecipients } = await import('../../services/mail.service.js');

const MKT = 'ATVPDKIKX0DER';
const FROM = '2026-11-02';
const TO = '2026-11-08';
const sec = (d: string): number => Date.parse(`${d}T12:00:00Z`) / 1000;

const LOGS = [
  { id: 1, d: '2026-11-03', advertising_type: 'SPONSORED_PRODUCTS', campaign_id: 'C1', campaign_name: 'Camp One', keyword_id: 'K1', keyword: 'red shoes', match_type: 'EXACT', old_bid: 1, new_bid: 1.15, display_change_text: 'Bid INCREASE 15%: $1 → $1.15', rule_id: 7 },
  { id: 2, d: '2026-11-05', advertising_type: 'SPONSORED_PRODUCTS', campaign_id: 'C1', campaign_name: 'Camp One', keyword_id: 'K2', keyword: 'blue shoes', match_type: 'BROAD', old_bid: 0.8, new_bid: 0.7, display_change_text: 'Rolled back the raise of 2026-10-20 ($0.7 → $0.8): it brought spend without enough sales', rule_id: 8 },
  // Same bid both sides: not a change, left out.
  { id: 3, d: '2026-11-05', advertising_type: 'SPONSORED_PRODUCTS', campaign_id: 'C1', campaign_name: 'Camp One', keyword_id: 'K3', keyword: 'x', match_type: 'EXACT', old_bid: 1, new_bid: 1, display_change_text: '', rule_id: 7 },
];

/** A tenant pool answering by SQL shape. `fail` makes the change-log read throw. */
function tenant(opts: { logs?: unknown[]; fail?: boolean; distinct?: string[] } = {}) {
  return {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('SELECT DISTINCT marketplace_id FROM adv_applied_rule_logs')) return [(opts.distinct ?? []).map((m) => ({ marketplace_id: m }))];
      if (sql.includes('SELECT DISTINCT marketplace_id FROM ai_check_runs')) return [[]];
      if (sql.includes('FROM master_rule_data WHERE rule_mode')) return [[{ id: 10 }]];
      if (sql.includes('FROM adv_applied_rule_logs')) {
        if (opts.fail) throw new Error('Table broken');
        return [opts.logs ?? []];
      }
      if (sql.includes('FROM rule_management')) return [[{ id: 7, rule_name: 'Scale winners: ACoS under target' }, { id: 8, rule_name: 'Cut losers' }]];
      if (sql.includes("action IN ('raise','lower')")) return [[{ entity_id: 'K1', created_at: sec('2026-11-03'), reason: 'Bid INCREASE 15%. Based on 40 clicks and 5 orders at 20% ACoS.' }]];
      if (sql.includes("action = 'held'")) return [[{ reason: 'Only 12 clicks, raise needs 20', n: 3 }, { reason: 'Only 15 clicks, raise needs 20', n: 2 }]];
      if (sql.includes('FROM bid_outcomes')) return [[{ entity_id: 'K1', changed_on: '2026-11-03', verdict: 'worked', reason: 'Raising the bid worked: sales up.', too_few: 0 }]];
      if (sql.includes('MAX(seen)')) return [[{ n: 3, seen: 120 }]];
      if (sql.includes('MAX(holdout)')) return [[{ holdout: 12, held: 5 }]];
      if (sql.includes('FROM sp_targeting_report')) return [[{ id: 'K1', spend: 50 }, { id: 'K2', spend: 80 }]];
      if (sql.includes('FROM change_events')) {
        return [[
          { id: 91, entity_type: 'negative_keyword', entity_label: 'cheap shoes', entity_id: 'N1', campaign_name: 'Camp One', field: 'created', created_at: sec('2026-11-04') },
          { id: 92, entity_type: 'keyword', entity_label: 'running shoes', entity_id: 'K9', campaign_name: 'Camp Two', field: 'created', created_at: sec('2026-11-04') },
        ]];
      }
      return [[]];
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(pool.query).mockResolvedValue([[
    { id: 1, name: 'Ann', db_name: 'esf_db_a' },
    { id: 2, name: 'Bob', db_name: 'esf_db_b' },
    { id: 3, name: 'Cid', db_name: 'esf_db_c' },
  ]] as never);
  vi.mocked(aiManagedUsers).mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 3 }] as never);
  vi.mocked(aiMarketsOf).mockResolvedValue({ masters: [], autopilot: [], markets: [MKT] } as never);
  vi.mocked(adTotals).mockResolvedValue({ spend: 100, sales: 400, orders: 10 });
  vi.mocked(autopilotInsightsService.outcomes).mockResolvedValue({
    currency: '$', wasted_spend_stopped: { amount: 33.5, terms: 4 }, keywords_found: { count: 2, sales_since: 120, orders_since: 3 },
    bids: { lowered: 0, raised: 0, avg_cut_pct: null }, performance: null,
  } as never);
  vi.mocked(aiImpactService.impact).mockResolvedValue({
    window_days: 14, data_through: '2026-11-10', comparison: 'untouched', holdout_pct: 10,
    lowered: { changes: 5, keywords: 5, ai: { acos_before: 40, acos_after: 30 } as never, comparison: { acos_before: 40, acos_after: 38 } as never, effect: { acos_pts: -8, sales_pts: -3, spend_pts: -10 }, verdict: 'helped' },
    raised: { changes: 4, keywords: 4, ai: { acos_before: 20, acos_after: 30 } as never, comparison: { acos_before: 20, acos_after: 21 } as never, effect: { acos_pts: 9, sales_pts: 1, spend_pts: 20 }, verdict: 'hurt' },
    note: 'Compared with untouched keywords.',
  });
  vi.mocked(changeEffectService.effectsFor).mockImplementation(async (_db, _m, rows) => new Map(rows.map((r) => [r.id,
    r.entity_type === 'negative_keyword'
      ? { kind: 'blocked', days: 0, before: { days: 30, clicks: 30, spend: 22.5, sales: 0, orders: 0, acos: null }, after: null, verdict: null, reason: null, too_soon: false }
      : r.field === 'created'
        ? { kind: 'added', days: 5, before: null, after: { days: 5, clicks: 9, spend: 4, sales: 30, orders: 1, acos: 13.3 }, verdict: null, reason: null, too_soon: false }
        : { kind: 'bid', days: 9, before: { days: 14, clicks: 40, spend: 20, sales: 10, orders: 1, acos: 200 }, after: { days: 9, clicks: 30, spend: 9, sales: 10, orders: 1, acos: 90 }, verdict: 'worked', reason: 'Lowering the bid worked.', too_soon: false },
  ])) as never);
  vi.mocked(getTenantPool).mockImplementation((db: string) => (
    db === 'esf_db_a' ? tenant({ logs: LOGS }) : db === 'esf_db_b' ? tenant({ fail: true }) : tenant()
  ) as never);
  vi.mocked(teamRecipients).mockReturnValue(['ops@bidbison.com']);
});

describe('build', () => {
  it('reports each AI change with its reason and effect, and the summary counts', async () => {
    const r = await aiProgressReportService.build({ from: FROM, to: TO });
    const a = r.accounts.find((x) => x.user_id === 1)!;
    expect(a.error).toBeNull();
    expect(a.summary).toMatchObject({ checks: 3, keywords_watched: 120, changes: 2, raised: 1, lowered: 1, rollbacks: 1, holdout: 12, held: 5, terms_blocked: 4, keywords_added: 2, wasted_spend_stopped: 33.5 });
    expect(a.reasons.raised).toEqual([{ reason: 'Scale winners: ACoS under target', n: 1 }]);
    expect(a.reasons.lowered).toEqual([{ reason: 'Rollback of an earlier change judged worse', n: 1 }]);
    // Numbers stripped, so the two "Only N clicks" holds group as one reason.
    expect(a.reasons.held).toEqual([{ reason: 'Only N clicks, raise needs N', n: 5 }]);

    // Biggest spender first (K2, 80), then K1.
    expect(a.decisions.shown.map((d) => d.keyword)).toEqual(['blue shoes', 'red shoes']);
    const raise = a.decisions.shown[1]!;
    expect(raise.why).toContain('Based on 40 clicks');
    expect(raise.effect).toMatchObject({ verdict: 'worked', source: 'ai_check', text: 'Raising the bid worked: sales up.' });
    const cut = a.decisions.shown[0]!;
    expect(cut.rollback).toBe(true);
    expect(cut.why).toMatch(/^Rolled back the raise/);
    expect(cut.effect).toMatchObject({ verdict: 'worked', source: 'measured' });
    expect(cut.effect.after).toMatchObject({ days: 9, spend: 9 });

    expect(a.harvest.blocked[0]).toMatchObject({ label: 'cheap shoes', effect: expect.stringContaining('$22.50') });
    expect(a.harvest.added[0]).toMatchObject({ label: 'running shoes', effect: expect.stringContaining('$30.00 sales') });
    expect(a.kpis.current).toEqual({ spend: 100, sales: 400, orders: 10, acos: 25 });
    expect(a.weeks).toHaveLength(1);
    expect(a.weeks[0]).toMatchObject({ week_start: FROM, week_end: TO, changes: 2, raised: 1, lowered: 1, worked: 1 });
    expect(r.totals.hurt[0]).toContain('raising bids hurt');
  });

  it('keeps an account with no changes, with zeros', async () => {
    const r = await aiProgressReportService.build({ from: FROM, to: TO });
    const c = r.accounts.find((x) => x.user_id === 3)!;
    expect(c.error).toBeNull();
    expect(c.summary.changes).toBe(0);
    expect(c.decisions).toEqual({ shown: [], more: 0 });
  });

  it('lists a failing account with its error and still builds the others', async () => {
    const r = await aiProgressReportService.build({ from: FROM, to: TO });
    const b = r.accounts.find((x) => x.user_id === 2)!;
    expect(b.error).toContain('Table broken');
    expect(r.totals).toMatchObject({ accounts: 2, failed: 1, changes: 2 });
  });

  it('includes an account not managed today only when it had AI activity in the window', async () => {
    vi.mocked(aiManagedUsers).mockResolvedValue([{ id: 1 }] as never);
    vi.mocked(getTenantPool).mockImplementation((db: string) => (
      db === 'esf_db_a' ? tenant({ logs: LOGS }) : db === 'esf_db_b' ? tenant({ distinct: ['A1F83G8C2ARO7P'] }) : tenant()
    ) as never);
    const r = await aiProgressReportService.build({ from: FROM, to: TO });
    expect(r.accounts.map((a) => [a.user_id, a.managed_today])).toEqual(expect.arrayContaining([[1, true], [2, false]]));
    expect(r.accounts.some((a) => a.user_id === 3)).toBe(false);
  });

  it('shows the top N lines and counts the rest', async () => {
    const r = await aiProgressReportService.build({ from: FROM, to: TO, userIds: [1], topN: 1 });
    expect(r.accounts).toHaveLength(1);
    expect(r.accounts[0]!.decisions.shown).toHaveLength(1);
    expect(r.accounts[0]!.decisions.more).toBe(1);
  });
});

describe('helpers', () => {
  it('weeksOf gives Monday weeks clipped to the window', () => {
    expect(weeksOf('2026-11-04', '2026-11-12')).toEqual([
      { start: '2026-11-04', end: '2026-11-08' }, { start: '2026-11-09', end: '2026-11-12' },
    ]);
  });
  it('groupReasons merges reasons that differ only in numbers', () => {
    expect(groupReasons([{ reason: 'ACoS 40% over $1.20', n: 1 }, { reason: 'ACoS 55% over $0.90', n: 2 }])).toEqual([{ reason: 'ACoS N over N', n: 3 }]);
  });
  it('hurtLines skips failed accounts', () => {
    expect(hurtLines([{ error: 'x' } as never])).toEqual([]);
  });
});

describe('engine changelog', () => {
  it('prints only the entries inside the window, oldest first', () => {
    const got = engineChangesBetween('2026-11-05', '2026-11-12');
    expect(got.length).toBeGreaterThan(0);
    expect(got.every((e) => e.date >= '2026-11-05' && e.date <= '2026-11-12')).toBe(true);
    expect(got.map((e) => e.date)).toEqual([...got.map((e) => e.date)].sort());
    expect(engineChangesBetween('2020-01-01', '2020-12-31')).toEqual([]);
  });
  it('has valid dates and no em dashes', () => {
    for (const e of AI_ENGINE_CHANGELOG) {
      expect(e.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(`${e.title} ${e.description}`).not.toContain('—');
    }
  });
});

describe('renderPdf', () => {
  it('returns a non-empty PDF', async () => {
    const r = await aiProgressReportService.build({ from: FROM, to: TO });
    const pdf = await aiProgressReportService.renderPdf(r);
    expect(pdf.length).toBeGreaterThan(2000);
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
  }, 30_000);
});

describe('sendWeekly', () => {
  it('builds the last 7 days and mails the PDF', async () => {
    await aiProgressReportService.sendWeekly(new Date('2026-11-16T05:00:00Z'));
    expect(sendAiProgressReport).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(sendAiProgressReport).mock.calls[0]![0];
    expect(arg).toMatchObject({ from: '2026-11-09', to: '2026-11-15' });
    expect(arg.pdf.subarray(0, 4).toString()).toBe('%PDF');
    expect(arg.engineChanges.join(' ')).toContain('2026-11-12');
  }, 30_000);

  it('does nothing without team recipients', async () => {
    vi.mocked(teamRecipients).mockReturnValue([]);
    await aiProgressReportService.sendWeekly(new Date('2026-11-16T05:00:00Z'));
    expect(pool.query).not.toHaveBeenCalled();
    expect(sendAiProgressReport).not.toHaveBeenCalled();
  });
});
