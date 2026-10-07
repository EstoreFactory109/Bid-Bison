/**
 * The restore sweep is the only thing that puts a keyword back to its pre-day-parting bid once
 * the schedule that moved it stops running. Before it existed, switching a schedule off mid-
 * window left every keyword at the multiplied bid indefinitely.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
const bulkUpdateKeywordBids = vi.fn();

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../lib/amazon-advertising.client.js', () => ({ AmazonAdvertisingClient: vi.fn() }));

const { daypartingRestoreService, pendingRestoreKeywordIds } = await import('../../services/dayparting-restore.service.js');
const { getTenantPool } = await import('../../lib/tenant-db.js');
const { AmazonAdvertisingClient } = await import('../../lib/amazon-advertising.client.js');

type Row = Record<string, unknown>;
let orphans: Row[];
let activeTracked: Row[];
let meta: Row[];

const sqlCalls = () => query.mock.calls.map((c) => ({ sql: String(c[0]), params: c[1] as unknown[] }));

beforeEach(() => {
  vi.clearAllMocks();
  orphans = [];
  activeTracked = [];
  meta = [];
  (getTenantPool as ReturnType<typeof vi.fn>).mockReturnValue({ query });
  (AmazonAdvertisingClient as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => ({ bulkUpdateKeywordBids }));
  bulkUpdateKeywordBids.mockImplementation(async (u: Array<{ keywordId: string }>) =>
    u.map((x) => ({ code: 'SUCCESS', keywordId: x.keywordId })));
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('SELECT s.id, s.day_parting_id')) return [orphans, null];
    if (sql.includes('SELECT s.id, s.keyword_id')) return [activeTracked, null];
    if (sql.includes('FROM all_targeting_list')) return [meta, null];
    return [{ affectedRows: 1 }, null];
  });
});

const orphan = (id: number, keywordId: string, original: number, mult: number, dp = 7): Row => ({
  id, day_parting_id: dp, keyword_id: keywordId, campaign_id: 'C1',
  original_bid: original, applied_bid: original * mult, applied_multiplier: mult,
});

describe('restoreOrphanedBids', () => {
  it('pushes the original bid for a stopped schedule and clears its state', async () => {
    orphans = [orphan(1, 'K1', 0.8, 0.5)];
    meta = [{ keyword_id: 'K1', campaign_id: 'C1', keyword_bid: 0.4 }];

    const n = await daypartingRestoreService.restoreOrphanedBids('esf_db_a', 'MKT');

    expect(n).toBe(1);
    expect(bulkUpdateKeywordBids).toHaveBeenCalledWith([{ keywordId: 'K1', bid: 0.8 }]);
    const calls = sqlCalls();
    expect(calls.some((c) => c.sql.includes('INSERT INTO day_parting_history_logs'))).toBe(true);
    expect(calls.find((c) => c.sql.startsWith('DELETE FROM day_parting_bid_state'))?.params).toEqual([[1]]);
  });

  // A schedule re-saved twice leaves two orphans; the later one may have captured a bid that
  // was already multiplied. Only the oldest is the true pre-day-parting value.
  it('restores to the OLDEST orphan when a keyword has several', async () => {
    orphans = [orphan(9, 'K1', 0.4, 0.5, 8), orphan(3, 'K1', 0.8, 0.5, 7)];

    await daypartingRestoreService.restoreOrphanedBids('esf_db_a', 'MKT');

    expect(bulkUpdateKeywordBids).toHaveBeenCalledWith([{ keywordId: 'K1', bid: 0.8 }]);
  });

  it('keeps the state of keywords Amazon rejected so the next sweep retries them', async () => {
    orphans = [orphan(1, 'K1', 0.8, 0.5), orphan(2, 'K2', 1.0, 1.5)];
    bulkUpdateKeywordBids.mockResolvedValue([
      { code: 'SUCCESS', keywordId: 'K1' }, { code: 'INVALID_ARGUMENT', keywordId: 'K2' },
    ]);

    await daypartingRestoreService.restoreOrphanedBids('esf_db_a', 'MKT');

    const del = sqlCalls().filter((c) => c.sql.startsWith('DELETE FROM day_parting_bid_state'));
    expect(del.map((d) => d.params)).toEqual([[[1]]]);
  });

  it('merges into a re-saved active schedule instead of undoing it', async () => {
    orphans = [orphan(1, 'K1', 0.8, 0.5)];
    activeTracked = [{ id: 50, keyword_id: 'K1' }];

    const n = await daypartingRestoreService.restoreOrphanedBids('esf_db_a', 'MKT');

    expect(n).toBe(0);
    expect(bulkUpdateKeywordBids).not.toHaveBeenCalled();
    const upd = sqlCalls().find((c) => c.sql.startsWith('UPDATE day_parting_bid_state SET original_bid'));
    expect(upd?.params).toEqual([0.8, 50]);
  });

  it('only tidies neutral orphans — no Amazon call', async () => {
    orphans = [orphan(1, 'K1', 0.8, 1)];

    await daypartingRestoreService.restoreOrphanedBids('esf_db_a', 'MKT');

    expect(bulkUpdateKeywordBids).not.toHaveBeenCalled();
    expect(sqlCalls().find((c) => c.sql.startsWith('DELETE FROM day_parting_bid_state'))?.params).toEqual([[1]]);
  });

  it('never throws', async () => {
    orphans = [orphan(1, 'K1', 0.8, 0.5)];
    bulkUpdateKeywordBids.mockRejectedValue(new Error('Amazon down'));

    await expect(daypartingRestoreService.restoreOrphanedBids('esf_db_a', 'MKT')).resolves.toBe(0);
  });
});

describe('pendingRestoreKeywordIds', () => {
  it('lists keywords still held by a stopped schedule', async () => {
    query.mockResolvedValueOnce([[{ keyword_id: 'K1' }, { keyword_id: 'K2' }], null]);
    const ids = await pendingRestoreKeywordIds({ query } as never, 'MKT');
    expect([...ids]).toEqual(['K1', 'K2']);
  });
});
