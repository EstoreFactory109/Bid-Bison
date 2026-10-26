import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() } }));

const { toV3Date } = await import('../../lib/amazon-advertising.client.js');

describe('toV3Date', () => {
  it('turns the v2-era YYYYMMDD into the YYYY-MM-DD SP v3 requires', () => {
    expect(toV3Date('20261026')).toBe('2026-10-26');
    expect(toV3Date('2026-10-26')).toBe('2026-10-26');
    expect(toV3Date(undefined)).toBeUndefined();
  });
});
