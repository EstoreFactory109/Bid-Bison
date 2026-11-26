/** The log modals' status filter on rule-management/get-applied-rule-logs. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query }) }));

import { advertisingRepository } from '../../repositories/advertising.repository.js';

describe('applied rule logs: status filter', () => {
  beforeEach(() => {
    query.mockImplementation(async (sql: string) => (/COUNT\(\*\)/.test(sql) ? [[{ total: 0 }], null] : [[], null]));
  });

  it('filters by a known status', async () => {
    await advertisingRepository.getAppliedRuleLogs('db', { master_rule_id: 5, status: 'failed' }, 10, 0);
    const [sql, params] = query.mock.calls.find(([s]) => /FROM adv_applied_rule_logs/.test(String(s)) && /LIMIT/.test(String(s)))!;
    expect(sql).toMatch(/status = \?/);
    expect(params).toContain('failed');
  });

  it('ignores an unknown status instead of putting it in the query', async () => {
    await advertisingRepository.getAppliedRuleLogs('db', { master_rule_id: 5, status: "x' OR 1=1" }, 10, 0);
    const [sql, params] = query.mock.calls.find(([s]) => /FROM adv_applied_rule_logs/.test(String(s)) && /LIMIT/.test(String(s)))!;
    expect(sql).not.toMatch(/status = \?/);
    expect(params).not.toContain("x' OR 1=1");
  });
});
