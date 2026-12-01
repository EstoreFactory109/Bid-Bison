/**
 * The History list's filters reach the SQL: who, a date window (one day or a span) and search.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query })) }));

const { changeEventRepository } = await import('../../repositories/change-event.repository.js');

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue([[]]);
});

const base = { marketplaceId: 'M1', who: 'all' as const, since: null, until: null, search: '', page: 1, pageSize: 50 };


describe('changeEventRepository.list', () => {
  it('limits to a picked day: since inclusive, until exclusive', async () => {
    await changeEventRepository.list('db', { ...base, since: 1_757_548_800, until: 1_757_635_200 });
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toMatch(/created_at >= \?/);
    expect(sql).toMatch(/created_at < \?/);
    expect(params).toEqual(['M1', 1_757_548_800, 1_757_635_200, 51, 0]);
  });

  it('has no date condition for "All"', async () => {
    await changeEventRepository.list('db', base);
    expect(String(query.mock.calls[0]![0])).not.toMatch(/created_at [<>]/);
  });

  it('reports a next page from the one extra row', async () => {
    query.mockResolvedValue([Array.from({ length: 3 }, (_, i) => ({ id: i, marketplace_id: 'M1', entity_type: 'keyword', field: 'bid', source: 'you', created_at: 1 }))]);
    const out = await changeEventRepository.list('db', { ...base, pageSize: 2 });
    expect(out.rows).toHaveLength(2);
    expect(out.hasMore).toBe(true);
  });

  it('shows only one strategy when asked', async () => {
    await changeEventRepository.list('db', { ...base, ruleId: 9 });
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toMatch(/source_id = \?/);
    expect(params).toContain(9);
  });

  it('filters by who', async () => {
    await changeEventRepository.list('db', { ...base, who: 'auto' });
    // "Bid Bison" is everything Bid Bison did: not the seller, and not changes made outside it.
    expect(String(query.mock.calls[0]![0])).toMatch(/source NOT IN \('you', 'outside'\)/);
  });

  it('filters to the changes made outside Bid Bison', async () => {
    await changeEventRepository.list('db', { ...base, who: 'outside' });
    expect(String(query.mock.calls[0]![0])).toMatch(/source = 'outside'/);
  });

  it('filters by type of change', async () => {
    await changeEventRepository.listGroups('db', { ...base, kind: 'negative' });
    expect(String(query.mock.calls[0]![0])).toMatch(/entity_type IN \('negative_keyword','negative_target'\)/);
  });

  it('a search for a change-type word also finds changes of that type', async () => {
    await changeEventRepository.listGroups('db', { ...base, search: 'blocked' });
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toMatch(/ad_group_name LIKE \? OR entity_type IN \('negative_keyword','negative_target'\)\)/);
    expect(params).toEqual(['M1', '%blocked%', '%blocked%', '%blocked%', 51, 0]);
  });
});
