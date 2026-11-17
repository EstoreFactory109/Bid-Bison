/**
 * Golden SQL for every query the History page (`GET /history`) sends to `change_events`.
 *
 * The "filters and params" snapshots were recorded BEFORE the card list moved off a
 * ROW_NUMBER() window over the whole marketplace (Nov 2026) and passed unchanged after it:
 * the WHERE clause and bind parameters of each filter combination decide which cards the
 * seller sees and must never change silently. The full SQL is pinned too, so a rewrite of
 * the query shape is a deliberate snapshot update (the result was checked equal on a real
 * account, every page in both orders, before the update).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query })) }));

const { changeEventRepository } = await import('../../repositories/change-event.repository.js');
type Q = Parameters<typeof changeEventRepository.listGroups>[1];

function normSql(sql: unknown): string {
  return String(sql).replace(/\s+/g, ' ').replace(/ ?([(),*/]) ?/g, '$1').trim();
}

/** The filter part of a History list query: everything after the first WHERE up to GROUP BY / closing paren. */
function whereOf(sql: string): string {
  const m = /WHERE (marketplace_id = \?.*?)(?:\)g WHERE|GROUP BY|ORDER BY)/.exec(sql);
  return m ? m[1]!.trim() : '<none>';
}

const base: Q = { marketplaceId: 'M1', who: 'all', since: null, until: null, search: '', page: 1, pageSize: 50 };

const COMBOS: Record<string, Partial<Q>> = {
  'all, all time': {},
  'you': { who: 'you' },
  'auto': { who: 'auto' },
  'outside': { who: 'outside' },
  'autopilot with owned rules': { who: 'autopilot', autopilotRuleIds: [11, 12] },
  'autopilot without owned rules': { who: 'autopilot', autopilotRuleIds: [] },
  'since only': { since: 1_757_548_800 },
  'one day': { since: 1_757_548_800, until: 1_757_635_200 },
  'one rule': { ruleId: 9 },
  'search with wildcards': { search: 'red 50%_off\\x' },
  'page 3': { page: 3 },
  'oldest first': { order: 'oldest' },
  'everything': {
    who: 'autopilot', autopilotRuleIds: [7], since: 100, until: 200, ruleId: 7,
    search: 'shoe', page: 2, pageSize: 10, order: 'oldest',
  },
};

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue([[]]);
});

describe('History list SQL (golden)', () => {
  for (const [name, over] of Object.entries(COMBOS)) {
    it(`filters and params: ${name}`, async () => {
      await changeEventRepository.listGroups('db', { ...base, ...over });
      expect(query).toHaveBeenCalledTimes(1);
      const [sql, params] = query.mock.calls[0]!;
      expect({ where: whereOf(normSql(sql)), params }).toMatchSnapshot();
    });

    it(`full SQL: ${name}`, async () => {
      await changeEventRepository.listGroups('db', { ...base, ...over });
      expect(normSql(query.mock.calls[0]![0])).toMatchSnapshot();
    });
  }

  it('group counts and newest ids for a page', async () => {
    const rows = [
      { entity_type: 'keyword', entity_id: 'k1', field: 'bid' },
      { entity_type: 'campaign', entity_id: 'c1', field: 'state' },
      { entity_type: 'keyword', entity_id: 'k1', field: 'state' },
      { entity_type: 'keyword', entity_id: null, field: 'bid' },
    ];
    await changeEventRepository.groupCounts('db', 'M1', rows);
    await changeEventRepository.latestIds('db', 'M1', rows);
    expect(query.mock.calls.map(([sql, params]) => ({ sql: normSql(sql), params }))).toMatchSnapshot();
  });

  it('group counts and newest ids skip the query for a page with no ids', async () => {
    await changeEventRepository.groupCounts('db', 'M1', [{ entity_type: 'keyword', entity_id: null }]);
    await changeEventRepository.latestIds('db', 'M1', [{ entity_type: 'keyword', entity_id: null, field: 'bid' }]);
    expect(query).not.toHaveBeenCalled();
  });

  it('older changes of one group', async () => {
    await changeEventRepository.groupRows('db', 'M1', 'keyword', 'k1', 'created');
    await changeEventRepository.groupRows('db', 'M1', 'keyword', 'k1', 'bid', 20);
    expect(query.mock.calls.map(([sql, params]) => ({ sql: normSql(sql), params }))).toMatchSnapshot();
  });
});
