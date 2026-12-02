/** An AI strategy's "<preset> · N campaigns" name follows its real campaign count. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../lib/queue.js', () => ({ ruleEvaluationQueue: { add: vi.fn() } }));

const { strategyRenameFor } = await import('../../services/rule-preset.service.js');

describe('strategyRenameFor', () => {
  const preset = 'New Launch - Get Found Fast';

  it('puts a stale count right (That Mouse: "1 campaign" over 2)', () => {
    expect(strategyRenameFor(`${preset} · 1 campaign`, preset, 2)).toBe(`${preset} · 2 campaigns`);
    expect(strategyRenameFor(`${preset} · 6 campaigns`, preset, 1)).toBe(`${preset} · 1 campaign`);
  });

  it('keeps a name the seller chose, or one already right', () => {
    expect(strategyRenameFor('My launch plan', preset, 3)).toBeUndefined();
    expect(strategyRenameFor(`Other preset · 2 campaigns`, preset, 3)).toBeUndefined();
    expect(strategyRenameFor(`${preset} · 2 campaigns`, preset, 2)).toBeUndefined();
    expect(strategyRenameFor(`${preset} · 2 campaigns`, undefined, 3)).toBeUndefined();
  });
});
