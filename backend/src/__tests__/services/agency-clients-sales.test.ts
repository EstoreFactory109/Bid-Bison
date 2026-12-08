/**
 * Agency "Manage Clients" rows carry the sales-snapshot figures (Sales (30d) / Products):
 * the snapshot's own numbers, the marketplace's currency, and nulls (not zeros) when the
 * client has no snapshot yet.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../repositories/user-management.repository.js', () => ({
  userManagementRepository: {
    getSellerIdsForAgency: vi.fn(async () => [1, 2]),
    findSellersByIdsPaginated: vi.fn(),
    findSellersByIds: vi.fn(),
  },
}));

const { userManagementService } = await import('../../services/user-management.service.js');
const { userManagementRepository } = await import('../../repositories/user-management.repository.js');

const base = { name: 'N', email: 'e@x.com', seller_name: null, user_type: 3, contact_no: null, pending_reports: 0, created_at: 1, updated_at: 2 };
const rows = [
  { ...base, id: 1, sales_30d: '12345.60', sales_30d_marketplace_id: 'A1F83G8C2ARO7P', products_count: 1200, sales_snapshot_at: 1765000000 },
  { ...base, id: 2, sales_30d: null, sales_30d_marketplace_id: null, products_count: null, sales_snapshot_at: null },
];

beforeEach(() => {
  vi.mocked(userManagementRepository.findSellersByIdsPaginated).mockResolvedValue({ data: rows as never, total: 2 });
});

describe('agency client list', () => {
  it('carries sales, currency, marketplace, products and the snapshot time', async () => {
    const out = await userManagementService.getAllSubUsers('7', { page: 1, pageSize: 10 }) as { records: Array<Record<string, unknown>> };
    expect(out.records[0]).toMatchObject({
      id: 1, sales_30d: 12345.6, sales_30d_currency: 'GBP', sales_30d_marketplace_id: 'A1F83G8C2ARO7P',
      products_count: 1200, sales_snapshot_at: 1765000000,
    });
  });

  it('a client with no snapshot has nulls, not zeros', async () => {
    const out = await userManagementService.getAllSubUsers('7', { page: 1, pageSize: 10 }) as { records: Array<Record<string, unknown>> };
    expect(out.records[1]).toMatchObject({ sales_30d: null, sales_30d_currency: null, products_count: null, sales_snapshot_at: null });
  });
});
