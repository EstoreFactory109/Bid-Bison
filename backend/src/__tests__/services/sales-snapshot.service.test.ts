/**
 * Tests for the admin list's Sales (30d) / Products pick.
 *
 * THE RULE THESE PIN. A seller on several marketplaces shows ONE of them: the one
 * with the highest 30-day sales, compared in USD, together with that same
 * marketplace's product count — never the sum, never another marketplace's count.
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('../../repositories/user-management.repository.js', () => ({ userManagementRepository: {} }));
vi.mock('../../services/agency-broadcast.service.js', () => ({ USD_EXCHANGE_RATES: { USD: 1 } }));
vi.mock('../../lib/exchange-rate.client.js', () => ({ getExchangeRates: vi.fn() }));
vi.mock('../../utils/cache.util.js', () => ({ invalidateAdminUsersList: vi.fn() }));
const tenant = { connected: [] as string[], sales: [] as object[], runs: [] as object[], products: 0 };
vi.mock('../../lib/tenant-db.js', () => ({
  getTenantPool: () => ({
    query: async (q: { sql: string }) => {
      if (q.sql.includes('user_credentials'))       return [tenant.connected.map(marketplace_id => ({ marketplace_id }))];
      if (q.sql.includes('order_report_data'))      return [tenant.sales];
      if (q.sql.includes('system_event_processes')) return [tenant.runs];
      return [[{ products: tenant.products }]];
    },
  }),
}));

const { pickTopMarketplace, readTenant } = await import('../../services/sales-snapshot.service.js');

const RATES = { USD: 1, JPY: 150, GBP: 0.8 };

describe('pickTopMarketplace', () => {
  it('returns null when the tenant has neither orders nor products', () => {
    expect(pickTopMarketplace([], RATES)).toBeNull();
  });

  it('picks the highest-selling marketplace and keeps its own product count', () => {
    const snap = pickTopMarketplace([
      { marketplace_id: 'ATVPDKIKX0DER',  sales: 5000, currency: 'USD', products: 12 },
      { marketplace_id: 'A1F83G8C2ARO7P', sales: 8000, currency: 'GBP', products: 40 },
    ], RATES);
    expect(snap).toEqual({
      sales_30d: 8000, sales_30d_usd: 10000,
      sales_30d_marketplace_id: 'A1F83G8C2ARO7P', products_count: 40,
    });
  });

  it('compares in USD, so a large yen figure does not win on digit count', () => {
    const snap = pickTopMarketplace([
      { marketplace_id: 'A1VC38T7YXB528', sales: 600_000, currency: 'JPY', products: 90 }, // $4,000
      { marketplace_id: 'ATVPDKIKX0DER',  sales: 5_000,   currency: 'USD', products: 3 },
    ], RATES);
    expect(snap?.sales_30d_marketplace_id).toBe('ATVPDKIKX0DER');
    expect(snap?.products_count).toBe(3);
  });

  it('breaks a tie (e.g. no sales anywhere) by product count', () => {
    const snap = pickTopMarketplace([
      { marketplace_id: 'ATVPDKIKX0DER',  sales: 0, currency: 'USD', products: 2 },
      { marketplace_id: 'A2EUQ1WTGCTBG2', sales: 0, currency: 'CAD', products: 7 },
    ], RATES);
    expect(snap).toMatchObject({ sales_30d: 0, sales_30d_marketplace_id: 'A2EUQ1WTGCTBG2', products_count: 7 });
  });

  it('compares an unknown currency at face value instead of dropping it', () => {
    const snap = pickTopMarketplace([
      { marketplace_id: 'X', sales: 100, currency: 'ZZZ', products: 1 },
    ], RATES);
    expect(snap).toMatchObject({ sales_30d: 100, sales_30d_usd: 100 });
  });
});

describe('readTenant', () => {
  const US = 'ATVPDKIKX0DER';
  const leftovers = () => {
    tenant.sales    = [{ marketplace_id: US, sales: 906, currency: 'USD' }];
    tenant.runs     = [{ id: 5, marketplace_id: US }];
    tenant.products = 47;
  };

  it('ignores leftover data once the account has disconnected', async () => {
    leftovers();
    tenant.connected = [];
    expect(await readTenant('esf_db_x')).toEqual([]);
  });

  it('reads 0 for a connected marketplace with nothing stored yet', async () => {
    tenant.connected = [US]; tenant.sales = []; tenant.runs = []; tenant.products = 0;
    expect(await readTenant('esf_db_x')).toEqual([{ marketplace_id: US, sales: 0, currency: 'USD', products: 0 }]);
  });

  it('counts only the connected marketplace when another one has leftover data', async () => {
    leftovers();
    tenant.sales = [...tenant.sales, { marketplace_id: 'A1F83G8C2ARO7P', sales: 5000, currency: 'GBP' }];
    tenant.connected = [US];
    expect(await readTenant('esf_db_x')).toEqual([{ marketplace_id: US, sales: 906, currency: 'USD', products: 47 }]);
  });
});
