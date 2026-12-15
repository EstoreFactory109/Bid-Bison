/**
 * Reconnecting a marketplace's Seller account: the same Amazon seller (selling_partner_id)
 * gets new tokens on its existing row, which clears the reconnect flag; any other seller is
 * refused and nothing is saved. An Advertising refusal names the profile that holds it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const repo = {
  getAppConfig: vi.fn(),
  findCredentialByTypeAndMarketplace: vi.fn(),
  updateCredentialById: vi.fn(),
  insertCredential: vi.fn(),
  findTimezone: vi.fn(),
  insertTimezone: vi.fn(),
  listCredentials: vi.fn(),
  hasActiveAdvertisingMarketplace: vi.fn(),
  findCredentialByProfileIdAny: vi.fn(),
};
const userRepository = { findById: vi.fn() };
vi.mock('../../repositories/user-setting.repository.js', () => ({ userSettingRepository: repo }));
vi.mock('../../repositories/user.repository.js', () => ({ userRepository }));
vi.mock('../../repositories/tenant-lookup.repository.js', () => ({ requireTenantDbName: vi.fn(async () => 'esf_db_test') }));
vi.mock('../../utils/amazon-oauth.js', () => ({
  exchangeCodeForTokens: vi.fn(async () => ({ access_token: 'new-a', refresh_token: 'new-r' })),
  listAdvertisingProfiles: vi.fn(),
  getAdvertisingRegion: vi.fn(() => 'na'),
}));
vi.mock('../../services/event-seeder.service.js', () => ({ eventSeederService: { seedDefaultConfigs: vi.fn(async () => undefined) } }));
vi.mock('../../services/scheduler.service.js', () => ({ schedulerService: { registerForUser: vi.fn(async () => undefined) } }));
vi.mock('../../services/mail.service.js', () => ({ sendAccountConnectedNotification: vi.fn(async () => undefined) }));
vi.mock('../../services/conversion-tracking.service.js', () => ({ conversionTrackingService: {} }));
vi.mock('../../queues/email-sequence.queue.js', () => ({ emailSequenceQueue: { add: vi.fn() } }));
vi.mock('../../services/lifecycle-event.service.js', () => ({ lifecycleEventService: { emit: vi.fn() } }));
vi.mock('../../services/ams-subscription.service.js', () => ({ amsSubscriptionService: { ensureForProfile: vi.fn() } }));
vi.mock('../../services/sales-snapshot.service.js', () => ({ salesSnapshotService: { syncBrandNames: vi.fn() } }));
vi.mock('../../utils/cache.util.js', () => ({ invalidateAdminUsersList: vi.fn() }));

const { userSettingService, connectedAccountInfo } = await import('../../services/user-setting.service.js');

const US = 'ATVPDKIKX0DER';
const liveSp = (sellerId: string | null) => ({
  id: 41,
  credential_type: 'SP-API',
  profile_id: sellerId,
  credential_details: JSON.stringify({ seller_name: 'That Mouse', selling_partner_id: sellerId }),
});
const connect = (sellerId?: string) => userSettingService.generateRefreshToken('192', {
  spapi_oauth_code: 'code', selling_partner_id: sellerId, seller_name: 'RohitRathi', marketplace_id: US,
});

beforeEach(() => {
  vi.clearAllMocks();
  repo.getAppConfig.mockResolvedValue({});
  repo.findTimezone.mockResolvedValue({ id: 1 });
  repo.listCredentials.mockResolvedValue([]);
});

describe('Seller account reconnect', () => {
  it('a new marketplace is inserted as before', async () => {
    repo.findCredentialByTypeAndMarketplace.mockResolvedValue(null);
    await connect('A1SELLER');
    expect(repo.insertCredential).toHaveBeenCalledTimes(1);
    expect(repo.updateCredentialById).not.toHaveBeenCalled();
  });

  it('the same seller account updates its own row with the new tokens and keeps its name', async () => {
    repo.findCredentialByTypeAndMarketplace.mockResolvedValue(liveSp('A1SELLER'));
    await connect('A1SELLER');
    expect(repo.insertCredential).not.toHaveBeenCalled();
    expect(repo.updateCredentialById).toHaveBeenCalledTimes(1);
    const [, id, row] = repo.updateCredentialById.mock.calls[0];
    expect(id).toBe(41);
    expect(row.profile_id).toBe('A1SELLER');
    const details = JSON.parse(row.credential_details);
    expect(details.refresh_token).toBe('new-r');
    expect(details.seller_name).toBe('That Mouse');
  });

  it('a different seller account is refused and nothing is saved', async () => {
    repo.findCredentialByTypeAndMarketplace.mockResolvedValue(liveSp('A1SELLER'));
    await expect(connect('B2OTHER')).rejects.toThrow(/different Amazon seller account \(B2OTHER\).*\(A1SELLER\)/);
    expect(repo.updateCredentialById).not.toHaveBeenCalled();
    expect(repo.insertCredential).not.toHaveBeenCalled();
  });

  it('is refused when Amazon does not say which seller signed in', async () => {
    repo.findCredentialByTypeAndMarketplace.mockResolvedValue(liveSp('A1SELLER'));
    await expect(connect(undefined)).rejects.toThrow(/did not say which seller/);
    expect(repo.updateCredentialById).not.toHaveBeenCalled();
  });

  it('an old row with no stored seller id is updated (nothing to compare against)', async () => {
    repo.findCredentialByTypeAndMarketplace.mockResolvedValue(liveSp(null));
    await connect('A1SELLER');
    expect(repo.updateCredentialById).toHaveBeenCalledTimes(1);
  });
});

describe('Advertising profile reconnect', () => {
  const profiles = [{ profileId: 222, countryCode: 'US', accountInfo: { marketplaceStringId: US, name: 'Other Brand' } }];
  beforeEach(() => {
    userRepository.findById.mockResolvedValue({ db_name: 'esf_db_test', name: 'Rohit', amazon_advertising_response: JSON.stringify(profiles) });
    repo.hasActiveAdvertisingMarketplace.mockResolvedValue(true);
  });

  it('a different profile on a connected marketplace is refused, naming the connected one', async () => {
    repo.findCredentialByProfileIdAny.mockResolvedValue(null);
    repo.findCredentialByTypeAndMarketplace.mockResolvedValue({
      id: 7, profile_id: '111', credential_details: JSON.stringify({ seller_name: 'That Mouse' }),
    });
    await expect(userSettingService.saveAdProfile('192', [222]))
      .rejects.toThrow(/different advertising profile.*"That Mouse" \(profile 111\)/);
    expect(repo.insertCredential).not.toHaveBeenCalled();
    expect(repo.updateCredentialById).not.toHaveBeenCalled();
  });

  it('the same profile updates its row (clears the flag) even at the plan limit', async () => {
    repo.findCredentialByProfileIdAny.mockResolvedValue({ id: 7 });
    repo.findCredentialByTypeAndMarketplace.mockResolvedValue({ id: 7 });
    await userSettingService.saveAdProfile('192', [222]);
    expect(repo.updateCredentialById).toHaveBeenCalledWith('esf_db_test', 7, expect.objectContaining({ profile_id: '222' }));
  });
});

describe('brand and account type for the account-connected team email', () => {
  const cred = (type: string, mkt: string, d: Record<string, unknown> | string, status = 1) =>
    ({ credential_type: type, marketplace_id: mkt, status, credential_details: typeof d === 'string' ? d : JSON.stringify(d) }) as never;

  it("reads the marketplace's Advertising profile first", () => {
    expect(connectedAccountInfo([
      cred('SP-API', US, { seller_name: 'SP Name' }),
      cred('Advertising-API', 'A1F83G8C2ARO7P', { seller_name: 'UK Brand', seller_type: 'vendor' }),
      cred('Advertising-API', US, { seller_name: 'RS Industries LLC', seller_type: 'seller' }),
    ], US)).toEqual({ brand: 'RS Industries LLC', sellerType: 'seller' });
  });

  it('falls back to any brand and ignores switched-off or unreadable rows', () => {
    expect(connectedAccountInfo([
      cred('Advertising-API', US, { seller_name: 'Old', seller_type: 'seller' }, 0),
      cred('Advertising-API', US, '{not json'),
      cred('SP-API', US, { seller_name: 'That Mouse' }),
    ], US)).toEqual({ brand: 'That Mouse', sellerType: null });
    expect(connectedAccountInfo([], US)).toEqual({ brand: null, sellerType: null });
  });
});
