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
    return sql.includes('copied_up_to') ? [[{ copied_up_to, live_from }]] : [{}];
  });
  return { conn: { query }, calls, inserts: () => calls.filter((c) => c.sql.includes('INSERT INTO change_events')) };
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

  it('does nothing once the live writer has taken over', async () => {
    const f = fakeConn(1_791_000_005, 1_791_000_000);
    await backfillChangeEventsFromLogs(f.conn);
    expect(f.inserts()).toHaveLength(0);
  });
});
