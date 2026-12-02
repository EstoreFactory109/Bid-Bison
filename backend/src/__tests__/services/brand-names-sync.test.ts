/**
 * users.brand_names is the Manage Users search's copy of an account's connected brands
 * (That Mouse lives only in the tenant's Advertising credential, so searching it found nothing).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const setBrandNames = vi.fn();
const listConnectedBrandNames = vi.fn();
vi.mock('../../repositories/user-management.repository.js', () => ({ userManagementRepository: { setBrandNames } }));
vi.mock('../../repositories/user-setting.repository.js', () => ({ userSettingRepository: { listConnectedBrandNames } }));
vi.mock('../../services/agency-broadcast.service.js', () => ({ USD_EXCHANGE_RATES: { USD: 1 } }));
vi.mock('../../lib/exchange-rate.client.js', () => ({ getExchangeRates: vi.fn() }));
vi.mock('../../utils/cache.util.js', () => ({ invalidateAdminUsersList: vi.fn() }));

const { salesSnapshotService } = await import('../../services/sales-snapshot.service.js');

beforeEach(() => { setBrandNames.mockReset(); listConnectedBrandNames.mockReset(); });

describe('salesSnapshotService.syncBrandNames', () => {
  it('stores every connected brand, distinct', async () => {
    listConnectedBrandNames.mockResolvedValue(['That Mouse', 'JackStone', 'That Mouse']);
    await salesSnapshotService.syncBrandNames(593, 'esf_db_x');
    expect(setBrandNames).toHaveBeenCalledWith(593, 'That Mouse | JackStone');
  });

  it('clears the copy once nothing is connected', async () => {
    listConnectedBrandNames.mockResolvedValue([]);
    await salesSnapshotService.syncBrandNames(631, 'esf_db_x');
    expect(setBrandNames).toHaveBeenCalledWith(631, null);
  });

  it('keeps the old copy when the tenant cannot be read', async () => {
    listConnectedBrandNames.mockRejectedValue(new Error('down'));
    await expect(salesSnapshotService.syncBrandNames(1, 'esf_db_x')).rejects.toThrow('down');
    expect(setBrandNames).not.toHaveBeenCalled();
  });
});
