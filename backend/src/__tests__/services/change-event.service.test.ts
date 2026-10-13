/**
 * Tests for the History writer: it must record only real, accepted changes, and never
 * throw — a change already live on Amazon must not be reported as failed over a log row.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../utils/logger.js', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { changeEventService, acceptedIds, adTypeOf, valueText } from '../../services/change-event.service.js';

const base = { marketplace_id: 'M1', entity_type: 'keyword' as const, entity_id: 'k1', source: 'you' as const };

describe('changeEventService.record', () => {
  it('skips "changes" that changed nothing', async () => {
    const query = vi.fn().mockResolvedValue([{ insertId: 1 }]);
    const id = await changeEventService.record({ query } as never, [
      { ...base, field: 'bid', old_value: 0.5, new_value: '0.5' },
      { ...base, field: 'state', old_value: 'enabled', new_value: 'ENABLED' },
    ]);
    expect(id).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });

  it('writes real changes in one statement and returns the first id', async () => {
    const query = vi.fn().mockResolvedValue([{ insertId: 42 }]);
    const id = await changeEventService.record({ query } as never, [
      { ...base, field: 'bid', old_value: 0.5, new_value: 0.65 },
      { ...base, field: 'created' },
    ]);
    expect(id).toBe(42);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0]!;
    expect(sql).toMatch(/INSERT INTO change_events/);
    expect(params).toContain('0.65');
  });

  it('never throws when the insert fails', async () => {
    const query = vi.fn().mockRejectedValue(new Error('table missing'));
    await expect(changeEventService.record({ query } as never, [{ ...base, field: 'created' }])).resolves.toBeNull();
  });
});

describe('acceptedIds', () => {
  it('keeps only ids Amazon said SUCCESS for, whichever field they sit in', () => {
    const ids = acceptedIds([
      { code: 'SUCCESS', campaignId: 'k1' },
      { code: 'SUCCESS', keywordId: 'k2' },
      { code: 'INVALID_ARGUMENT', campaignId: 'k3' },
      { code: 'SUCCESS', adId: 'a1', campaignId: 'a1' },
    ]);
    expect([...ids].sort()).toEqual(['a1', 'k1', 'k2']);
  });

  it('is empty for a non-array response', () => {
    expect(acceptedIds(undefined).size).toBe(0);
  });
});

describe('helpers', () => {
  it('folds every ad-type spelling to SP / SB / SD', () => {
    expect(adTypeOf('SPONSORED_BRANDS')).toBe('SB');
    expect(adTypeOf('sd')).toBe('SD');
    expect(adTypeOf(null)).toBe('SP');
  });

  it('stores numbers to the cent', () => {
    expect(valueText(0.6499999)).toBe('0.65');
    expect(valueText('PAUSED')).toBe('PAUSED');
    expect(valueText(null)).toBeNull();
  });
});
