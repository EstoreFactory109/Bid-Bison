/**
 * The AI check as the rule engine sees it: which keywords it must leave alone this check,
 * what it records, and what happens when its own bookkeeping breaks.
 *
 * THE RULES THESE PIN. A keyword the AI changed recently and is still measuring is held; one
 * whose change worked is kept; one whose change did nothing is handed back to the rules. The
 * verdicts are written once. And NOTHING here may stop a bid change: any failure reading or
 * writing history means "act as before", never an exception into the engine.
 */

import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'mysql2/promise';
import { AiCheck, aiHoldSet, targetAcosOf } from '../../services/ai-check.service.js';

interface Call { sql: string; params: unknown[] }

function fakePool(opts: {
  changes?: Array<Record<string, unknown>>;
  windows?: Array<Record<string, unknown>>;
  failOn?: string;
}) {
  const calls: Call[] = [];
  const pool = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (opts.failOn && sql.includes(opts.failOn)) throw new Error('db down');
      if (sql.includes('FROM master_rule_data')) return [[{ id: 5 }], null];
      if (sql.includes('INSERT INTO ai_check_runs')) return [{ insertId: 7, affectedRows: 1 }, null];
      if (sql.includes('MIN(created_at) AS at FROM ai_check_runs')) return [[{ at: Math.floor(Date.now() / 1000) - 90 * 86_400 }], null];
      if (sql.includes('FROM adv_applied_rule_logs')) return [opts.changes ?? [], null];
      if (sql.includes('FROM sp_targeting_report')) return [opts.windows ?? [], null];
      if (sql.includes('INSERT IGNORE INTO bid_outcomes')) return [{ affectedRows: 1 }, null];
      return [{ affectedRows: 1 }, null];
    }),
  };
  return { pool: pool as unknown as Pool, calls };
}

const change = (date: string, oldBid: number, newBid: number, id = 'kw1') => ({
  keyword_id: id, keyword_text: 'blue shoes', match_type: 'BROAD', campaign_id: 'c1', campaign_name: 'Shoes',
  master_rule_id: 5, old_bid: oldBid, new_bid: newBid, d: date,
});

// Per-change numbers shaped like loadWindows' SQL output.
const windowRow = (p: { bSpend: number; bSales: number; aSpend: number; aSales: number; aClicks?: number; id?: string }) => ({
  id: p.id ?? 'kw1',
  b_clicks: 40, b_spend: p.bSpend, b_sales: p.bSales, b_orders: 5,
  a_clicks: p.aClicks ?? 30, a_spend: p.aSpend, a_sales: p.aSales, a_orders: p.aSales > 0 ? 3 : 0,
});

async function scopeOn(pool: Pool) {
  const check = await AiCheck.open(pool, { marketplaceId: 'MP1', trigger: 'schedule', live: true });
  expect(check).not.toBeNull();
  return check!.scopeFor(5, 'SP', 30, '2026-10-14');
}

describe('aiHoldSet', () => {
  it('holds a keyword whose last change is still being measured, and records why', async () => {
    const { pool, calls } = fakePool({
      changes: [change('2026-10-11', 1.0, 0.9)],
      windows: [windowRow({ bSpend: 40, bSales: 100, aSpend: 5, aSales: 30, aClicks: 6 })],
    });
    const scope = await scopeOn(pool);
    const holds = await aiHoldSet(pool, scope, ['c1']);

    expect([...holds]).toEqual(['kw1']);
    expect(scope.check.measuring.has('kw1')).toBe(true);
    const insert = calls.find((c) => c.sql.includes('INSERT INTO bid_decisions'))!;
    expect(insert.params).toContain('measuring');
    expect(insert.params.some((p) => typeof p === 'string' && p.startsWith('Measuring the last change'))).toBe(true);
    expect(calls.some((c) => c.sql.includes('bid_outcomes'))).toBe(false); // no verdict yet
  });

  it('keeps a change that worked and writes the verdict once', async () => {
    const { pool, calls } = fakePool({
      changes: [change('2026-10-05', 1.0, 0.9)],
      windows: [windowRow({ bSpend: 40, bSales: 100, aSpend: 20, aSales: 95 })],
    });
    const scope = await scopeOn(pool);
    const holds = await aiHoldSet(pool, scope, ['c1']);

    expect(holds.has('kw1')).toBe(true);
    expect(scope.check.kept.has('kw1')).toBe(true);
    const outcome = calls.find((c) => c.sql.includes('INSERT IGNORE INTO bid_outcomes'))!;
    expect(outcome.params).toContain('worked');
    expect(scope.check.counts().judged_worked).toBe(1);
  });

  it('hands a change that did nothing back to the rules, remembering the verdict', async () => {
    const { pool } = fakePool({
      changes: [change('2026-10-05', 1.0, 0.9)],
      windows: [windowRow({ bSpend: 30, bSales: 100, aSpend: 40, aSales: 105 })],
    });
    const scope = await scopeOn(pool);
    const holds = await aiHoldSet(pool, scope, ['c1']);

    expect(holds.size).toBe(0);
    expect(scope.check.prior.get('kw1')?.verdict).toBe('flat');
    expect(scope.check.counts().judged_flat).toBe(1);
  });

  it('asks the database once per campaign set, however many tiers call it', async () => {
    const { pool, calls } = fakePool({ changes: [change('2026-10-11', 1.0, 0.9)], windows: [windowRow({ bSpend: 40, bSales: 100, aSpend: 5, aSales: 30, aClicks: 6 })] });
    const scope = await scopeOn(pool);
    await aiHoldSet(pool, scope, ['c2', 'c1']);
    await aiHoldSet(pool, scope, ['c1', 'c2']);
    expect(calls.filter((c) => c.sql.includes('FROM adv_applied_rule_logs')).length).toBe(1);
  });

  it('fails open: a broken history query means no holds, not an exception', async () => {
    const { pool } = fakePool({ failOn: 'FROM adv_applied_rule_logs' });
    const scope = await scopeOn(pool);
    await expect(aiHoldSet(pool, scope, ['c1'])).resolves.toEqual(new Set());
  });

  it('holds nothing when the AI has never changed anything', async () => {
    const { pool } = fakePool({ changes: [] });
    const scope = await scopeOn(pool);
    expect((await aiHoldSet(pool, scope, ['c1'])).size).toBe(0);
  });
});

