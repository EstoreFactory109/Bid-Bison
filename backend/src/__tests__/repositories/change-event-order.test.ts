import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() } }));

const { orderSql } = await import('../../repositories/change-event.repository.js');

describe('History order', () => {
  it('is newest first unless oldest first is asked for', () => {
    expect(orderSql()).toBe('DESC');
    expect(orderSql('newest')).toBe('DESC');
    expect(orderSql('oldest')).toBe('ASC');
  });
});
