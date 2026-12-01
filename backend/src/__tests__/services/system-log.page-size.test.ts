import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));

import { pageSizeOf } from '../../services/system-log.service.js';

describe('log pages: page size', () => {
  it("reads the client's per-page (and the older per_page)", () => {
    expect(pageSizeOf({ 'per-page': '10' })).toBe(10);
    expect(pageSizeOf({ per_page: '50' })).toBe(50);
    expect(pageSizeOf({})).toBeUndefined();
    expect(pageSizeOf({ 'per-page': 'x' })).toBeUndefined();
  });
});