describe('AiCheck', () => {
  it('counts distinct keywords, and what is left over is "left alone"', async () => {
    const { pool } = fakePool({});
    const check = (await AiCheck.open(pool, { marketplaceId: 'MP1', trigger: 'schedule', live: true }))!;
    const scope = check.scopeFor(5, 'SP', 30, '2026-10-14');
    for (const id of ['a', 'b', 'c', 'd', 'e', 'a', 'b']) check.seen.add(id); // two tiers walk a and b twice
    await check.recordChange(scope, { keyword_id: 'a', old_bid: 1, new_bid: 1.1, display_change_text: 'Bid INCREASE 10%: $1 → $1.1' });
    await check.recordChange(scope, { keyword_id: 'b', old_bid: 1, new_bid: 0.9, display_change_text: 'Bid DECREASE 10%: $1 → $0.9' });
    check.measuring.add('c');

    expect(check.counts()).toMatchObject({ seen: 5, raised: 1, lowered: 1, measuring: 1, kept: 0, left_alone: 2 });
  });

  it('writes the numbers the decision was made on, and says when it is trying again', async () => {
    const { pool, calls } = fakePool({});
    const check = (await AiCheck.open(pool, { marketplaceId: 'MP1', trigger: 'schedule', live: true }))!;
    const scope = check.scopeFor(5, 'SP', 30, '2026-10-14');
    check.prior.set('kw1', {
      verdict: 'flat', reason: 'x', acosBefore: 30, acosAfter: 31, salesPerDayBefore: 1, salesPerDayAfter: 1, date: '2026-10-05', direction: 'lower', oldBid: 1, newBid: 0.9,
    });
    await check.recordChange(scope, {
      keyword_id: 'kw1', keyword_text: 'blue shoes', old_bid: 1, new_bid: 0.9,
      display_change_text: 'Bid DECREASE 10%: $1 → $0.9', ai_metrics: { clicks: 31, orders: 2, acos: 44.3 },
    });
    const insert = calls.find((c) => c.sql.includes('INSERT INTO bid_decisions'))!;
    const reason = insert.params.find((p) => typeof p === 'string' && p.includes('Based on'))!;
    expect(reason).toContain('31 clicks');
    expect(reason).toContain('44.3% ACoS');
    expect(reason).toContain('The change on 2026-10-05 did not pay off');
    expect(insert.params).toContain('lower');
  });

  it('ignores a "change" that did not change the bid', async () => {
    const { pool, calls } = fakePool({});
    const check = (await AiCheck.open(pool, { marketplaceId: 'MP1', trigger: 'schedule', live: true }))!;
    await check.recordChange(check.scopeFor(5, 'SP', 30, '2026-10-14'), { keyword_id: 'a', old_bid: 1, new_bid: 1 });
    expect(check.counts().raised + check.counts().lowered).toBe(0);
    expect(calls.some((c) => c.sql.includes('INSERT INTO bid_decisions'))).toBe(false);
  });

  it('preview mode writes nothing but still judges', async () => {
    const { pool, calls } = fakePool({ changes: [change('2026-10-11', 1.0, 0.9)], windows: [windowRow({ bSpend: 40, bSales: 100, aSpend: 5, aSales: 30, aClicks: 6 })] });
    const check = (await AiCheck.open(pool, { marketplaceId: 'MP1', trigger: 'manual', live: false }))!;
    const holds = await aiHoldSet(pool, check.scopeFor(5, 'SP', 30, '2026-10-14'), ['c1']);
    expect(holds.has('kw1')).toBe(true);
    expect(calls.some((c) => c.sql.includes('INSERT INTO ai_check_runs'))).toBe(false);
    expect(calls.some((c) => c.sql.includes('INSERT INTO bid_decisions'))).toBe(false);
  });

  it('returns null rather than throwing when it cannot open', async () => {
    const { pool } = fakePool({ failOn: 'FROM master_rule_data' });
    await expect(AiCheck.open(pool, { marketplaceId: 'MP1', trigger: 'schedule', live: true })).resolves.toBeNull();
  });

  it('finish() stores the headline and counts', async () => {
    const { pool, calls } = fakePool({});
    const check = (await AiCheck.open(pool, { marketplaceId: 'MP1', trigger: 'schedule', live: true }))!;
    check.seen.add('a');
    await check.finish(true);
    const upd = calls.find((c) => c.sql.includes('UPDATE ai_check_runs'))!;
    expect(upd.params[0]).toBe('done');
    expect(upd.params).toContain('AI checked 1 keyword: 1 already fine and left alone.');
  });
});

describe('targetAcosOf', () => {
  it('reads the strategy metadata and shrugs off anything else', () => {
    expect(targetAcosOf(JSON.stringify({ ai_strategy: true, target_acos: 25 }))).toBe(25);
    expect(targetAcosOf('Manual rule description')).toBeNull();
    expect(targetAcosOf(null)).toBeNull();
    expect(targetAcosOf(JSON.stringify({ target_acos: 0 }))).toBeNull();
  });
});
