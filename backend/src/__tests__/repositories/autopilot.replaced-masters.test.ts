/**
 * Tests for replacedMasterIds: which Autopilot strategies the AI Strategies list hides.
 *
 * Every Autopilot plan switches the previous plan's strategies off and starts its own. The
 * list used to show every switched-off copy, which read as "my strategies keep turning off"
 * (That Mouse). Only the latest applied plan per marketplace is current.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query })) }));

const { autopilotRepository } = await import('../../repositories/autopilot.repository.js');

beforeEach(() => {
  vi.clearAllMocks();
});

const rows = (r: unknown[]) => [r, []];

describe('replacedMasterIds', () => {
  it('keeps the latest applied plan of each marketplace and hides every older one', async () => {
    query.mockResolvedValueOnce(rows([
      { id: 13, marketplace_id: 'UK', status: 'applied', applied_master_ids: '[45,46,47]', applied_at: 100 },
      { id: 14, marketplace_id: 'UK', status: 'applied', applied_master_ids: '[48,49,50]', applied_at: 200 },
      { id: 15, marketplace_id: 'UK', status: 'applied', applied_master_ids: '[51,52,53]', applied_at: 300 },
      { id: 2, marketplace_id: 'US', status: 'applied', applied_master_ids: '[7,8]', applied_at: 50 },
    ]));
    const replaced = await autopilotRepository.replacedMasterIds('esf_db_test');
    expect([...replaced].sort((a, b) => a - b)).toEqual([45, 46, 47, 48, 49, 50]);
  });

  it('hides the strategies of plans that were never applied', async () => {
    query.mockResolvedValueOnce(rows([
      { id: 12, marketplace_id: 'US', status: 'superseded', applied_master_ids: '[72,73]', applied_at: null },
      { id: 13, marketplace_id: 'US', status: 'staged', applied_master_ids: '[79,80]', applied_at: null },
    ]));
    const replaced = await autopilotRepository.replacedMasterIds('esf_db_test');
    expect([...replaced].sort((a, b) => a - b)).toEqual([72, 73, 79, 80]);
  });

  it('hides nothing when the plans cannot be read', async () => {
    query.mockRejectedValueOnce(new Error('no table'));
    expect((await autopilotRepository.replacedMasterIds('esf_db_test')).size).toBe(0);
  });
});
