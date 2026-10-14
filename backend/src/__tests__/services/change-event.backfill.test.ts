/**
 * History import from the old automation log (backfillChangeEventsFromLogs).
 *
 * THE RULE THESE PIN. The import is incremental: it copies only log rows newer than the
 * newest copied row, never at or past the first change recorded live, and stops for good
 * once the live writer has taken over. A once-ever copy lost every change made between the
 * first copy and the deploy.
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));

const { backfillChangeEventsFromLogs } = await import('../../services/change-event.service.js');

function fakeConn(copied_up_to: number | null, live_from: number | null) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    if (sql.includes('copied_up_to')) return [[{ copied_up_to, live_from }]];
    if (sql.includes('AS t FROM change_events')) return [[{ t: live_from }]];
    return [{}];
  });
  return {
    conn: { query },
    calls,
    inserts: () => calls.filter((c) => c.sql.includes('INSERT INTO change_events')),
    upgrades: () => calls.filter((c) => /SET (ce.)?entity_id/.test(c.sql)),
    marks: () => calls.filter((c) => c.sql.includes('SET imported = 1')),
  };
}

describe('backfillChangeEventsFromLogs', () => {
  it('copies everything on the first run', async () => {
    const f = fakeConn(null, null);
    await backfillChangeEventsFromLogs(f.conn);
    expect(f.inserts()).toHaveLength(1);
    expect(f.inserts()[0]!.params).toEqual([]);
  });

  it('copies only what is newer than the last copy on later runs', async () => {
    const f = fakeConn(1_790_000_000, null);
    await backfillChangeEventsFromLogs(f.conn);
    expect(f.inserts()[0]!.sql).toContain('AND x.created_at > ?');
    expect(f.inserts()[0]!.params).toEqual([1_790_000_000]);
  });

  it('stops short of the first change recorded live', async () => {
    const f = fakeConn(1_790_000_000, 1_791_000_000);
    await backfillChangeEventsFromLogs(f.conn);
    expect(f.inserts()[0]!.sql).toContain('AND x.created_at < ?');
    expect(f.inserts()[0]!.params).toEqual([1_790_000_000, 1_791_000_000]);
  });

  it('marks imported rows as imported and copies with the Amazon id', async () => {
    const f = fakeConn(null, null);
    await backfillChangeEventsFromLogs(f.conn);
    expect(f.marks()).toHaveLength(1);
    expect(f.inserts()[0]!.sql).toContain('imported)');
    expect(f.inserts()[0]!.sql).toContain('l.keyword_id');
  });

  it('gives earlier imported rows their id, so they can be undone', async () => {
    const f = fakeConn(1_790_000_000, null);
    await backfillChangeEventsFromLogs(f.conn);
    // campaigns straight from their own column, keywords/targets matched back to the log
    expect(f.upgrades()).toHaveLength(2);
    expect(f.upgrades()[0]!.sql).toContain('SET entity_id = campaign_id');
    expect(f.upgrades()[1]!.sql).toContain('JOIN');
    for (const u of f.upgrades()) expect(u.sql).toContain('imported = 1');
  });

  it('does nothing once the live writer has taken over', async () => {
    const f = fakeConn(1_791_000_005, 1_791_000_000);
    await backfillChangeEventsFromLogs(f.conn);
    expect(f.inserts()).toHaveLength(0);
  });
});
